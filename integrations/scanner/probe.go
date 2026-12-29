package main

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"os"
	"slices"
	"sync"
	"time"
)

// link asks the segment who has an address.
type link interface {
	self() (netip.Addr, mac)
	requestARP(target netip.Addr) error
	replies() <-chan arpReply // closed by close, and when reading fails
	err() error               // why reading failed; only once replies is closed
	close() error
}

type arpReply struct {
	ip  netip.Addr
	mac mac
}

// pinger sends ICMP echoes.
type pinger interface {
	echo(target netip.Addr, seq uint16) error
	answers() <-chan netip.Addr // closed by close, and when reading fails
	err() error                 // why reading failed; only once answers is closed
	close() error
}

// ---------------------------------------------------------------- packets

const arpLen = 28

// arpHeader is what every ARP packet we send or read starts with: Ethernet
// addresses of 6 bytes, IPv4 ones of 4. The operation follows.
var arpHeader = [6]byte{0, 1, 8, 0, 6, 4}

const arpRequest, arpAnswer = 1, 2

func encodeARPRequest(srcIP netip.Addr, src mac, target netip.Addr) []byte {
	b := make([]byte, 0, arpLen)
	b = append(b, arpHeader[:]...)
	b = append(b, 0, arpRequest)
	b = append(b, src[:]...)
	b = append(b, srcIP.AsSlice()...)
	b = append(b, make([]byte, len(mac{}))...) // what we ask for
	return append(b, target.AsSlice()...)
}

// decodeARPReply reads who says to have an address. Ethernet pads the packet,
// so what follows it doesn't count.
func decodeARPReply(b []byte) (arpReply, bool) {
	var r arpReply
	if len(b) < arpLen || [6]byte(b[:6]) != arpHeader || binary.BigEndian.Uint16(b[6:]) != arpAnswer {
		return r, false
	}
	r.mac = mac(b[8:14])
	r.ip = netip.AddrFrom4([4]byte(b[14:18]))
	// No machine has a zero or a multicast address (the broadcast is one).
	if r.mac == (mac{}) || r.mac[0]&0x01 != 0 {
		return arpReply{}, false
	}
	return r, true
}

const (
	echoLen                = 8
	echoRequest, echoReply = 8, 0
)

func encodeEcho(id, seq uint16) []byte {
	b := make([]byte, echoLen)
	b[0] = echoRequest
	binary.BigEndian.PutUint16(b[4:], id)
	binary.BigEndian.PutUint16(b[6:], seq)
	var sum uint32
	for i := 0; i < len(b); i += 2 {
		sum += uint32(binary.BigEndian.Uint16(b[i:]))
	}
	sum = sum>>16 + sum&0xFFFF
	sum += sum >> 16
	binary.BigEndian.PutUint16(b[2:], ^uint16(sum))
	return b
}

// isEchoReply: a raw socket gets every ICMP packet of the machine, the answers
// to other programs too.
func isEchoReply(b []byte, id uint16) bool {
	return len(b) >= echoLen && b[0] == echoReply && b[1] == 0 && binary.BigEndian.Uint16(b[4:]) == id
}

// ---------------------------------------------------------------- probing

// probe sends packets one at a time and takes what comes in meanwhile.
type probe[T any] struct {
	ctx    context.Context
	gap    time.Duration // before every packet, so never a burst
	in     <-chan T
	take   func(T)
	broken func() error // why in was closed

	sent    bool  // at least one packet left
	sendErr error // the first that didn't
}

// wait takes what comes in for d.
func (p *probe[T]) wait(d time.Duration) error {
	timer := time.NewTimer(d)
	defer timer.Stop()
	for {
		select {
		case <-p.ctx.Done():
			return p.ctx.Err()
		case v, open := <-p.in:
			if err := p.got(v, open); err != nil {
				return err
			}
		case <-timer.C:
			// select picks at random: a socket that broke just now must not
			// pass for silence.
			select {
			case v, open := <-p.in:
				if err := p.got(v, open); err != nil {
					return err
				}
			default:
			}
			return p.ctx.Err()
		}
	}
}

func (p *probe[T]) got(v T, open bool) error {
	if open {
		p.take(v)
		return nil
	}
	if err := p.broken(); err != nil {
		return fmt.Errorf("reading the answers: %w", err)
	}
	return errors.New("reading the answers: the socket is closed")
}

// send waits its turn. A packet that can't leave is no reason to stop (a full
// queue, say): settle tells when none could.
func (p *probe[T]) send(packet func() error) error {
	if err := p.wait(p.gap); err != nil {
		return err
	}
	if err := packet(); err == nil {
		p.sent = true
	} else if p.sendErr == nil {
		p.sendErr = err
	}
	return nil
}

// settle ends a pass: it waits for the last answers. When no packet could be
// sent it is an error, not a network where nobody answers.
func (p *probe[T]) settle(d time.Duration) error {
	if !p.sent && p.sendErr != nil {
		return fmt.Errorf("no packet could be sent: %w", p.sendErr)
	}
	return p.wait(d)
}

func set(targets []netip.Addr) map[netip.Addr]bool {
	s := make(map[netip.Addr]bool, len(targets))
	for _, a := range targets {
		s[a] = true
	}
	return s
}

// sweep asks for every target, then again for the silent ones, and returns the
// MACs each one answered with. More than one is an IP conflict.
func sweep(ctx context.Context, l link, targets []netip.Addr, rate int, wait time.Duration) (map[netip.Addr][]mac, error) {
	asked := set(targets)
	found := map[netip.Addr][]mac{}
	take := func(r arpReply) {
		if asked[r.ip] && !slices.Contains(found[r.ip], r.mac) {
			found[r.ip] = append(found[r.ip], r.mac)
		}
	}
	self, own := l.self()
	take(arpReply{self, own}) // it doesn't answer its own requests

	p := probe[arpReply]{ctx: ctx, gap: time.Second / time.Duration(rate), in: l.replies(), take: take, broken: l.err}
	for pass := range 2 {
		for _, a := range targets {
			if a == self || pass > 0 && found[a] != nil {
				continue
			}
			if err := p.send(func() error { return l.requestARP(a) }); err != nil {
				return nil, err
			}
		}
		if err := p.settle(wait); err != nil {
			return nil, err
		}
	}
	return found, nil
}

// pingAll sends one echo to each target and returns those that answered.
func pingAll(ctx context.Context, pg pinger, targets []netip.Addr, rate int, wait time.Duration) (map[netip.Addr]bool, error) {
	asked := set(targets)
	found := map[netip.Addr]bool{}
	take := func(a netip.Addr) {
		if asked[a] {
			found[a] = true
		}
	}
	p := probe[netip.Addr]{ctx: ctx, gap: time.Second / time.Duration(rate), in: pg.answers(), take: take, broken: pg.err}
	for i, a := range targets {
		if err := p.send(func() error { return pg.echo(a, uint16(i)) }); err != nil {
			return nil, err
		}
	}
	if err := p.settle(wait); err != nil {
		return nil, err
	}
	return found, nil
}

// ---------------------------------------------------------------- receiver

// receiver reads a socket in a goroutine that ends with stop, or by itself
// when reading fails.
type receiver[T any] struct {
	out    chan T
	done   chan struct{}
	once   sync.Once
	failed error // written before out is closed
}

// receive starts reading. read waits for one packet; false = not for us.
func receive[T any](read func() (T, bool, error)) *receiver[T] {
	r := &receiver[T]{out: make(chan T), done: make(chan struct{})}
	go func() {
		defer close(r.out)
		for {
			v, ok, err := read()
			select {
			case <-r.done:
				return // the error is the one of closing
			default:
			}
			if err != nil {
				r.failed = err
				return
			}
			if !ok {
				continue
			}
			select {
			case r.out <- v:
			case <-r.done:
				return
			}
		}
	}()
	return r
}

func (r *receiver[T]) err() error { return r.failed }

// stop closes the socket, which must end a read in progress, and returns once
// the goroutine is gone.
func (r *receiver[T]) stop(closeSocket func() error) error {
	var err error
	r.once.Do(func() {
		close(r.done)
		err = closeSocket()
		for range r.out {
		}
	})
	return err
}

// ---------------------------------------------------------------- interface

// station is where this machine stands on a network.
type station struct {
	index int // of the interface
	ip    netip.Addr
	mac   mac
}

// pickInterface finds the interface with an address in n, the first by index.
func pickInterface(n netip.Prefix, all []net.Interface, addrs func(net.Interface) ([]net.Addr, error)) (station, error) {
	all = slices.Clone(all)
	slices.SortFunc(all, func(a, b net.Interface) int { return a.Index - b.Index })
	var unread error
	for _, i := range all {
		if i.Flags&net.FlagUp == 0 || len(i.HardwareAddr) != len(mac{}) {
			continue
		}
		list, err := addrs(i)
		if err != nil {
			// It may just be gone: a problem only if no other one is on n.
			unread = errors.Join(unread, fmt.Errorf("interface %s: %w", i.Name, err))
			continue
		}
		for _, a := range list {
			p, ok := a.(*net.IPNet)
			if !ok {
				continue
			}
			if ip, ok := netip.AddrFromSlice(p.IP); ok && n.Contains(ip.Unmap()) {
				return station{index: i.Index, ip: ip.Unmap(), mac: mac(i.HardwareAddr)}, nil
			}
		}
	}
	err := fmt.Errorf("no interface of this machine has an address in %s", n)
	if unread != nil {
		err = fmt.Errorf("%w (%w)", err, unread)
	}
	return station{}, err
}

// findStation is pickInterface on this machine.
func findStation(n netip.Prefix) (station, error) {
	all, err := net.Interfaces()
	if err != nil {
		return station{}, err
	}
	return pickInterface(n, all, func(i net.Interface) ([]net.Addr, error) { return i.Addrs() })
}

// socketError says what to do about a socket this process may not open.
func socketError(what string, err error) error {
	if errors.Is(err, os.ErrPermission) {
		return fmt.Errorf("the %s socket needs the NET_RAW capability: %w", what, err)
	}
	return fmt.Errorf("the %s socket: %w", what, err)
}

package main

import (
	"cmp"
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

// ---------------------------------------------------------------- MAC

type mac [6]byte

func (m mac) String() string {
	return fmt.Sprintf("%02X:%02X:%02X:%02X:%02X:%02X", m[0], m[1], m[2], m[3], m[4], m[5])
}

// local: locally administered, so given by software and not by a maker.
func (m mac) local() bool { return m[0]&0x02 != 0 }

// ---------------------------------------------------------------- sockets

// link asks the segment who has an address.
type link interface {
	own() map[netip.Addr]mac // this machine's addresses on the network
	requestARP(target netip.Addr) error
	replies() <-chan arpReply // closed by close, and when reading fails
	err() error               // why reading failed; only once replies is closed
	usable() error            // the interface is still the one it was, with a link
	close() error
}

type arpReply struct {
	ip  netip.Addr
	mac mac
}

// pinger sends ICMP echoes.
type pinger interface {
	echo(target netip.Addr, seq uint16) error
	answers() <-chan pingReply // closed by close, and when reading fails
	err() error                // why reading failed; only once answers is closed
	close() error
}

type pingReply struct {
	ip  netip.Addr
	seq uint16 // of the echo it answers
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

// decodeEchoReply reads which echo is answered. A raw socket gets every ICMP
// packet of the machine, the answers to other programs too.
func decodeEchoReply(b []byte, id uint16) (seq uint16, ok bool) {
	if len(b) < echoLen || b[0] != echoReply || b[1] != 0 || binary.BigEndian.Uint16(b[4:]) != id {
		return 0, false
	}
	return binary.BigEndian.Uint16(b[6:]), true
}

// ---------------------------------------------------------------- probing

// probe sends packets one at a time and takes what comes in meanwhile.
type probe[T any] struct {
	ctx    context.Context
	gap    time.Duration // before every packet, so never a burst
	in     <-chan T
	take   func(T)
	broken func() error // why in was closed

	// Of this pass.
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

// settle ends a pass: it waits for the last answers. When no packet of the pass
// could be sent it is an error, not a network where nobody answers: the link
// may have gone since the pass before.
func (p *probe[T]) settle(d time.Duration) error {
	if !p.sent && p.sendErr != nil {
		return fmt.Errorf("no packet could be sent: %w", p.sendErr)
	}
	p.sent, p.sendErr = false, nil
	return p.wait(d)
}

func set(targets []netip.Addr) map[netip.Addr]bool {
	s := make(map[netip.Addr]bool, len(targets))
	for _, a := range targets {
		s[a] = true
	}
	return s
}

// maxMACs is how many MACs are kept for one address, so a device forging
// replies can't fill the memory: the list may be cut. Two are already a
// conflict.
const maxMACs = 16

// timeOf is how long the rate gives to so many packets.
func timeOf(packets, rate int) time.Duration {
	return time.Duration(packets) * time.Second / time.Duration(rate)
}

// sweep asks for every target, then again for the silent ones, and returns the
// MACs each one answered with. More than one is an IP conflict.
func sweep(ctx context.Context, l link, targets []netip.Addr, rate int, wait time.Duration) (map[netip.Addr][]mac, error) {
	asked := set(targets)
	found := map[netip.Addr][]mac{}
	take := func(r arpReply) {
		if macs := found[r.ip]; asked[r.ip] && len(macs) < maxMACs && !slices.Contains(macs, r.mac) {
			found[r.ip] = append(macs, r.mac)
		}
	}
	// This machine doesn't answer its own requests.
	own := l.own()
	for a, m := range own {
		take(arpReply{a, m})
	}

	p := probe[arpReply]{ctx: ctx, gap: timeOf(1, rate), in: l.replies(), take: take, broken: l.err}
	for pass := range 2 {
		for _, a := range targets {
			if _, ours := own[a]; ours || pass > 0 && found[a] != nil {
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

// pingAll sends an echo to each target, in every further pass only to the
// silent ones, and returns those that answered: a reply counts only from the
// very address its echo was sent to.
func pingAll(ctx context.Context, pg pinger, targets []netip.Addr, passes int, gap, wait time.Duration) (map[netip.Addr]bool, error) {
	found := map[netip.Addr]bool{}
	take := func(r pingReply) {
		if i := int(r.seq); i < len(targets) && targets[i] == r.ip {
			found[r.ip] = true
		}
	}
	p := probe[pingReply]{ctx: ctx, gap: gap, in: pg.answers(), take: take, broken: pg.err}
	for range passes {
		for i, a := range targets { // 4094 at most, so i fits
			if found[a] {
				continue
			}
			if err := p.send(func() error { return pg.echo(a, uint16(i)) }); err != nil {
				return nil, err
			}
		}
		if err := p.settle(wait); err != nil {
			return nil, err
		}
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
	index int // of the interface to probe from
	ip    netip.Addr
	mac   mac
	own   map[netip.Addr]mac // every address of this machine there, this one too
}

// errNoInterface: the network is behind a router. An interface that has an
// address there and can't be used is another error, or a pulled cable would
// turn into a weaker scan.
var errNoInterface = errors.New("no interface of this machine has an address")

// addressError is why a network can't be scanned by ARP although this machine
// has an address there.
type addressError struct{ error }

func (e addressError) Unwrap() error { return e.error }

// hasAddress: err comes from a network this machine has an address in. Any
// other error says nothing about where the machine is.
func hasAddress(err error) bool {
	var e addressError
	return errors.As(err, &e)
}

// pickInterface finds the interface to probe n from, the first by index that
// has an address there and a link, and the machine's addresses in n on all of
// them.
func pickInterface(n netip.Prefix, all []net.Interface, addrs func(net.Interface) ([]net.Addr, error)) (station, error) {
	all = slices.Clone(all)
	slices.SortFunc(all, func(a, b net.Interface) int { return a.Index - b.Index })
	s := station{own: map[netip.Addr]mac{}}
	var bare []netip.Addr // on an interface with no MAC, the loopback say
	var down, unlinked, noMAC string
	var unread error
	there := false // an address in n was found, usable or not
	for _, i := range all {
		list, err := addrs(i)
		if err != nil {
			unread = cmp.Or(unread, fmt.Errorf("interface %s: %w", i.Name, err))
			continue
		}
		for _, a := range list {
			p, ok := a.(*net.IPNet)
			if !ok {
				continue
			}
			ip, ok := netip.AddrFromSlice(p.IP)
			if ip = ip.Unmap(); !ok || !n.Contains(ip) {
				continue
			}
			there = true
			if i.Flags&net.FlagUp == 0 {
				down = cmp.Or(down, i.Name)
				continue
			}
			if len(i.HardwareAddr) != len(mac{}) {
				bare, noMAC = append(bare, ip), cmp.Or(noMAC, i.Name)
				continue
			}
			m := mac(i.HardwareAddr)
			s.own[ip] = m
			switch {
			case i.Flags&net.FlagRunning == 0:
				unlinked = cmp.Or(unlinked, i.Name)
			case s.index == 0:
				s.index, s.ip, s.mac = i.Index, ip, m
			}
		}
	}
	var err error
	switch {
	case unread != nil:
		err = unread // its addresses would look silent
	case s.index != 0:
	case unlinked != "":
		err = fmt.Errorf("interface %s has no link", unlinked)
	case down != "":
		err = fmt.Errorf("interface %s is down", down)
	case noMAC != "":
		err = fmt.Errorf("interface %s has no MAC address, which ARP needs", noMAC)
	default:
		err = fmt.Errorf("%w in %s", errNoInterface, n)
	}
	if err != nil && there {
		err = addressError{err}
	}
	if err != nil {
		return station{}, err
	}
	// The machine answers for them too, with the MAC of the one asked.
	for _, ip := range bare {
		s.own[ip] = s.mac
	}
	s.own[s.ip] = s.mac // another interface may have the same address
	return s, nil
}

// findStation is pickInterface on this machine.
func findStation(n netip.Prefix) (station, error) {
	all, err := net.Interfaces()
	if err != nil {
		return station{}, err
	}
	return pickInterface(n, all, func(i net.Interface) ([]net.Addr, error) { return i.Addrs() })
}

// stillThere compares where this machine stood on a network with where it
// stands now. With no carrier Linux drops what is sent while the send succeeds,
// so a cable pulled during a sweep looks like silence: only the interface
// tells. A link that drops and comes back within the sweep still passes.
func stillThere(then, now station, err error) error {
	if err == nil && (now.index != then.index || now.ip != then.ip) {
		err = errors.New("another interface or address is in use now")
	}
	if err != nil {
		return addressError{err}
	}
	return nil
}

// wayTo is the address that what this machine sends to n leaves from, on an
// interface with a link: a network behind a router is only as reachable as
// that. Connecting a UDP socket only looks the route up, nothing is sent.
func wayTo(n netip.Prefix) (netip.Addr, error) {
	conn, err := net.Dial("udp4", netip.AddrPortFrom(n.Addr().Next(), 9).String())
	if err != nil {
		return netip.Addr{}, err
	}
	defer conn.Close()
	from := conn.LocalAddr().(*net.UDPAddr).AddrPort().Addr().Unmap()
	all, err := net.Interfaces()
	if err != nil {
		return netip.Addr{}, err
	}
	if err := linkOf(from, all, func(i net.Interface) ([]net.Addr, error) { return i.Addrs() }); err != nil {
		return netip.Addr{}, err
	}
	return from, nil
}

// linkOf is nil when an interface with a link has the address: another one with
// the same address may have none.
func linkOf(from netip.Addr, all []net.Interface, addrs func(net.Interface) ([]net.Addr, error)) error {
	unlinked := ""
	for _, i := range all {
		found, err := addrs(i)
		if err != nil {
			return fmt.Errorf("interface %s: %w", i.Name, err)
		}
		for _, a := range found {
			p, ok := a.(*net.IPNet)
			if !ok || !p.IP.Equal(from.AsSlice()) {
				continue
			}
			if i.Flags&net.FlagUp == 0 || i.Flags&net.FlagRunning == 0 {
				unlinked = cmp.Or(unlinked, i.Name)
				continue
			}
			return nil
		}
	}
	if unlinked != "" {
		return fmt.Errorf("interface %s has no link", unlinked)
	}
	return fmt.Errorf("no interface has the address %s", from)
}

// socketError says what to do about a socket this process may not open.
func socketError(what string, err error) error {
	if errors.Is(err, os.ErrPermission) {
		err = fmt.Errorf("the %s socket needs the NET_RAW capability: %w", what, err)
	} else {
		err = fmt.Errorf("the %s socket: %w", what, err)
	}
	if what == "ARP" {
		// Only opened on an interface that has an address in the network.
		return addressError{err}
	}
	return err
}

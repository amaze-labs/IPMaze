package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"syscall"
	"time"
)

// connector tries one TCP connection. Not open and no error is silence; an
// error is a failure of this machine, which says nothing about the address.
type connector func(ctx context.Context, to netip.AddrPort) (open bool, err error)

// tcpTimeout is how long a connection may take to be accepted.
const tcpTimeout = time.Second

// connectAll finds what accepts a connection: one pass per port, in their
// order, each on the targets still silent. It says on which port each one did.
// When a whole pass couldn't start, what was found before it comes with the
// error.
func connectAll(ctx context.Context, connect connector, targets []netip.Addr, ports []uint16, rate int) (map[netip.Addr]uint16, error) {
	found := map[netip.Addr]uint16{}
	for _, port := range ports {
		var silent []netip.Addr
		for _, a := range targets {
			if _, ok := found[a]; !ok {
				silent = append(silent, a)
			}
		}
		open, err := connectPass(ctx, connect, silent, port, rate)
		for _, a := range open {
			found[a] = port
		}
		if err != nil {
			return found, err
		}
	}
	return found, nil
}

// connectPass starts the connections at the rate, without waiting for the ones
// before: most of a network is silent, and each silence lasts the whole timeout.
func connectPass(ctx context.Context, connect connector, targets []netip.Addr, port uint16, rate int) ([]netip.Addr, error) {
	type attempt struct {
		ip   netip.Addr
		open bool
		err  error
	}
	var open []netip.Addr
	var failure error // the first of this machine
	asked := false    // at least one connection left
	busy := 0
	ended := make(chan attempt)
	take := func(t attempt) {
		busy--
		switch {
		case t.err == nil:
			asked = true
			if t.open {
				open = append(open, t.ip)
			}
		case failure == nil:
			failure = t.err
		}
	}
	// What the rate starts in the time one may take.
	atOnce := rate * int(tcpTimeout/time.Second)
starts:
	for _, a := range targets {
		for turn := time.After(timeOf(1, rate)); turn != nil || busy == atOnce; {
			select {
			case <-ctx.Done():
				break starts
			case <-turn:
				turn = nil
			case t := <-ended:
				take(t)
			}
		}
		busy++
		go func() {
			ok, err := connect(ctx, netip.AddrPortFrom(a, port))
			ended <- attempt{a, ok, err}
		}()
	}
	for busy > 0 { // at once when the context ended: they have it too
		take(<-ended)
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if !asked && failure != nil {
		return nil, fmt.Errorf("no connection could be started: %w", failure)
	}
	return open, nil
}

// connectTCP is the connector of this machine. Only a completed connection
// counts: some firewalls refuse (RST) in the target's place, for every address.
func connectTCP(ctx context.Context, to netip.AddrPort) (bool, error) {
	// The system asks again after one second: a hair less, or it may send one
	// more packet than the rate allows.
	d := net.Dialer{Timeout: tcpTimeout - 20*time.Millisecond}
	conn, err := d.DialContext(ctx, "tcp4", to.String())
	if err != nil {
		if localFailure(err, func() bool { return hasRoute(to) }) {
			return false, err
		}
		return false, nil
	}
	// A reset instead of a goodbye: nothing stays open on either side.
	conn.(*net.TCPConn).SetLinger(0)
	conn.Close()
	return true, nil
}

// localFailure tells a connection this machine couldn't start from one that got
// no answer, or a no.
func localFailure(err error, routed func() bool) bool {
	var timeout net.Error
	switch {
	case errors.As(err, &timeout) && timeout.Timeout(),
		errors.Is(err, syscall.ECONNREFUSED), errors.Is(err, syscall.ECONNRESET):
		return false
	case errors.Is(err, syscall.ENOPROTOOPT), errors.Is(err, syscall.EHOSTDOWN), errors.Is(err, syscall.ENONET):
		// What Linux makes of the rarer ICMP rejections (protocol unreachable,
		// host unknown, host isolated): only the network says these.
		return false
	case errors.Is(err, syscall.EHOSTUNREACH), errors.Is(err, syscall.ENETUNREACH):
		// A router on the way says it of an address nobody has, the system
		// when it has no route.
		return !routed()
	}
	return true
}

// hasRoute: connecting a UDP socket only looks the route up, nothing is sent.
func hasRoute(to netip.AddrPort) bool {
	conn, err := net.Dial("udp4", to.String())
	if err != nil {
		return false
	}
	conn.Close()
	return true
}

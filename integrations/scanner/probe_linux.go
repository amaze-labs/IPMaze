package main

import (
	"encoding/binary"
	"math/rand/v2"
	"net"
	"net/netip"
	"os"
	"syscall"
)

// maxPacket is more than an Ethernet frame carries.
const maxPacket = 2048

// ---------------------------------------------------------------- ARP

type arpSocket struct {
	*receiver[arpReply]
	n    netip.Prefix
	at   station
	file *os.File
	raw  syscall.RawConn
}

func openLink(n netip.Prefix) (link, error) {
	at, err := findStation(n)
	if err != nil {
		return nil, err
	}
	// No protocol yet: with one, the socket would get the ARP of every
	// interface until it is bound to ours. SOCK_DGRAM leaves the Ethernet
	// header to the kernel.
	fd, err := syscall.Socket(syscall.AF_PACKET, syscall.SOCK_DGRAM|syscall.SOCK_NONBLOCK|syscall.SOCK_CLOEXEC, 0)
	if err != nil {
		return nil, socketError("ARP", os.NewSyscallError("socket", err))
	}
	if err := syscall.Bind(fd, &syscall.SockaddrLinklayer{Protocol: networkOrder(syscall.ETH_P_ARP), Ifindex: at.index}); err != nil {
		syscall.Close(fd)
		return nil, socketError("ARP", os.NewSyscallError("bind", err))
	}
	// A non-blocking descriptor in an os.File goes through Go's poller, so
	// closing it ends a read in progress.
	file := os.NewFile(uintptr(fd), "arp")
	raw, err := file.SyscallConn()
	if err != nil {
		file.Close()
		return nil, socketError("ARP", err)
	}
	s := &arpSocket{n: n, at: at, file: file, raw: raw}
	buf := make([]byte, maxPacket)
	s.receiver = receive(func() (arpReply, bool, error) {
		size, from, err := s.read(buf)
		if err != nil || !meantForUs(from) {
			return arpReply{}, false, err
		}
		r, ok := decodeARPReply(buf[:size])
		return r, ok, nil
	})
	return s, nil
}

// read waits for one packet. Not file.Read, which takes an empty one for the
// end of the file.
func (s *arpSocket) read(buf []byte) (int, syscall.Sockaddr, error) {
	var size int
	var from syscall.Sockaddr
	var err error
	closed := s.raw.Read(func(fd uintptr) bool {
		for {
			size, from, err = syscall.Recvfrom(int(fd), buf, 0)
			if err != syscall.EINTR {
				return err != syscall.EAGAIN
			}
		}
	})
	if closed != nil {
		return 0, nil, closed
	}
	return size, from, os.NewSyscallError("recvfrom", err)
}

// meantForUs: a promiscuous card, or an unknown VLAN, also brings the ARP of others.
func meantForUs(from syscall.Sockaddr) bool {
	l, ok := from.(*syscall.SockaddrLinklayer)
	return ok && l.Pkttype != syscall.PACKET_OTHERHOST
}

func (s *arpSocket) requestARP(target netip.Addr) error {
	to := syscall.SockaddrLinklayer{
		Protocol: networkOrder(syscall.ETH_P_ARP), Ifindex: s.at.index,
		Halen: 6, Addr: [8]byte{0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF},
	}
	packet := encodeARPRequest(s.at.ip, s.at.mac, target)
	var err error
	// Control, not Write: a full queue is one failed send, not a wait.
	closed := s.raw.Control(func(fd uintptr) { err = syscall.Sendto(int(fd), packet, 0, &to) })
	if closed != nil {
		return closed
	}
	return os.NewSyscallError("sendto", err)
}

func (s *arpSocket) usable() error {
	now, err := findStation(s.n)
	return stillThere(s.at, now, err)
}

func (s *arpSocket) own() map[netip.Addr]mac  { return s.at.own }
func (s *arpSocket) replies() <-chan arpReply { return s.out }
func (s *arpSocket) close() error             { return s.stop(s.file.Close) }

// networkOrder is htons: the kernel wants the protocol's bytes in the order
// they have on the wire.
func networkOrder(v uint16) uint16 {
	var b [2]byte
	binary.BigEndian.PutUint16(b[:], v)
	return binary.NativeEndian.Uint16(b[:])
}

// ---------------------------------------------------------------- ping

type icmpSocket struct {
	*receiver[pingReply]
	conn net.PacketConn
	id   uint16
}

func openPinger(n netip.Prefix) (pinger, error) {
	at, err := findStation(n)
	if err != nil {
		return nil, err
	}
	return listenICMP(at.ip)
}

// openRoutedPinger leaves the source address to the system, by its routes.
func openRoutedPinger() (pinger, error) { return listenICMP(netip.IPv4Unspecified()) }

func listenICMP(from netip.Addr) (pinger, error) {
	conn, err := net.ListenPacket("ip4:icmp", from.String())
	if err != nil {
		return nil, socketError("ping", err)
	}
	s := &icmpSocket{conn: conn, id: uint16(rand.Uint32())}
	buf := make([]byte, maxPacket)
	s.receiver = receive(func() (pingReply, bool, error) {
		size, from, err := conn.ReadFrom(buf)
		if err != nil {
			return pingReply{}, false, err
		}
		seq, ok := decodeEchoReply(buf[:size], s.id)
		if !ok {
			return pingReply{}, false, nil
		}
		a, ok := netip.AddrFromSlice(from.(*net.IPAddr).IP)
		return pingReply{a.Unmap(), seq}, ok, nil
	})
	return s, nil
}

func (s *icmpSocket) echo(target netip.Addr, seq uint16) error {
	_, err := s.conn.WriteTo(encodeEcho(s.id, seq), &net.IPAddr{IP: target.AsSlice()})
	return err
}

func (s *icmpSocket) answers() <-chan pingReply { return s.out }
func (s *icmpSocket) close() error              { return s.stop(s.conn.Close) }

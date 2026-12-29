package main

import (
	"syscall"
	"testing"
)

func TestMeantForUs(t *testing.T) {
	for name, c := range map[string]struct {
		kind uint8
		want bool
	}{
		"to this machine":    {syscall.PACKET_HOST, true},
		"to everybody":       {syscall.PACKET_BROADCAST, true},
		"to another machine": {syscall.PACKET_OTHERHOST, false},
	} {
		if got := meantForUs(&syscall.SockaddrLinklayer{Pkttype: c.kind}); got != c.want {
			t.Errorf("%s: got %v, want %v", name, got, c.want)
		}
	}
}

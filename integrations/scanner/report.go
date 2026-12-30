// What is sent of a scan, and the lines it leaves in the log. What differs from
// the inventory is worked out by IPMaze, and shown there.

package main

import (
	"bytes"
	"context"
	"fmt"
	"log/slog"
	"maps"
	"net/netip"
	"slices"
	"strings"
)

// How a network was scanned.
const (
	methodARP  = "arp"  // on this machine's segment
	methodPing = "ping" // behind a router
)

// scanReport is the body of POST /api/sites/{id}/agent/scan.
type scanReport struct {
	Subnet          string         `json:"subnet"`
	Method          string         `json:"method"`
	IntervalSeconds int            `json:"interval_seconds,omitempty"` // 0 = not known
	Excluded        []netip.Prefix `json:"excluded,omitempty"`
	Answers         []scanAnswer   `json:"answers"` // [] when nothing answered, never null
}

type scanAnswer struct {
	IP   netip.Addr `json:"ip"`
	MACs []scanMAC  `json:"macs,omitempty"` // by ARP
	Name string     `json:"name,omitempty"` // of the reverse DNS
	Port uint16     `json:"port,omitempty"` // the one that accepted, when TCP found it
}

type scanMAC struct {
	MAC    string `json:"mac"`
	Vendor string `json:"vendor,omitempty"`
}

// maxSentMACs is what IPMaze takes for one address.
const maxSentMACs = 8

// sighting is what a scan saw at an address that answered.
type sighting struct {
	macs []mac  // by ARP
	port uint16 // that accepted a connection
	ping *bool  // of a ping on the segment, only for the log
}

// reporter adds to what a scan saw who it may be, and writes it in the log.
type reporter struct {
	log     *slog.Logger
	dns     *namer  // nil = no names
	vendors vendors // none = no vendors
}

// answers is what is sent of the addresses that answered, in their order. It
// takes a while when there are names to ask for.
func (r *reporter) answers(ctx context.Context, seen map[netip.Addr]sighting) []scanAnswer {
	ips := slices.SortedFunc(maps.Keys(seen), netip.Addr.Compare)
	var names map[netip.Addr]string
	if r.dns != nil {
		names = r.dns.names(ctx, ips)
	}
	out := make([]scanAnswer, 0, len(ips))
	for _, ip := range ips {
		s := seen[ip]
		a := scanAnswer{IP: ip, Name: names[ip], Port: s.port}
		macs := slices.SortedFunc(slices.Values(s.macs), func(x, y mac) int { return bytes.Compare(x[:], y[:]) })
		for _, m := range macs[:min(len(macs), maxSentMACs)] {
			a.MACs = append(a.MACs, scanMAC{MAC: m.String(), Vendor: r.vendors.of([]mac{m})})
		}
		out = append(out, a)
	}
	return out
}

// write logs a scan IPMaze took: how many answered and, at DEBUG, each of them.
func (r *reporter) write(ctx context.Context, sent scanReport, seen map[netip.Addr]sighting) {
	r.log.Info("scan done", "network", sent.Subnet, "method", sent.Method, "answered", len(sent.Answers))
	for _, a := range sent.Answers {
		attrs := []slog.Attr{slog.String("network", sent.Subnet), slog.String("ip", a.IP.String())}
		add := func(key, value string) {
			if value != "" {
				attrs = append(attrs, slog.String(key, value))
			}
		}
		s := seen[a.IP]
		add("mac", joined(s.macs))
		add("vendor", r.vendors.of(s.macs))
		add("name", a.Name)
		if a.Port != 0 {
			attrs = append(attrs, slog.Int("port", int(a.Port)))
		}
		if s.ping != nil {
			add("ping", map[bool]string{true: "yes", false: "no"}[*s.ping])
		}
		r.log.LogAttrs(ctx, slog.LevelDebug, "found", attrs...)
	}
}

func joined[T any](values []T) string {
	s := make([]string, len(values))
	for i, v := range values {
		s[i] = fmt.Sprint(v)
	}
	return strings.Join(s, ",")
}

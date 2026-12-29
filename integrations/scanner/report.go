package main

import (
	"context"
	"fmt"
	"log/slog"
	"maps"
	"net/netip"
	"strings"
	"time"
)

// forgetAfter is how long a finding has to be gone to be written again: a day,
// or two intervals when that is longer, so that cycles far apart don't write
// everything every time.
func forgetAfter(interval time.Duration) time.Duration {
	return max(24*time.Hour, 2*interval)
}

// reporter writes what a comparison found: a summary every time, a finding only
// when it is new or says something new. It remembers in memory: a restart writes
// the whole list.
type reporter struct {
	log    *slog.Logger
	now    func() time.Time
	forget time.Duration
	last   map[string]time.Time // when each finding was last found
}

func (r *reporter) write(n netip.Prefix, res result) {
	differences, silent := 0, 0
	for _, f := range res.findings {
		switch f.kind {
		case didNotAnswer:
			silent++
		case nothingAnswered:
		default:
			differences++
		}
	}
	summary := []any{"network", n.String(), "method", res.method, "answered", res.answered, "match", res.matched}
	if res.method == methodPing {
		summary = append(summary, "leases", res.leases)
	}
	r.log.Info("scan done", append(summary, "differences", differences, "silent", silent)...)
	// The whole picture of this scan, for who asks for it: every time.
	for _, f := range res.found {
		r.log.LogAttrs(context.Background(), f.level, f.kind, attributes(n, f)...)
	}

	now := r.now()
	if r.last == nil {
		r.last = map[string]time.Time{}
	}
	// Also so that a device with random MACs doesn't make it grow for ever.
	maps.DeleteFunc(r.last, func(_ string, t time.Time) bool { return now.Sub(t) > r.forget })
	for _, f := range res.findings {
		key := identity(n, f)
		if _, known := r.last[key]; !known {
			r.log.LogAttrs(context.Background(), f.level, f.kind, attributes(n, f)...)
		}
		r.last[key] = now
	}
}

// identity is what makes a finding the same as one already written: where it is
// and what it says. Not the ping, the port, nor the hint: a device that answers a
// ping only now is no news. The lists come sorted.
func identity(n netip.Prefix, f finding) string {
	ip := f.ip
	if f.count > 0 {
		// A line about many addresses names the lowest, which changes with who
		// is there, like how many they are.
		ip = netip.Addr{}
	}
	return fmt.Sprintf("%s|%s|%s|%s|%s|%q|%q|%s", n, f.kind, f.level, ip, f.macs, f.device, f.owner, f.recorded)
}

// attributes of a finding's line, each only when it applies.
func attributes(n netip.Prefix, f finding) []slog.Attr {
	out := []slog.Attr{slog.String("network", n.String())}
	add := func(key, value string) {
		if value != "" {
			out = append(out, slog.String(key, value))
		}
	}
	if f.ip.IsValid() {
		add("ip", f.ip.String())
	}
	add("mac", joined(f.macs))
	add("device", f.device)
	add("owner", f.owner)
	add("recorded", joined(f.recorded))
	if f.count > 0 {
		out = append(out, slog.Int("addresses", f.count))
	}
	add("pool", f.pool)
	add("hint", f.hint)
	if f.port != 0 {
		out = append(out, slog.Int("port", int(f.port)))
	}
	if f.ping != nil {
		add("ping", map[bool]string{true: "yes", false: "no"}[*f.ping])
	}
	return out
}

func joined[T any](values []T) string {
	s := make([]string, len(values))
	for i, v := range values {
		s[i] = fmt.Sprint(v)
	}
	return strings.Join(s, ",")
}

// The loop: every SCAN_INTERVAL_SECONDS it reads IPMaze once, then scans each
// network, compares and writes the differences in its log.

package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"net"
	"net/netip"
	"os"
	"os/signal"
	"slices"
	"strings"
	"syscall"
	"time"
)

// replyWait is how long the last answers of a pass are waited for.
const replyWait = 2 * time.Second

type agent struct {
	c                config
	api              *client
	rep              *reporter
	openLink         func(netip.Prefix) (link, error)
	openPinger       func(netip.Prefix) (pinger, error)
	openRoutedPinger func() (pinger, error) // for a network behind a router
	connect          connector              // there too
	wait             time.Duration
	local            map[netip.Prefix]bool // the networks this machine was seen to have an address in
}

// cycle scans every network once. It logs what failed; the returned error is
// for the exit code. A cancelled ctx is no failure and nothing is logged.
func (a *agent) cycle(ctx context.Context) error {
	snap, err := a.api.load(ctx)
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err != nil {
		// Without IPMaze there is nothing to compare with: nothing is scanned.
		a.rep.log.Warn("cycle skipped", "error", err)
		return err
	}
	var failed []error
	for _, n := range a.c.networks {
		err := a.scan(ctx, snap, n)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err != nil {
			a.rep.log.Error("scan failed", "network", n.String(), "error", err)
			failed = append(failed, fmt.Errorf("network %s: %w", n, err))
		}
	}
	return errors.Join(failed...)
}

// scan is one network: what IPMaze records, what answers, the report.
func (a *agent) scan(ctx context.Context, snap snapshot, n netip.Prefix) error {
	inv, err := a.api.inventory(ctx, snap, n)
	if err != nil {
		return err
	}
	l, err := a.openLink(n)
	if err == nil || hasAddress(err) {
		if a.local == nil {
			a.local = map[netip.Prefix]bool{}
		}
		a.local[n] = true
	}
	if errors.Is(err, errNoInterface) {
		// Some systems take the address away with the link.
		if a.local[n] {
			return fmt.Errorf("this machine no longer has an address in %s", n)
		}
		return a.scanRouted(ctx, inv, n)
	}
	if err != nil {
		return err
	}
	targets := a.c.targets(n)
	found, err := sweep(ctx, l, targets, a.c.rate, a.wait)
	own := l.own()
	l.close()
	if err != nil {
		return err
	}
	seen := map[netip.Addr]sighting{}
	for ip, macs := range found {
		seen[ip] = sighting{macs: macs}
	}
	if a.c.ping {
		var others []netip.Addr // this machine isn't pinged
		for _, ip := range targets {
			if _, ours := own[ip]; !ours && found[ip] != nil {
				others = append(others, ip)
			}
		}
		answered, err := a.ping(ctx, n, others)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err != nil {
			// It only adds to the lines: the report is still worth writing.
			a.rep.log.Warn("ping failed, the report is without it", "network", n.String(), "error", err)
		} else {
			for _, ip := range others {
				s, yes := seen[ip], answered[ip]
				s.ping = &yes
				seen[ip] = s
			}
		}
	}
	a.rep.write(ctx, n, compare(inv, targets, seen))
	return nil
}

// scanRouted is scan for a network behind a router: no ARP there, so what counts
// is who answers the ping, or accepts a connection.
func (a *agent) scanRouted(ctx context.Context, inv inventory, n netip.Prefix) error {
	if !a.c.ping {
		return fmt.Errorf("%s is behind a router and SCAN_PING is false", n)
	}
	pg, err := a.openRoutedPinger()
	if err != nil {
		return err
	}
	defer pg.close()
	targets := a.c.targets(n)
	// Twice: the first packet is often lost while the router resolves.
	answered, err := pingAll(ctx, pg, targets, 2, timeOf(1, a.c.rate), a.wait)
	if err != nil {
		return err
	}
	var silent []netip.Addr
	for _, ip := range targets {
		if !answered[ip] {
			silent = append(silent, ip)
		}
	}
	ports, err := connectAll(ctx, a.connect, silent, a.c.tcpPorts, a.c.rate)
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err != nil {
		// What was found until then is still worth writing.
		a.rep.log.Warn("tcp failed", "network", n.String(), "error", err)
	}
	for ip := range ports {
		answered[ip] = true
	}
	res := compareRouted(inv, targets, answered)
	res.byTCP(ports)
	a.rep.write(ctx, n, res)
	return nil
}

// ping asks devices of the segment this machine is on. The kernel may send an
// ARP request of its own before an echo, so each gets the time of two packets.
func (a *agent) ping(ctx context.Context, n netip.Prefix, targets []netip.Addr) (map[netip.Addr]bool, error) {
	pg, err := a.openPinger(n)
	if err != nil {
		return nil, err
	}
	defer pg.close()
	return pingAll(ctx, pg, targets, 1, timeOf(2, a.c.rate), a.wait)
}

func parseLogLevel(s string) slog.Level {
	switch strings.ToUpper(strings.TrimSpace(s)) {
	case "DEBUG":
		return slog.LevelDebug
	case "WARN", "WARNING":
		return slog.LevelWarn
	case "ERROR":
		return slog.LevelError
	}
	return slog.LevelInfo
}

func main() {
	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stderr,
		&slog.HandlerOptions{Level: parseLogLevel(os.Getenv("SCAN_LOG_LEVEL"))})))
	c, err := loadConfig(os.Getenv)
	if err != nil {
		var ce configError
		if errors.As(err, &ce) {
			slog.Error("configuration error", "key", ce.key, "error", ce.msg)
		} else {
			slog.Error("configuration error", "error", err)
		}
		os.Exit(2)
	}
	if strings.HasPrefix(c.ipmazeURL, "http://") {
		slog.Warn("IPMAZE_URL is not https:// — the API token travels in cleartext on every request")
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	rep := &reporter{log: slog.Default(), now: time.Now, forget: forgetAfter(c.interval), vendors: loadVendors(vendorsFile)}
	if c.dns {
		rep.dns = &namer{resolve: net.DefaultResolver.LookupAddr, each: 2 * time.Second, all: 10 * time.Second}
	}
	a := &agent{c: c, api: newClient(c), rep: rep,
		openLink: openLink, openPinger: openPinger, openRoutedPinger: openRoutedPinger, connect: connectTCP, wait: replyWait}
	slog.Info("IPMaze network scanner starting",
		"target", c.ipmazeURL, "site", c.siteID, "networks", joined(c.networks),
		"interval", c.interval.String(), "rate", c.rate, "ping", c.ping, "tcp_ports", joined(c.tcpPorts),
		"dns", c.dns, "vendors", len(rep.vendors),
		"extra_headers", strings.Join(slices.Sorted(maps.Keys(c.extraHeaders)), ","))

	for {
		start := time.Now()
		err := a.cycle(ctx)
		if ctx.Err() != nil {
			slog.Info("scanner stopped")
			return
		}
		if c.runOnce {
			if err != nil {
				os.Exit(1)
			}
			return
		}
		select {
		case <-ctx.Done():
			slog.Info("scanner stopped")
			return
		case <-time.After(max(0, c.interval-time.Since(start))):
		}
	}
}

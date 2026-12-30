// Who a device may be, for the person who reads about it in IPMaze or in the
// log: what the DNS calls its address, and who made its network card.

package main

import (
	"bufio"
	"context"
	"encoding/hex"
	"io"
	"net/netip"
	"os"
	"strings"
	"sync"
	"time"
)

// ---------------------------------------------------------------- DNS

// maxName is the longest name the DNS has.
const maxName = 253

// namesAtOnce is how many names are asked for at the same time.
const namesAtOnce = 10

// namer asks the DNS for the names of addresses.
type namer struct {
	resolve   func(ctx context.Context, addr string) ([]string, error)
	each, all time.Duration // for one address, and for a whole network
}

// names returns the ones it gets in time. An address without one is no error:
// most have none.
func (n *namer) names(ctx context.Context, addrs []netip.Addr) map[netip.Addr]string {
	ctx, cancel := context.WithTimeout(ctx, n.all)
	defer cancel()
	out := map[netip.Addr]string{}
	var lock sync.Mutex
	var asking sync.WaitGroup
	slots := make(chan struct{}, namesAtOnce)
	for _, a := range addrs {
		select {
		case slots <- struct{}{}:
		case <-ctx.Done():
		}
		if ctx.Err() != nil {
			break
		}
		asking.Add(1)
		go func() {
			defer func() { <-slots; asking.Done() }()
			if name := n.name(ctx, a); name != "" {
				lock.Lock()
				out[a] = name
				lock.Unlock()
			}
		}()
	}
	asking.Wait()
	return out
}

// name is the first of an address's names in alphabetical order, so that it
// doesn't change from one scan to the next. A DHCP client chooses its own.
func (n *namer) name(ctx context.Context, a netip.Addr) string {
	ctx, cancel := context.WithTimeout(ctx, n.each)
	defer cancel()
	// Good names may come with an error, about another record of the address.
	found, _ := n.resolve(ctx, a.String())
	first := ""
	for _, name := range found {
		name = strings.TrimSuffix(name, ".")
		if name != "" && (first == "" || name < first) {
			first = name
		}
	}
	if r := []rune(first); len(r) > maxName {
		return string(r[:maxName])
	}
	return first
}

// ---------------------------------------------------------------- vendors

// vendors are the makers of network cards, by the first half of their MACs.
type vendors map[[3]byte]string

// vendorsFile is where the image has the list.
const vendorsFile = "/usr/share/ipmaze-scanner/oui.txt"

// divided is who the IEEE's list names for a prefix it shares out among several
// makers: which one it is, the list doesn't say.
const divided = "IEEE Registration Authority"

// loadVendors has none when the file isn't there: the binary works alone too.
func loadVendors(path string) vendors {
	f, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer f.Close()
	v, err := readVendors(f)
	if err != nil {
		return nil
	}
	return v
}

// readVendors reads lines like `3C-A6-F6   (hex)		Apple, Inc.` and skips the
// others.
func readVendors(r io.Reader) (vendors, error) {
	v := vendors{}
	lines := bufio.NewScanner(r)
	for lines.Scan() {
		prefix, name, ok := strings.Cut(lines.Text(), "(hex)")
		name = strings.TrimSpace(name)
		b, err := hex.DecodeString(strings.ReplaceAll(strings.TrimSpace(prefix), "-", ""))
		if ok && err == nil && len(b) == 3 && name != "" && name != divided {
			v[[3]byte(b)] = name
		}
	}
	return v, lines.Err()
}

// unknownVendor holds a MAC's place in a list of vendors.
const unknownVendor = "unknown"

// of names the maker of each MAC, in their order; empty when none is known.
func (v vendors) of(macs []mac) string {
	var out []string
	known := false
	for _, m := range macs {
		name, ok := v[[3]byte(m[:3])]
		if !ok || m.local() {
			out = append(out, unknownVendor)
			continue
		}
		out, known = append(out, name), true
	}
	if !known {
		return ""
	}
	return strings.Join(out, " | ")
}

// IPMaze network scanner (#595): scans networks with ARP, ping and TCP and sends
// IPMaze what answered. It reads nothing from IPMaze.
package main

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/netip"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// config is what the scanner reads from the environment.
type config struct {
	ipmazeURL, siteID, token string
	extraHeaders             map[string]string
	networks, exclude        []netip.Prefix // a single excluded address is a /32
	interval, httpTimeout    time.Duration
	rate                     int      // packets a second, ARP and ping together, and TCP connections
	tcpPorts                 []uint16 // tried behind a router, in this order; none = no TCP
	ping, dns, runOnce       bool
}

// A scanned network is a segment: no larger than a /20, and at least two hosts.
const minBits, maxBits = 20, 30

// targets are the addresses of n to probe: the usable ones, less the excluded.
// n is one of c.networks: IPv4, /30 or larger.
func (c config) targets(n netip.Prefix) []netip.Addr {
	first := n.Masked().Addr().As4()
	base := binary.BigEndian.Uint32(first[:])
	size := uint32(1) << (32 - n.Bits())
	var out []netip.Addr
	// The first address is the network's own and the last the broadcast.
	for i := uint32(1); i < size-1; i++ {
		var b [4]byte
		binary.BigEndian.PutUint32(b[:], base+i)
		a := netip.AddrFrom4(b)
		if !slices.ContainsFunc(c.exclude, func(p netip.Prefix) bool { return p.Contains(a) }) {
			out = append(out, a)
		}
	}
	return out
}

// maxExcluded is what IPMaze takes for one network.
const maxExcluded = 100

// excluded are the exclusions that touch n, each once: what is reported of it.
func (c config) excluded(n netip.Prefix) []netip.Prefix {
	var out []netip.Prefix
	for _, p := range c.exclude {
		if p.Overlaps(n) && !slices.Contains(out, p) {
			out = append(out, p)
		}
	}
	return out
}

// ---------------------------------------------------------------- env

// configError is a configuration problem: exit code 2, the variable named.
type configError struct{ key, msg string }

func (e configError) Error() string { return e.key + ": " + e.msg }

type env func(string) string

func (g env) str(key string) string { return strings.TrimSpace(g(key)) }

// number reads a whole number from min to max.
func (g env) number(key string, def, min, max int) (int, error) {
	v := g.str(key)
	if v == "" {
		return def, nil
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < min || n > max {
		return 0, configError{key, fmt.Sprintf("a whole number from %d to %d", min, max)}
	}
	return n, nil
}

// maxSeconds, a week, keeps a huge value from overflowing time.Duration.
const maxSeconds = 604800

func (g env) seconds(key string, def, min int) (time.Duration, error) {
	n, err := g.number(key, def, min, maxSeconds)
	return time.Duration(n) * time.Second, err
}

// bool refuses what it doesn't know: a typo must not silently change what is
// sent on the network.
func (g env) bool(key string, def bool) (bool, error) {
	switch strings.ToLower(g.str(key)) {
	case "":
		return def, nil
	case "1", "true", "yes", "on":
		return true, nil
	case "0", "false", "no", "off":
		return false, nil
	}
	return false, configError{key, "one of true, false, 1, 0, yes, no, on, off"}
}

// list splits on commas; spaces and empty items (a trailing comma) don't count.
func (g env) list(key string) []string {
	var out []string
	for _, s := range strings.Split(g(key), ",") {
		if s = strings.TrimSpace(s); s != "" {
			out = append(out, s)
		}
	}
	return out
}

// ipv4Prefix reads an IPv4 CIDR with no host bits: 10.20.0.5/24 could mean the
// address or the whole network, so neither is guessed.
func ipv4Prefix(s string) (netip.Prefix, error) {
	p, err := netip.ParsePrefix(s)
	if err != nil || !p.Addr().Is4() {
		return p, fmt.Errorf("%q is not an IPv4 CIDR", s)
	}
	if p != p.Masked() {
		return p, fmt.Errorf("%q has host bits set, the network is %s", s, p.Masked())
	}
	return p, nil
}

func parseNetworks(items []string) ([]netip.Prefix, error) {
	var out []netip.Prefix
	for _, s := range items {
		p, err := ipv4Prefix(s)
		if err != nil {
			return nil, err
		}
		if p.Bits() < minBits || p.Bits() > maxBits {
			return nil, fmt.Errorf("%s: from /%d to /%d", p, minBits, maxBits)
		}
		if slices.Contains(out, p) {
			return nil, fmt.Errorf("%s given twice", p)
		}
		out = append(out, p)
	}
	if len(out) == 0 {
		return nil, errors.New("no network given")
	}
	return out, nil
}

func parseExclude(items []string) ([]netip.Prefix, error) {
	var out []netip.Prefix
	for _, s := range items {
		if a, err := netip.ParseAddr(s); err == nil && a.Is4() {
			out = append(out, netip.PrefixFrom(a, 32))
			continue
		}
		p, err := ipv4Prefix(s)
		if err != nil {
			if !strings.Contains(s, "/") {
				err = fmt.Errorf("%q is not an IPv4 address or CIDR", s)
			}
			return nil, err
		}
		out = append(out, p)
	}
	return out, nil
}

// Each port costs a pass on every silent address.
const maxPorts = 10

func parsePorts(items []string) ([]uint16, error) {
	var out []uint16
	for _, s := range items {
		n, err := strconv.ParseUint(s, 10, 16)
		if err != nil || n == 0 {
			return nil, fmt.Errorf("%q is not a port, 1 to 65535", s)
		}
		if slices.Contains(out, uint16(n)) {
			return nil, fmt.Errorf("%d given twice", n)
		}
		out = append(out, uint16(n))
	}
	if len(out) == 0 || len(out) > maxPorts {
		return nil, fmt.Errorf("from 1 to %d ports, or off", maxPorts)
	}
	return out, nil
}

// defaultPorts are what most devices with a page or a shell accept.
var defaultPorts = []uint16{443, 80, 22}

var uuidPattern = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

func loadConfig(get env) (config, error) {
	var c config
	var err error
	// Every missing required variable at once, so the operator fixes them in one go.
	var missing []string
	need := func(key string) string {
		v := get.str(key)
		if v == "" {
			missing = append(missing, key)
		}
		return v
	}
	c.ipmazeURL = strings.TrimRight(need("IPMAZE_URL"), "/")
	c.siteID = strings.ToLower(need("IPMAZE_SITE_ID")) // as IPMaze writes it
	c.token = need("IPMAZE_TOKEN")
	need("SCAN_NETWORKS")
	if len(missing) > 0 {
		return c, configError{strings.Join(missing, ", "), "missing required environment variable"}
	}
	if !strings.HasPrefix(c.ipmazeURL, "https://") && !strings.HasPrefix(c.ipmazeURL, "http://") {
		return c, configError{"IPMAZE_URL", "must start with https:// (or http:// on a trusted network)"}
	}
	// It goes into request paths as it is.
	if !uuidPattern.MatchString(c.siteID) {
		return c, configError{"IPMAZE_SITE_ID", "the site's id, a UUID"}
	}
	if c.extraHeaders, err = parseExtraHeaders(get("IPMAZE_EXTRA_HEADERS")); err != nil {
		return c, configError{"IPMAZE_EXTRA_HEADERS", err.Error()}
	}
	if c.networks, err = parseNetworks(get.list("SCAN_NETWORKS")); err != nil {
		return c, configError{"SCAN_NETWORKS", err.Error()}
	}
	if c.exclude, err = parseExclude(get.list("SCAN_EXCLUDE")); err != nil {
		return c, configError{"SCAN_EXCLUDE", err.Error()}
	}
	for _, n := range c.networks {
		if len(c.targets(n)) == 0 {
			return c, configError{"SCAN_EXCLUDE", fmt.Sprintf("every address of %s is excluded: take it out of SCAN_NETWORKS", n)}
		}
		if found := len(c.excluded(n)); found > maxExcluded {
			return c, configError{"SCAN_EXCLUDE", fmt.Sprintf(
				"%d exclusions in %s, at most %d for a network: put neighbouring addresses in one CIDR", found, n, maxExcluded)}
		}
	}
	if c.interval, err = get.seconds("SCAN_INTERVAL_SECONDS", 3600, 60); err != nil {
		return c, err
	}
	if c.httpTimeout, err = get.seconds("SCAN_HTTP_TIMEOUT_SECONDS", 20, 1); err != nil {
		return c, err
	}
	if c.rate, err = get.number("SCAN_RATE", 50, 1, 1000); err != nil {
		return c, err
	}
	if c.ping, err = get.bool("SCAN_PING", true); err != nil {
		return c, err
	}
	if c.dns, err = get.bool("SCAN_DNS", true); err != nil {
		return c, err
	}
	switch v := get.str("SCAN_TCP_PORTS"); {
	case v == "":
		c.tcpPorts = slices.Clone(defaultPorts)
	case !strings.EqualFold(v, "off"):
		if c.tcpPorts, err = parsePorts(get.list("SCAN_TCP_PORTS")); err != nil {
			return c, configError{"SCAN_TCP_PORTS", err.Error()}
		}
	}
	if c.runOnce, err = get.bool("SCAN_RUN_ONCE", false); err != nil {
		return c, err
	}
	return c, nil
}

// ---------------------------------------------------------------- extra headers (as in the speedtest agent, #497)

var reservedHeaders = map[string]bool{
	"Authorization": true, "Content-Type": true, "Host": true, "Content-Length": true,
}

// parseExtraHeaders reads a one-line JSON object of header name → string
// value. Errors never quote a value: values are credentials.
func parseExtraHeaders(raw string) (map[string]string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	var in map[string]string
	if err := json.Unmarshal([]byte(raw), &in); err != nil {
		return nil, errors.New(`not a JSON object of string values, e.g. {"X-Name":"value"}`)
	}
	out := make(map[string]string, len(in))
	for name, value := range in {
		if !validHeaderName(name) {
			return nil, fmt.Errorf("invalid header name %q", name)
		}
		canon := http.CanonicalHeaderKey(name)
		if reservedHeaders[canon] {
			return nil, fmt.Errorf("header %s is set by the agent itself", canon)
		}
		if _, dup := out[canon]; dup {
			return nil, fmt.Errorf("header %s given twice", canon)
		}
		if strings.ContainsAny(value, "\r\n\x00") {
			return nil, fmt.Errorf("value of header %s contains a line break or NUL", canon)
		}
		out[canon] = value
	}
	return out, nil
}

// validHeaderName: an RFC 9110 token (letters, digits and !#$%&'*+-.^_`|~).
func validHeaderName(name string) bool {
	if name == "" {
		return false
	}
	for _, c := range name {
		switch {
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9':
		case strings.ContainsRune("!#$%&'*+-.^_`|~", c):
		default:
			return false
		}
	}
	return true
}

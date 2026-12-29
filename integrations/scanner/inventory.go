package main

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strings"
)

// ---------------------------------------------------------------- MAC

type mac [6]byte

var macSeparators = strings.NewReplacer(":", "", "-", "", " ", "")

// parseMAC reads what IPMaze accepts: six bytes of hex, with or without
// separators.
func parseMAC(s string) (mac, error) {
	var m mac
	b, err := hex.DecodeString(macSeparators.Replace(s))
	if err != nil || len(b) != len(m) {
		return m, fmt.Errorf("%q is not a MAC address", s)
	}
	copy(m[:], b)
	return m, nil
}

func (m mac) String() string {
	return fmt.Sprintf("%02X:%02X:%02X:%02X:%02X:%02X", m[0], m[1], m[2], m[3], m[4], m[5])
}

// local: locally administered, so given by software and not by a maker.
func (m mac) local() bool { return m[0]&0x02 != 0 }

// ---------------------------------------------------------------- inventory

// device is a host or an appliance with every MAC recorded on it.
type device struct {
	id, name string // name falls back to the id
	macs     map[mac]bool
	dhcp     bool                    // a DHCP interface on this network
	addrs    map[netip.Addr]recorded // its addresses on this network
}

type recorded struct {
	mac           *mac // of this very address; nil = not recorded
	macUnknowable bool // a further appliance address with no port
}

type owner struct {
	kind     string // host, appliance, vip, reservation, gateway, hidden
	name     string // of a reservation, what the address is kept for
	deviceID string // host and appliance only
}

// inventory is what IPMaze records about one network.
type inventory struct {
	network            netip.Prefix
	gateway            netip.Addr // zero = none recorded
	dhcpStart, dhcpEnd netip.Addr // zero = no pool recorded
	owners             map[netip.Addr]owner
	devices            map[string]*device
}

// pool says where an address is with respect to the DHCP pool.
func (inv inventory) pool(a netip.Addr) string {
	switch {
	case !inv.dhcpStart.IsValid():
		return "unknown"
	case a.Compare(inv.dhcpStart) >= 0 && a.Compare(inv.dhcpEnd) <= 0:
		return "inside"
	}
	return "outside"
}

// ---------------------------------------------------------------- answers

// Only the fields the comparison uses. A limited token (#688) gets a hidden
// one as null and finds its name in Withheld.
type apiNetwork struct {
	ID        string   `json:"id"`
	Subnet    string   `json:"subnet"`
	Kind      string   `json:"kind"`
	SiteID    string   `json:"site_id"`
	Gateway   string   `json:"gateway"`
	DHCPStart string   `json:"dhcp_start"`
	DHCPEnd   string   `json:"dhcp_end"`
	Withheld  []string `json:"_withheld"`
}

type apiRef struct {
	ID string `json:"id"`
}

type apiHost struct {
	ID         string `json:"id"`
	Hostname   string `json:"hostname"`
	Interfaces []struct {
		IP         string   `json:"ip"`
		MAC        string   `json:"mac"`
		Addressing string   `json:"addressing"`
		Network    *apiRef  `json:"network"`
		Withheld   []string `json:"_withheld"`
	} `json:"interfaces"`
	Withheld []string `json:"_withheld"`
}

type apiAppliance struct {
	ID                string  `json:"id"`
	Name              string  `json:"name"`
	ManagementIP      string  `json:"management_ip"`
	ManagementMAC     string  `json:"management_mac"`
	ManagementNetwork *apiRef `json:"management_network"`
	Addresses         []struct {
		IP       string   `json:"ip"`
		Network  *apiRef  `json:"network"`
		PortID   string   `json:"port_id"`
		Withheld []string `json:"_withheld"`
	} `json:"addresses"`
	Ports []struct {
		ID       string   `json:"id"`
		MAC      string   `json:"mac"`
		Withheld []string `json:"_withheld"`
	} `json:"ports"`
	Withheld []string `json:"_withheld"`
}

type apiAddress struct {
	IP          string   `json:"ip"`
	Kind        string   `json:"kind"`
	Label       string   `json:"label"` // of a reservation: what it is for
	Hostname    string   `json:"hostname"`
	HostID      string   `json:"host_id"`
	ApplianceID string   `json:"appliance_id"`
	VIPID       string   `json:"vip_id"`
	Withheld    []string `json:"_withheld"`
}

// ---------------------------------------------------------------- withheld

// The fields the comparison needs, each with the property a token must read
// for it, as backend/token_limits.py calls it. A field that isn't here (a
// name, a note) may stay hidden.
var (
	hostFields      = map[string]string{"interfaces": "interfaces.host_id"}
	interfaceFields = map[string]string{"mac": "interfaces.mac", "network": "interfaces.network_id"}
	applianceFields = map[string]string{
		"management_mac":     "appliances.management_mac",
		"management_network": "appliances.network_ids", "addresses": "appliances.addresses",
		// Any property of a port gives the list; the MAC is the one needed.
		"ports": "ports.mac",
	}
	addressFields = map[string]string{"network": "appliances.network_ids", "port_id": "ports.mac"}
	portFields    = map[string]string{"mac": "ports.mac"}
)

// Needed only of what is on the scanned network: a public address elsewhere is
// hidden from most tokens and changes nothing there.
var (
	scannedInterfaceFields = map[string]string{"ip": "interfaces.ip", "addressing": "interfaces.addressing"}
	scannedApplianceFields = map[string]string{"management_ip": "appliances.management_ip"}
	scannedAddressFields   = map[string]string{"ip": "appliances.addresses"}
)

// An address row says whose it is only to a token that reads all of these.
// Without it, anything answering there would pass for a match.
var rowOwners = map[string]struct {
	field string
	props []string
}{
	"host":      {"host_id", []string{"interfaces.ip", "interfaces.host_id"}},
	"appliance": {"appliance_id", []string{"appliances.management_ip", "appliances.addresses"}},
}

// maybePublic are the properties that hold an address or a subnet.
var maybePublic = []string{
	"interfaces.ip", "appliances.management_ip", "appliances.addresses",
	"networks.subnet", "networks.gateway", "networks.dhcp_start", "networks.dhcp_end",
}

// missing collects the properties the token may not read.
type missing []string

func (m *missing) add(fields map[string]string, withheld []string) {
	for _, f := range withheld {
		if prop, ok := fields[f]; ok {
			*m = append(*m, prop)
		}
	}
}

// err fails the cycle: a hidden value taken for one nobody recorded would be
// reported as a difference.
func (m missing) err() error {
	if len(m) == 0 {
		return nil
	}
	slices.Sort(m)
	list := slices.Compact(m)
	msg := "the token may not read " + strings.Join(list, ", ")
	// IPMaze hides a public address from a token that reads the field but not
	// the public addresses.
	if slices.ContainsFunc(list, func(p string) bool { return slices.Contains(maybePublic, p) }) {
		msg += " (a public address also needs lines.public_addresses)"
	}
	return fmt.Errorf("%s", msg)
}

// ---------------------------------------------------------------- client

const maxBody = 64 << 20

type client struct {
	cfg  config
	http *http.Client
}

func newClient(c config) *client {
	return &client{cfg: c, http: &http.Client{
		Timeout: c.httpTimeout,
		// A redirect would take the token to wherever it points.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

// get reads one answer. The scanner only reads: there is no other method.
func (c *client) get(ctx context.Context, path string, out any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.cfg.ipmazeURL+path, nil)
	if err != nil {
		return err
	}
	for k, v := range c.cfg.extraHeaders {
		req.Header.Set(k, v)
	}
	req.Header.Set("Authorization", "Bearer "+c.cfg.token)
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxBody+1))
	if err != nil {
		return fmt.Errorf("GET %s: %w", path, err)
	}
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("GET %s: IPMaze answered %d%s", path, resp.StatusCode, c.detail(data))
	}
	if len(data) > maxBody {
		return fmt.Errorf("GET %s: the answer is over %d MiB", path, maxBody>>20)
	}
	if err := json.Unmarshal(data, out); err != nil {
		return fmt.Errorf("GET %s: not the answer of IPMaze: %w", path, err)
	}
	return nil
}

// detail is what IPMaze says about an error (which property a token lacks,
// say). Nothing else of the body is logged, and no secret even from there: a
// proxy may say back what it was sent.
func (c *client) detail(body []byte) string {
	var e struct {
		Detail string `json:"detail"`
	}
	if json.Unmarshal(body, &e) != nil || e.Detail == "" {
		return ""
	}
	s := e.Detail
	secrets := []string{c.cfg.token}
	for _, v := range c.cfg.extraHeaders {
		secrets = append(secrets, v)
	}
	for _, secret := range secrets {
		if secret != "" {
			s = strings.ReplaceAll(s, secret, "***")
		}
	}
	if len(s) > 300 {
		s = s[:300]
	}
	return ": " + s
}

// snapshot is the three answers read once per cycle.
type snapshot struct {
	networks   []apiNetwork
	hosts      []apiHost
	appliances []apiAppliance
}

func (c *client) load(ctx context.Context) (snapshot, error) {
	var s snapshot
	if err := c.get(ctx, "/api/networks", &s.networks); err != nil {
		return s, err
	}
	if err := c.get(ctx, "/api/hosts/overview", &s.hosts); err != nil {
		return s, err
	}
	if err := c.get(ctx, "/api/appliances/overview", &s.appliances); err != nil {
		return s, err
	}
	// Anywhere in the answers, not only on a scanned network: the MACs of a
	// device come from all of it, and without the network of a thing nothing
	// says whether it is on the scanned one.
	var m missing
	for _, n := range s.networks {
		// Without it no network can be told to be the site's.
		m.add(map[string]string{"site_id": "networks.site_id"}, n.Withheld)
	}
	for _, h := range s.hosts {
		m.add(hostFields, h.Withheld)
		for _, i := range h.Interfaces {
			m.add(interfaceFields, i.Withheld)
		}
	}
	for _, a := range s.appliances {
		m.add(applianceFields, a.Withheld)
		for _, x := range a.Addresses {
			m.add(addressFields, x.Withheld)
		}
		for _, p := range a.Ports {
			m.add(portFields, p.Withheld)
		}
	}
	return s, m.err()
}

// find picks the site's network with that subnet: the same one may be recorded
// at another site (#724).
func (c *client) find(networks []apiNetwork, n netip.Prefix) (apiNetwork, error) {
	var found []apiNetwork
	hidden := false
	for _, x := range networks {
		if x.Kind == "mesh" || x.SiteID != c.cfg.siteID {
			continue
		}
		if slices.Contains(x.Withheld, "subnet") {
			hidden = true
			continue
		}
		if p, err := netip.ParsePrefix(x.Subnet); err == nil && p.Masked() == n {
			found = append(found, x)
		}
	}
	switch {
	case len(found) == 1:
		return found[0], nil
	case len(found) > 1:
		return apiNetwork{}, fmt.Errorf("%s: recorded %d times at the site", n, len(found))
	case hidden:
		// It may be one of those the token can't read.
		return apiNetwork{}, fmt.Errorf("%s: %w", n, missing{"networks.subnet"}.err())
	}
	return apiNetwork{}, fmt.Errorf("%s: no network with this subnet at the site: check IPMAZE_SITE_ID, "+
		"and X-Tenant-ID in IPMAZE_EXTRA_HEADERS for a personal token on a shared workspace", n)
}

func (c *client) inventory(ctx context.Context, s snapshot, n netip.Prefix) (inventory, error) {
	inv := inventory{network: n, owners: map[netip.Addr]owner{}, devices: map[string]*device{}}
	net, err := c.find(s.networks, n)
	if err != nil {
		return inv, err
	}
	var m missing
	m.add(map[string]string{
		// With the gateway hidden the API leaves its row out, and its address
		// would look unrecorded.
		"gateway": "networks.gateway", "dhcp_start": "networks.dhcp_start", "dhcp_end": "networks.dhcp_end",
	}, net.Withheld)
	if gw, err := netip.ParseAddr(net.Gateway); err == nil {
		inv.gateway = gw
	}
	start, errStart := netip.ParseAddr(net.DHCPStart)
	end, errEnd := netip.ParseAddr(net.DHCPEnd)
	if errStart == nil && errEnd == nil {
		inv.dhcpStart, inv.dhcpEnd = start, end
	}

	for _, h := range s.hosts {
		d := newDevice(h.ID, h.Hostname)
		for _, i := range h.Interfaces {
			hw := d.addMAC(i.MAC)
			if i.Network == nil || i.Network.ID != net.ID {
				continue
			}
			m.add(scannedInterfaceFields, i.Withheld)
			if i.Addressing == "dhcp" {
				d.dhcp = true
			}
			d.addAddr(i.IP, recorded{mac: hw})
		}
		inv.devices[d.id] = d
	}
	for _, a := range s.appliances {
		d := newDevice(a.ID, a.Name)
		management := d.addMAC(a.ManagementMAC)
		ports := map[string]*mac{}
		for _, p := range a.Ports {
			ports[p.ID] = d.addMAC(p.MAC)
		}
		if a.ManagementNetwork != nil && a.ManagementNetwork.ID == net.ID {
			m.add(scannedApplianceFields, a.Withheld)
			d.addAddr(a.ManagementIP, recorded{mac: management})
		}
		for _, x := range a.Addresses {
			if x.Network != nil && x.Network.ID == net.ID {
				m.add(scannedAddressFields, x.Withheld)
				d.addAddr(x.IP, recorded{mac: ports[x.PortID], macUnknowable: x.PortID == ""})
			}
		}
		inv.devices[d.id] = d
	}

	if err := m.err(); err != nil {
		return inv, fmt.Errorf("%s: %w", n, err)
	}

	var rows []apiAddress
	if err := c.get(ctx, "/api/networks/"+url.PathEscape(net.ID)+"/addresses", &rows); err != nil {
		return inv, err
	}
	for _, r := range rows {
		if o, ok := rowOwners[r.Kind]; ok && slices.Contains(r.Withheld, o.field) {
			m = append(m, o.props...)
		}
		a, err := netip.ParseAddr(r.IP)
		// `reserved` is the network's own address and the broadcast.
		if err != nil || r.Kind == "reserved" {
			continue
		}
		inv.owners[a] = inv.owner(r)
	}
	if err := m.err(); err != nil {
		return inv, fmt.Errorf("%s: %w", n, err)
	}
	return inv, nil
}

// owner says who has the address of a row. A kind that is withheld or not
// known here is `hidden`: recorded by somebody, so never a finding.
func (inv inventory) owner(r apiAddress) owner {
	o := owner{kind: r.Kind, name: r.Hostname}
	switch r.Kind {
	case "vip":
		// As for a device: a name the token doesn't read is replaced by the id.
		if o.name == "" {
			o.name = r.VIPID
		}
		return o
	case "reservation":
		o.name = r.Label // empty when the token doesn't read it
		return o
	case "gateway":
		return o
	case "host":
		o.deviceID = r.HostID
	case "appliance":
		o.deviceID = r.ApplianceID
	}
	// Also a device recorded after the devices were read.
	d := inv.devices[o.deviceID]
	if d == nil {
		return owner{kind: "hidden", name: r.Hostname}
	}
	if o.name == "" {
		o.name = d.name
	}
	return o
}

// newDevice: a name the token doesn't read is replaced by the id.
func newDevice(id, name string) *device {
	if name == "" {
		name = id
	}
	return &device{id: id, name: name, macs: map[mac]bool{}, addrs: map[netip.Addr]recorded{}}
}

// addMAC records a MAC of the device and returns it; nil when there is none or
// it can't be read, which is no reason to stop.
func (d *device) addMAC(s string) *mac {
	m, err := parseMAC(s)
	if err != nil {
		return nil
	}
	d.macs[m] = true
	return &m
}

func (d *device) addAddr(s string, r recorded) {
	if a, err := netip.ParseAddr(s); err == nil {
		d.addrs[a] = r
	}
}

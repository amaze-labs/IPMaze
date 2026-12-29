package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

const otherSite = "00000000-0000-4000-8000-000000000002"

var scanned = netip.MustParsePrefix("10.20.0.0/24")

type obj = map[string]any

// answers is what the fake IPMaze says, by path; a path it lacks is a 404.
type answers map[string]any

func network(id, subnet, kind string, site any) obj {
	return obj{"id": id, "subnet": subnet, "kind": kind, "site_id": site,
		"gateway": "10.20.0.1", "dhcp_start": "10.20.0.100", "dhcp_end": "10.20.0.199"}
}

func iface(netID, ip, mac, addressing string) obj {
	i := obj{"mac": mac, "ip": ip, "addressing": addressing, "network": obj{"id": netID}}
	if ip == "" {
		i["ip"] = nil
	}
	if mac == "" {
		i["mac"] = nil
	}
	return i
}

// small is one network at the site, a host and an appliance on it.
func small() answers {
	return answers{
		"/api/networks": []obj{network("net-a", "10.20.0.0/24", "site", testSite)},
		"/api/hosts/overview": []obj{{
			"id": "h1", "hostname": "nas-01",
			"interfaces": []obj{iface("net-a", "10.20.0.10", "00:00:5E:00:53:10", "static")},
		}},
		"/api/appliances/overview": []obj{{
			"id": "a1", "name": "sw-core",
			"management_ip": "10.20.0.2", "management_mac": "00:00:5E:00:53:02",
			"management_network": obj{"id": "net-a"},
			"addresses":          []obj{},
			"ports":              []obj{},
		}},
		"/api/networks/net-a/addresses": []obj{},
	}
}

func serve(t *testing.T, a answers) *client {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, ok := a[r.URL.Path]
		if !ok {
			http.NotFound(w, r)
			return
		}
		json.NewEncoder(w).Encode(body)
	}))
	t.Cleanup(srv.Close)
	return newClient(config{ipmazeURL: srv.URL, siteID: testSite, token: "ipmz_s3cret", httpTimeout: 5 * time.Second})
}

// read is one cycle's reading of 10.20.0.0/24.
func read(t *testing.T, a answers) (inventory, error) {
	t.Helper()
	c := serve(t, a)
	s, err := c.load(context.Background())
	if err != nil {
		return inventory{}, err
	}
	return c.inventory(context.Background(), s, scanned)
}

func mustRead(t *testing.T, a answers) inventory {
	t.Helper()
	inv, err := read(t, a)
	if err != nil {
		t.Fatal(err)
	}
	return inv
}

func mustMAC(s string) mac {
	m, err := parseMAC(s)
	if err != nil {
		panic(err)
	}
	return m
}

func TestMAC(t *testing.T) {
	for _, s := range []string{"00:00:5E:00:53:01", "00-00-5e-00-53-01", "00005e005301"} {
		m, err := parseMAC(s)
		if err != nil || m.String() != "00:00:5E:00:53:01" || m.local() {
			t.Errorf("%q: %v, %v", s, m, err)
		}
	}
	if !mustMAC("02:00:5E:00:53:01").local() {
		t.Error("02:… is locally administered")
	}
	for _, s := range []string{"", "00:00:5E:00:53", "00:00:5E:00:53:01:02", "zz:00:5E:00:53:01"} {
		if _, err := parseMAC(s); err == nil {
			t.Errorf("%q parsed", s)
		}
	}
}

func TestNetworkOfTheSite(t *testing.T) {
	a := small()
	a["/api/networks"] = []obj{
		network("net-b", "10.20.0.0/24", "site", otherSite),
		network("net-m", "10.20.0.0/24", "mesh", nil),
		network("net-c", "10.20.1.0/24", "site", testSite),
		network("net-a", "10.20.0.0/24", "site", testSite),
	}
	inv := mustRead(t, a)
	if inv.network != scanned {
		t.Errorf("network %v", inv.network)
	}
	if inv.dhcpStart.String() != "10.20.0.100" || inv.dhcpEnd.String() != "10.20.0.199" {
		t.Errorf("pool %v - %v", inv.dhcpStart, inv.dhcpEnd)
	}
	if _, ok := inv.devices["h1"].addrs[netip.MustParseAddr("10.20.0.10")]; !ok {
		t.Error("the network read is not the site's")
	}
}

func TestNoPool(t *testing.T) {
	a := small()
	n := network("net-a", "10.20.0.0/24", "site", testSite)
	n["dhcp_start"], n["dhcp_end"] = nil, nil
	a["/api/networks"] = []obj{n}
	if inv := mustRead(t, a); inv.dhcpStart.IsValid() || inv.dhcpEnd.IsValid() {
		t.Errorf("pool %v - %v, want none", inv.dhcpStart, inv.dhcpEnd)
	}
}

func TestGateway(t *testing.T) {
	if got := mustRead(t, small()).gateway; got != netip.MustParseAddr("10.20.0.1") {
		t.Errorf("gateway %v", got)
	}
	a := small()
	n := network("net-a", "10.20.0.0/24", "site", testSite)
	n["gateway"] = nil
	a["/api/networks"] = []obj{n}
	if got := mustRead(t, a).gateway; got.IsValid() {
		t.Errorf("gateway %v, want none", got)
	}
}

func TestNetworkNotFoundOrTwice(t *testing.T) {
	for name, networks := range map[string][]obj{
		"none": {network("net-b", "10.20.0.0/24", "site", otherSite)},
		"mesh": {network("net-m", "10.20.0.0/24", "mesh", testSite)},
		"two":  {network("net-a", "10.20.0.0/24", "site", testSite), network("net-b", "10.20.0.0/24", "site", testSite)},
	} {
		a := small()
		a["/api/networks"] = networks
		if _, err := read(t, a); err == nil || !strings.Contains(err.Error(), "10.20.0.0/24") {
			t.Errorf("%s: got %v, want an error naming the subnet", name, err)
		} else if name == "none" && (!strings.Contains(err.Error(), "IPMAZE_SITE_ID") || !strings.Contains(err.Error(), "X-Tenant-ID")) {
			t.Errorf("%s: %v doesn't say what to check", name, err)
		}
	}
}

func TestHostDevices(t *testing.T) {
	a := small()
	a["/api/hosts/overview"] = []obj{
		{"id": "h1", "hostname": "nas-01", "interfaces": []obj{
			iface("net-a", "10.20.0.10", "00:00:5E:00:53:10", "static"),
			iface("net-b", "10.30.0.10", "00:00:5E:00:53:11", "static"),
			// Its bond, on the same network.
			iface("net-a", "10.20.0.11", "00:00:5E:00:53:12", "reserved"),
			iface("net-a", "10.20.0.12", "not a mac", "static"),
			iface("net-a", "not an address", "00:00:5E:00:53:13", "static"),
			{"mac": "00:00:5E:00:53:14", "ip": nil, "addressing": "none", "network": nil},
		}},
		{"id": "h2", "hostname": nil, "_withheld": []string{"hostname", "description"}, "interfaces": []obj{
			iface("net-a", "", "00:00:5E:00:53:20", "dhcp"),
		}},
		{"id": "h3", "hostname": "pc-03", "interfaces": []obj{
			iface("net-b", "", "00:00:5E:00:53:30", "dhcp"),
		}},
	}
	inv := mustRead(t, a)
	nas := inv.devices["h1"]
	if nas.name != "nas-01" || nas.dhcp {
		t.Errorf("nas-01: %+v", nas)
	}
	wantMACs := map[mac]bool{}
	for _, s := range []string{"10", "11", "12", "13", "14"} {
		wantMACs[mustMAC("00:00:5E:00:53:"+s)] = true
	}
	if !reflect.DeepEqual(nas.macs, wantMACs) {
		t.Errorf("macs %v", nas.macs)
	}
	m10, m12 := mustMAC("00:00:5E:00:53:10"), mustMAC("00:00:5E:00:53:12")
	wantAddrs := map[netip.Addr]recorded{
		netip.MustParseAddr("10.20.0.10"): {mac: &m10},
		netip.MustParseAddr("10.20.0.11"): {mac: &m12},
		netip.MustParseAddr("10.20.0.12"): {},
	}
	if !reflect.DeepEqual(nas.addrs, wantAddrs) {
		t.Errorf("addrs %v", nas.addrs)
	}
	if h2 := inv.devices["h2"]; h2.name != "h2" || !h2.dhcp || len(h2.addrs) != 0 {
		t.Errorf("a DHCP host with a hidden name: %+v", h2)
	}
	if inv.devices["h3"].dhcp {
		t.Error("DHCP on another network counted")
	}
}

func TestApplianceDevices(t *testing.T) {
	a := small()
	a["/api/appliances/overview"] = []obj{{
		"id": "a1", "name": "gw-01",
		"management_ip": "10.20.0.1", "management_mac": "00:00:5E:00:53:01",
		"management_network": obj{"id": "net-a"},
		"ports": []obj{
			{"id": "p1", "mac": "00:00:5E:00:53:02"},
			{"id": "p2", "mac": nil},
		},
		"addresses": []obj{
			{"network": obj{"id": "net-a"}, "ip": "10.20.0.3", "port_id": "p1"},
			{"network": obj{"id": "net-a"}, "ip": "10.20.0.4", "port_id": "p2"},
			{"network": obj{"id": "net-a"}, "ip": "10.20.0.5", "port_id": nil},
			{"network": obj{"id": "net-b"}, "ip": "10.30.0.1", "port_id": nil},
		},
	}}
	d := mustRead(t, a).devices["a1"]
	m1, m2 := mustMAC("00:00:5E:00:53:01"), mustMAC("00:00:5E:00:53:02")
	if d.name != "gw-01" || d.dhcp || !reflect.DeepEqual(d.macs, map[mac]bool{m1: true, m2: true}) {
		t.Errorf("got %+v", d)
	}
	want := map[netip.Addr]recorded{
		netip.MustParseAddr("10.20.0.1"): {mac: &m1},
		netip.MustParseAddr("10.20.0.3"): {mac: &m2},
		netip.MustParseAddr("10.20.0.4"): {},
		netip.MustParseAddr("10.20.0.5"): {macUnknowable: true},
	}
	if !reflect.DeepEqual(d.addrs, want) {
		t.Errorf("addrs %v", d.addrs)
	}
}

func TestOwners(t *testing.T) {
	a := small()
	a["/api/networks/net-a/addresses"] = []obj{
		{"ip": "10.20.0.0", "kind": "reserved", "label": "Network address"},
		{"ip": "10.20.0.1", "kind": "gateway", "label": "Gateway"},
		{"ip": "10.20.0.2", "kind": "appliance", "hostname": "sw-core", "appliance_id": "a1"},
		{"ip": "10.20.0.10", "kind": "host", "hostname": "nas-01", "host_id": "h1"},
		{"ip": "10.20.0.20", "kind": "vip", "hostname": "vip-web", "vip_id": "v1"},
		// The token doesn't read the VIP's name.
		{"ip": "10.20.0.21", "kind": "vip", "hostname": nil, "vip_id": "v2", "_withheld": []string{"hostname"}},
		{"ip": "10.20.0.30", "kind": "reservation", "label": "printer"},
		// The token doesn't read the notes; a public address with no description.
		{"ip": "10.20.0.31", "kind": "reservation", "label": nil, "_withheld": []string{"label"}},
		{"ip": "10.20.0.32", "kind": "reservation", "label": nil},
		{"ip": "10.20.0.40", "kind": "member", "hostname": "laptop"},
		{"ip": "10.20.0.41", "kind": "something new"},
		{"ip": "10.20.0.42", "kind": nil, "_withheld": []string{"kind", "hostname"}},
		// Recorded between the two reads: the hosts don't have it.
		{"ip": "10.20.0.50", "kind": "host", "hostname": "new-01", "host_id": "h9"},
	}
	want := map[netip.Addr]owner{}
	for ip, o := range map[string]owner{
		"10.20.0.1":  {kind: "gateway"},
		"10.20.0.2":  {kind: "appliance", name: "sw-core", deviceID: "a1"},
		"10.20.0.10": {kind: "host", name: "nas-01", deviceID: "h1"},
		"10.20.0.20": {kind: "vip", name: "vip-web"},
		"10.20.0.21": {kind: "vip", name: "v2"},
		"10.20.0.30": {kind: "reservation", name: "printer"},
		"10.20.0.31": {kind: "reservation"},
		"10.20.0.32": {kind: "reservation"},
		"10.20.0.40": {kind: "hidden", name: "laptop"},
		"10.20.0.41": {kind: "hidden"},
		"10.20.0.42": {kind: "hidden"},
		"10.20.0.50": {kind: "hidden", name: "new-01"},
	} {
		want[netip.MustParseAddr(ip)] = o
	}
	if got := mustRead(t, a).owners; !reflect.DeepEqual(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
}

// withhold hides a field of the object, as a limited token gets it.
func withhold(o obj, field string) {
	o[field] = nil
	o["_withheld"] = []string{field, "user_id"}
}

func TestWithheldFields(t *testing.T) {
	first := func(a answers, path string) obj { return a[path].([]obj)[0] }
	net := func(a answers) obj { return first(a, "/api/networks") }
	host := func(a answers) obj { return first(a, "/api/hosts/overview") }
	hostIface := func(a answers) obj { return host(a)["interfaces"].([]obj)[0] }
	app := func(a answers) obj { return first(a, "/api/appliances/overview") }
	port := func(a answers) obj {
		p := obj{"id": "p1", "mac": nil}
		app(a)["ports"] = []obj{p}
		return p
	}
	address := func(a answers) obj {
		x := obj{"network": obj{"id": "net-a"}, "ip": "10.20.0.3", "port_id": nil}
		app(a)["addresses"] = []obj{x}
		return x
	}
	for _, tc := range []struct {
		object func(answers) obj
		field  string
		want   string
	}{
		{net, "subnet", "networks.subnet"},
		{net, "site_id", "networks.site_id"},
		{net, "gateway", "networks.gateway"},
		{net, "dhcp_start", "networks.dhcp_start"},
		{net, "dhcp_end", "networks.dhcp_end"},
		{host, "interfaces", "interfaces.host_id"},
		{hostIface, "mac", "interfaces.mac"},
		{hostIface, "ip", "interfaces.ip"},
		{hostIface, "addressing", "interfaces.addressing"},
		{hostIface, "network", "interfaces.network_id"},
		{app, "management_mac", "appliances.management_mac"},
		{app, "management_ip", "appliances.management_ip"},
		{app, "management_network", "appliances.network_ids"},
		{app, "addresses", "appliances.addresses"},
		{app, "ports", "ports.mac"},
		{port, "mac", "ports.mac"},
		{address, "network", "appliances.network_ids"},
		{address, "ip", "appliances.addresses"},
		{address, "port_id", "ports.mac"},
	} {
		a := small()
		withhold(tc.object(a), tc.field)
		if _, err := read(t, a); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s withheld: got %v, want an error naming %s", tc.field, err, tc.want)
		}
	}
}

func TestWithheldListedOnceAndSorted(t *testing.T) {
	a := small()
	a["/api/hosts/overview"] = []obj{
		{"id": "h1", "interfaces": []obj{
			{"_withheld": []string{"mac", "network"}},
			{"_withheld": []string{"mac"}},
		}},
	}
	app := a["/api/appliances/overview"].([]obj)[0]
	withhold(app, "management_mac")
	_, err := read(t, a)
	want := "the token may not read appliances.management_mac, interfaces.mac, interfaces.network_id"
	if err == nil || err.Error() != want {
		t.Errorf("got %v, want %s", err, want)
	}
}

// On a public segment IPMaze hides these from a token that does read them: the
// message has to say what is really missing.
func TestWithheldPublic(t *testing.T) {
	for _, field := range []string{"subnet", "gateway", "dhcp_start", "dhcp_end"} {
		a := small()
		withhold(a["/api/networks"].([]obj)[0], field)
		if _, err := read(t, a); err == nil || !strings.Contains(err.Error(), "lines.public_addresses") {
			t.Errorf("%s withheld: got %v, want an error naming lines.public_addresses", field, err)
		}
	}
}

// Only the network that is scanned needs its pool and gateway, and a hidden
// subnet that can't be it doesn't matter.
func TestWithheldOnAnotherNetwork(t *testing.T) {
	a := small()
	public := network("net-w", "", "site", testSite)
	public["_withheld"] = []string{"subnet", "gateway", "dhcp_start"}
	far := network("net-b", "10.20.0.0/24", "site", otherSite)
	withhold(far, "gateway")
	a["/api/networks"] = append(a["/api/networks"].([]obj), public, far)
	mustRead(t, a)
}

// A limited token without lines.public_addresses reads no public IP: one that
// isn't on the scanned network doesn't matter, its MAC still does.
func TestHiddenAddressElsewhere(t *testing.T) {
	a := small()
	far := iface("net-w", "", "00:00:5E:00:53:40", "")
	far["_withheld"] = []string{"ip", "addressing"}
	// On no network at all, a line of its own.
	loose := obj{"mac": "00:00:5E:00:53:41", "ip": nil, "addressing": "static", "network": nil,
		"_withheld": []string{"ip"}}
	a["/api/hosts/overview"] = []obj{{"id": "h1", "hostname": "nas-01", "interfaces": []obj{far, loose}}}
	a["/api/appliances/overview"] = []obj{{
		"id": "a1", "name": "gw-01", "management_ip": nil, "management_mac": "00:00:5E:00:53:01",
		"management_network": obj{"id": "net-w"}, "_withheld": []string{"management_ip"},
		"ports":     []obj{},
		"addresses": []obj{{"network": obj{"id": "net-w"}, "ip": nil, "port_id": nil, "_withheld": []string{"ip"}}},
	}}
	inv := mustRead(t, a)
	for _, s := range []string{"00:00:5E:00:53:40", "00:00:5E:00:53:41"} {
		if !inv.devices["h1"].macs[mustMAC(s)] {
			t.Errorf("%s is not in the host's macs", s)
		}
	}
}

// A router managed on another network, with a further address on this one. A
// token that reads appliances.addresses but not appliances.management_ip gets
// its row without appliance_id: taken for hidden, any MAC there would match.
func TestOwnerWithheld(t *testing.T) {
	router := func(row obj) answers {
		a := small()
		a["/api/appliances/overview"] = []obj{{
			"id": "a1", "name": "gw-01", "management_ip": nil, "management_mac": "00:00:5E:00:53:01",
			"management_network": obj{"id": "net-w"}, "_withheld": []string{"management_ip"},
			"ports":     []obj{},
			"addresses": []obj{{"network": obj{"id": "net-a"}, "ip": "10.20.0.3", "port_id": nil}},
		}}
		a["/api/networks/net-a/addresses"] = []obj{row}
		return a
	}
	for _, tc := range []struct {
		kind, field string
		want        []string
	}{
		{"appliance", "appliance_id", []string{"appliances.management_ip", "appliances.addresses"}},
		{"host", "host_id", []string{"interfaces.ip", "interfaces.host_id"}},
	} {
		row := obj{"ip": "10.20.0.3", "kind": tc.kind}
		withhold(row, tc.field)
		_, err := read(t, router(row))
		for _, want := range tc.want {
			if err == nil || !strings.Contains(err.Error(), want) {
				t.Errorf("%s row: got %v, want an error naming %s", tc.kind, err, want)
			}
		}
	}

	// The management address is only public: the row still says whose it is.
	inv := mustRead(t, router(obj{"ip": "10.20.0.3", "kind": "appliance", "appliance_id": "a1"}))
	if got := inv.owners[netip.MustParseAddr("10.20.0.3")].deviceID; got != "a1" {
		t.Errorf("owner of the further address: %q, want a1", got)
	}
}

func TestFailedAnswers(t *testing.T) {
	var followed sync.Map
	elsewhere := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		followed.Store("yes", true)
		w.Write([]byte("[]"))
	}))
	defer elsewhere.Close()
	for name, h := range map[string]http.HandlerFunc{
		"401": func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusUnauthorized)
			// A proxy that says back what it was sent.
			json.NewEncoder(w).Encode(obj{"detail": "bad " + r.Header.Get("Authorization") + r.Header.Get("X-Name")})
		},
		"html": func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte("<html>sign in</html>")) },
		"redirect": func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, elsewhere.URL+r.URL.Path, http.StatusFound)
		},
	} {
		srv := httptest.NewServer(h)
		c := newClient(config{ipmazeURL: srv.URL, siteID: testSite, token: "ipmz_s3cret",
			extraHeaders: map[string]string{"X-Name": "h3ader"}, httpTimeout: 5 * time.Second})
		_, err := c.load(context.Background())
		srv.Close()
		if err == nil {
			t.Errorf("%s: no error", name)
		} else if strings.Contains(err.Error(), "s3cret") || strings.Contains(err.Error(), "h3ader") {
			t.Errorf("%s: a secret in %v", name, err)
		}
	}
	if _, ok := followed.Load("yes"); ok {
		t.Error("the redirect was followed")
	}
}

func TestRequests(t *testing.T) {
	a := small()
	var seen []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer ipmz_test" || r.Header.Get("X-Name") != "value" {
			t.Errorf("%s: headers %v", r.URL.Path, r.Header)
		}
		seen = append(seen, r.Method+" "+r.URL.RequestURI())
		json.NewEncoder(w).Encode(a[r.URL.Path])
	}))
	defer srv.Close()
	c := newClient(config{ipmazeURL: srv.URL, siteID: testSite, token: "ipmz_test",
		extraHeaders: map[string]string{"X-Name": "value"}, httpTimeout: 5 * time.Second})
	s, err := c.load(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := c.inventory(context.Background(), s, scanned); err != nil {
		t.Fatal(err)
	}
	want := []string{"GET /api/networks", "GET /api/hosts/overview", "GET /api/appliances/overview",
		"GET /api/networks/net-a/addresses"}
	if !reflect.DeepEqual(seen, want) {
		t.Errorf("got %v, want %v", seen, want)
	}
}

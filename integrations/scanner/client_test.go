package main

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"
)

const reportPath = "/api/sites/" + testSite + "/agent/scan"

type call struct {
	method, path, body string
	header             http.Header
}

// fakeIPMaze keeps what it was sent. It takes every report, unless reply says
// otherwise.
type fakeIPMaze struct {
	reply func(body string) (status int, answer string)

	mu    sync.Mutex
	calls []call
}

func (f *fakeIPMaze) got() []call {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.calls)
}

// bodies are those of the reports, in their order.
func (f *fakeIPMaze) bodies() (out []string) {
	for _, c := range f.got() {
		out = append(out, c.body)
	}
	return out
}

func (f *fakeIPMaze) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	f.mu.Lock()
	f.calls = append(f.calls, call{r.Method, r.URL.Path, string(body), r.Header.Clone()})
	f.mu.Unlock()
	status, answer := http.StatusNoContent, ""
	if f.reply != nil {
		status, answer = f.reply(string(body))
	}
	w.WriteHeader(status)
	io.WriteString(w, answer)
}

func serveIPMaze(t *testing.T) (*fakeIPMaze, *client) {
	t.Helper()
	f := &fakeIPMaze{}
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	return f, newClient(config{ipmazeURL: srv.URL, siteID: testSite, token: "ipmz_s3cret",
		extraHeaders: map[string]string{"X-Name": "h3ader-s3cret"}, httpTimeout: 5 * time.Second})
}

func TestOneRequestPerNetwork(t *testing.T) {
	r := newRig(t)
	if err := r.agent.cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
	got := r.ipmaze.got()
	if len(got) != 2 {
		t.Fatalf("%d requests: %v", len(got), got)
	}
	for i, c := range got {
		if c.method != http.MethodPost || c.path != reportPath {
			t.Errorf("%s %s", c.method, c.path)
		}
		h := c.header
		if h.Get("Authorization") != "Bearer ipmz_s3cret" || h.Get("X-Name") != "h3ader-s3cret" || h.Get("Content-Type") != "application/json" {
			t.Errorf("headers %v", h)
		}
		if want := `"subnet":"` + r.agent.c.networks[i].String() + `"`; !strings.Contains(c.body, want) {
			t.Errorf("no %s in %s", want, c.body)
		}
	}
}

// A redirect would take the token to wherever it points.
func TestRedirectNotFollowed(t *testing.T) {
	target := &fakeIPMaze{}
	elsewhere := httptest.NewServer(target)
	defer elsewhere.Close()
	srv := httptest.NewServer(http.RedirectHandler(elsewhere.URL, http.StatusTemporaryRedirect))
	defer srv.Close()
	c := newClient(config{ipmazeURL: srv.URL, siteID: testSite, token: "ipmz_s3cret", httpTimeout: 5 * time.Second})
	err := c.report(context.Background(), first, scanReport{})
	if err == nil || !strings.Contains(err.Error(), "307") {
		t.Errorf("got %v", err)
	}
	if len(target.got()) != 0 {
		t.Error("the redirect was followed")
	}
}

func TestAFailedReport(t *testing.T) {
	r := newRig(t)
	r.ipmaze.reply = func(body string) (int, string) {
		if strings.Contains(body, first.String()) {
			return 500, `{"detail":"Internal Server Error","code":"internal_error"}`
		}
		return 204, ""
	}
	// The error is what makes SCAN_RUN_ONCE exit with 1.
	err := r.agent.cycle(context.Background())
	if err == nil || !strings.Contains(err.Error(), first.String()) || strings.Contains(err.Error(), second.String()) {
		t.Errorf("got %v", err)
	}
	got := r.lines()
	if len(got) != 2 || line(got, "level=ERROR", `msg="scan failed"`, "network=10.20.0.0/28", "500") == "" ||
		line(got, `msg="scan done"`, "network=10.20.1.0/28") == "" {
		t.Errorf("got\n%s", strings.Join(got, "\n"))
	}
	// Dropped: the next cycle sends its own scan, and no more than that.
	if _ = r.agent.cycle(context.Background()); len(r.ipmaze.got()) != 4 {
		t.Errorf("%d requests, want 4", len(r.ipmaze.got()))
	}

	// Nobody there at all.
	r = newRig(t)
	r.agent.api.cfg.ipmazeURL = "http://127.0.0.1:1"
	if err := r.agent.cycle(context.Background()); err == nil {
		t.Error("no error")
	}
	if got := r.lines(); len(got) != 2 || line(got, "level=ERROR", "network=10.20.1.0/28") == "" {
		t.Errorf("got %q", got)
	}
}

func TestWhatTheLogSays(t *testing.T) {
	const token = "the token can't report a scan: make one for the Scanner purpose"
	const (
		notFound = "check IPMAZE_SITE_ID"
		header   = "X-Tenant-ID" // a report needs none: only a wrong one is a cause
	)
	answer := func(code, detail string) string {
		return `{"detail":"` + detail + `","code":"` + code + `","params":{}}`
	}
	for name, c := range map[string]struct {
		status int
		body   string
		want   []string
	}{
		"a read token": {403, answer("read_only_token", "This API token is read-only"),
			[]string{token, "403", "This API token is read-only"}},
		"a viewer's token": {403, answer("read_only_role", "Your role in this tenant is read-only"), []string{token}},
		"another purpose":  {403, answer("limited_token_route", "This token is limited"), []string{token}},
		"one that writes something else": {403, answer("limited_token_write", "doesn't write: scans.report"),
			[]string{token, "scans.report"}},
		"one that reads too little": {403, answer("limited_token_needs", "doesn't read: hosts"), []string{token}},
		"another workspace": {403, answer("not_a_member", "You are not a member of this tenant"),
			[]string{"You are not a member of this tenant", header + " in IPMAZE_EXTRA_HEADERS", "leave it out"}},
		"a suspended account": {403, answer("account_suspended", "This account is waiting to be deleted"),
			[]string{"403: This account is waiting to be deleted"}},
		"a gateway": {403, `{"detail":"Access denied"}`, []string{"403: Access denied"}},
		"no route":  {404, answer("path_not_found", "Not Found"), []string{"this IPMaze doesn't take scans: update it"}},
		// What IPMaze's image answers there: the web app's route has the path.
		"no route, with the web app": {405, answer("method_not_allowed", "Method Not Allowed"),
			[]string{"this IPMaze doesn't take scans: update it"}},
		"no such network": {404, answer("scan_network_not_found", "This site has no network 10.20.0.0/28"),
			[]string{"10.20.0.0/28", "no network with this subnet at the site", notFound}},
		"no such site": {404, answer("site_not_found", "Site not found"), []string{"Site not found", notFound}},
		"twice": {409, answer("scan_network_ambiguous", "This site has the network 10.20.0.0/28 more than once"),
			[]string{"more than once"}},
		"too big": {413, "<html>too large</html>", []string{"bigger than IPMaze accepts (MAX_BODY_BYTES)"}},
		"a refused value": {422, `{"detail":[{"msg":"Input should be 'arp' or 'ping'","loc":["body","method"]}]}`,
			[]string{"422", "Input should be"}},
		"secrets said back": {500, answer("x", "bad Bearer ipmz_s3cret h3ader-s3cret"), []string{"500", "***"}},
		"a login page":      {200, "<html>sign in</html>", []string{"200"}},
	} {
		r := newRig(t)
		r.agent.c.networks = []netip.Prefix{first}
		r.ipmaze.reply = func(string) (int, string) { return c.status, c.body }
		log, lines := bufferedFrom(-4) // DEBUG
		r.agent.rep.log = log
		err := r.agent.cycle(context.Background())
		got := lines()
		if err == nil || len(got) != 1 || line(got, "level=ERROR", "network=10.20.0.0/28") == "" {
			t.Errorf("%s: %v, %q", name, err, got)
			continue
		}
		for _, want := range c.want {
			if !strings.Contains(err.Error(), want) {
				t.Errorf("%s: %v, want %q in it", name, err, want)
			}
		}
		if !slices.Contains([]string{"a read token", "a viewer's token", "another purpose", "one that writes something else",
			"one that reads too little"}, name) && strings.Contains(err.Error(), token) {
			t.Errorf("%s: %v", name, err)
		}
		if name != "another workspace" && strings.Contains(err.Error(), header) {
			t.Errorf("%s: %v", name, err)
		}
		if all := err.Error() + strings.Join(got, "\n"); strings.Contains(all, "s3cret") || strings.Contains(all, "<html>") {
			t.Errorf("%s: %s", name, all)
		}
	}
}

// Of two secrets one may hold the other: nothing of either is left.
func TestSecretsInsideOneAnother(t *testing.T) {
	c := newClient(config{token: "s3cret", extraHeaders: map[string]string{
		"X-A": "s3cret-and-more", "X-B": "and-more-still", "X-C": "Bearer s3cret-and-more", "X-D": "",
	}})
	for range 50 { // the headers come in any order
		_, got := c.detail([]byte(`{"detail":"Bearer s3cret-and-more s3cret-and-more s3cret"}`))
		if want := "*** *** ***"; got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
	}
}

func TestDetailCutBetweenCharacters(t *testing.T) {
	c := newClient(config{})
	_, got := c.detail([]byte(`{"detail":"a` + strings.Repeat("é", 200) + `"}`))
	if !utf8.ValidString(got) || len(got) > 300 || len(got) < 298 {
		t.Errorf("%d bytes, valid %v", len(got), utf8.ValidString(got))
	}
}

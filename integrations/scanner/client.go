// The one request the scanner makes: the report of a network's scan.

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/netip"
	"slices"
	"strings"
)

// maxAnswer is what is read of an answer: of an accepted report there is none,
// of a refused one a sentence.
const maxAnswer = 64 << 10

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

// report sends what answered on n. A report that fails is dropped: the next
// scan takes its place anyway.
func (c *client) report(ctx context.Context, n netip.Prefix, r scanReport) error {
	body, err := json.Marshal(r)
	if err != nil {
		return err
	}
	path := "/api/sites/" + c.cfg.siteID + "/agent/scan"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.cfg.ipmazeURL+path, bytes.NewReader(body))
	if err != nil {
		return err
	}
	for k, v := range c.cfg.extraHeaders {
		req.Header.Set(k, v)
	}
	req.Header.Set("Authorization", "Bearer "+c.cfg.token)
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	// Anything else, a 200 too, is not IPMaze taking the report.
	if resp.StatusCode == http.StatusNoContent {
		return nil
	}
	// A body cut short still leaves the status to say.
	data, _ := io.ReadAll(io.LimitReader(resp.Body, maxAnswer))
	code, detail := c.detail(data)
	answered := fmt.Sprintf("POST %s: IPMaze answered %d", path, resp.StatusCode)
	if detail != "" {
		answered += ": " + detail
	}
	if why := meaning(n, resp.StatusCode, code); why != "" {
		return fmt.Errorf("%s (%s)", why, answered)
	}
	return fmt.Errorf("%s", answered)
}

// meaning says what to do about an answer whose own words don't.
func meaning(n netip.Prefix, status int, code string) string {
	switch {
	// The other refusals of a 403 are not about what the token may do.
	case code == "limited_token_route", code == "limited_token_write", code == "limited_token_needs",
		code == "read_only_token", code == "read_only_role":
		return "the token can't report a scan: make one for the Scanner purpose"
	case code == "not_a_member":
		// Said only of the header: IPMaze finds the site's workspace without it,
		// and a site out of the token's reach is site_not_found.
		return "the token has no access to the workspace of X-Tenant-ID in IPMAZE_EXTRA_HEADERS: " +
			"leave it out, a report doesn't need it"
	// Without the route: 405 from the image, where the web app's route has
	// every path, 404 without it.
	case code == "path_not_found", code == "method_not_allowed":
		return "this IPMaze doesn't take scans: update it"
	case code == "scan_network_not_found":
		return fmt.Sprintf("%s: no network with this subnet at the site: check IPMAZE_SITE_ID", n)
	case code == "site_not_found":
		return "no such site, or the token has no access to it: check IPMAZE_SITE_ID and whose the token is"
	case code == "scan_network_ambiguous":
		return fmt.Sprintf("%s: recorded more than once at the site, so a scan can't tell which one it is of", n)
	case status == http.StatusRequestEntityTooLarge:
		return "the scan is bigger than IPMaze accepts (MAX_BODY_BYTES)"
	}
	return ""
}

// detail is the code and what IPMaze says about an error. Nothing else of the
// body is logged, and no secret even from there: a proxy may say back what it
// was sent.
func (c *client) detail(body []byte) (code, text string) {
	var e struct {
		Code   string          `json:"code"`
		Detail json.RawMessage `json:"detail"`
	}
	if json.Unmarshal(body, &e) != nil {
		return "", ""
	}
	// A sentence, or the list of what a 422 refuses.
	if json.Unmarshal(e.Detail, &text) != nil {
		var list []struct {
			Msg string `json:"msg"`
		}
		if json.Unmarshal(e.Detail, &list) == nil && len(list) > 0 {
			text = list[0].Msg
		}
	}
	secrets := []string{c.cfg.token}
	for _, v := range c.cfg.extraHeaders {
		secrets = append(secrets, v)
	}
	// The longest first: one may be inside another.
	slices.SortFunc(secrets, func(a, b string) int { return len(b) - len(a) })
	for _, secret := range secrets {
		if secret != "" {
			text = strings.ReplaceAll(text, secret, "***")
		}
	}
	if len(text) > 300 {
		text = strings.ToValidUTF8(text[:300], "") // no half of a character
	}
	return e.Code, text
}

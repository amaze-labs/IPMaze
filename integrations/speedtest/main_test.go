package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLicenseAccepted(t *testing.T) {
	for v, want := range map[string]bool{
		"true": true, "TRUE": true, " yes ": true, "1": true,
		"": false, "false": false, "no": false, "0": false, "ture": false,
	} {
		if got := licenseAccepted(v); got != want {
			t.Errorf("licenseAccepted(%q) = %v, want %v", v, got, want)
		}
	}
}

func TestCheckSHA256(t *testing.T) {
	data := []byte("archive")
	sum := sha256.Sum256(data)
	if err := checkSHA256(data, hex.EncodeToString(sum[:])); err != nil {
		t.Fatalf("matching checksum refused: %v", err)
	}
	if err := checkSHA256([]byte("tampered"), hex.EncodeToString(sum[:])); err == nil {
		t.Fatal("mismatching checksum accepted")
	}
}

type entry struct {
	name string
	kind byte
	body string
}

func tgz(t *testing.T, entries ...entry) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	for _, e := range entries {
		h := &tar.Header{Name: e.name, Typeflag: e.kind, Mode: 0o644, Size: int64(len(e.body))}
		if e.kind == tar.TypeSymlink {
			h.Linkname, h.Size = e.body, 0
		}
		if err := tw.WriteHeader(h); err != nil {
			t.Fatal(err)
		}
		if e.kind == tar.TypeReg {
			if _, err := tw.Write([]byte(e.body)); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestExtractSpeedtestTakesOnlyTheBinary(t *testing.T) {
	dir := t.TempDir()
	dest := filepath.Join(dir, "speedtest-x")
	archive := tgz(t,
		entry{"speedtest.md", tar.TypeReg, "docs"},
		entry{"../speedtest", tar.TypeReg, "escape"},
		entry{"speedtest", tar.TypeReg, "binary"},
	)
	if err := extractSpeedtest(bytes.NewReader(archive), dest); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(dest)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != "binary" {
		t.Fatalf("extracted %q, want the speedtest entry", got)
	}
	if fi, _ := os.Stat(dest); fi.Mode().Perm()&0o111 == 0 {
		t.Fatalf("binary not executable: %v", fi.Mode())
	}
	files, _ := os.ReadDir(dir)
	if len(files) != 1 {
		t.Fatalf("expected only the binary in %s, found %d files", dir, len(files))
	}
}

func TestExtractSpeedtestRefusesALink(t *testing.T) {
	dest := filepath.Join(t.TempDir(), "speedtest-x")
	archive := tgz(t, entry{"speedtest", tar.TypeSymlink, "/bin/sh"})
	if err := extractSpeedtest(bytes.NewReader(archive), dest); err == nil {
		t.Fatal("a symlink named speedtest was accepted")
	}
	if _, err := os.Stat(dest); !os.IsNotExist(err) {
		t.Fatal("something was written at dest")
	}
}

func TestParseLibreSpeed(t *testing.T) {
	// Real `librespeed-cli --json` output (v1.0.14), client fields trimmed.
	out := []byte(`[{"timestamp":"2026-11-14T10:48:08Z","server":{"name":"Frankfurt, Germany (Example)","url":"https://speed.example.net/"},"client":{"ip":"","org":"ExampleNet","country":"IT"},"bytes_sent":110100480,"bytes_received":147521536,"ping":19.9,"jitter":0.54,"upload":102.36,"download":137.19,"share":""}]`)
	m, err := parseLibreSpeed(out)
	if err != nil {
		t.Fatal(err)
	}
	want := measurement{DownloadMbps: 137.19, UploadMbps: 102.36, PingMs: 19.9, Server: "Frankfurt, Germany (Example)", ISP: "ExampleNet"}
	if m != want {
		t.Fatalf("got %+v, want %+v", m, want)
	}
	if _, err := parseLibreSpeed([]byte(`[]`)); err == nil {
		t.Fatal("an empty result list was accepted")
	}
}

func TestParseOokla(t *testing.T) {
	out := []byte(`{"ping":{"latency":5.814},"download":{"bandwidth":117772500},"upload":{"bandwidth":39050000},"server":{"name":"ExampleNet","location":"Frankfurt"},"isp":"ExampleNet"}`)
	m, err := parseOokla(out)
	if err != nil {
		t.Fatal(err)
	}
	want := measurement{DownloadMbps: 942.18, UploadMbps: 312.4, PingMs: 5.814, Server: "ExampleNet — Frankfurt", ISP: "ExampleNet"}
	if m != want {
		t.Fatalf("got %+v, want %+v", m, want)
	}
}

func TestLibreSpeedArgsNeverShare(t *testing.T) {
	cases := map[string][]string{
		"":                                 {"--json", "--no-icmp"},
		"https://speed.example.com/l.json": {"--json", "--no-icmp", "--server-json", "https://speed.example.com/l.json"},
		"/config/servers.json":             {"--json", "--no-icmp", "--local-json", "/config/servers.json"},
	}
	for servers, want := range cases {
		got := librespeedArgs("", servers)
		if strings.Join(got, " ") != strings.Join(want, " ") {
			t.Errorf("librespeedArgs(%q) = %v, want %v", servers, got, want)
		}
		for _, a := range got {
			if a == "--share" || strings.HasPrefix(a, "--telemetry") {
				t.Errorf("librespeedArgs(%q) sends results to librespeed.org: %v", servers, got)
			}
		}
	}
	if got := librespeedArgs("51", ""); got[len(got)-2] != "--server" || got[len(got)-1] != "51" {
		t.Errorf("server id not passed: %v", got)
	}
}

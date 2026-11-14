package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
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

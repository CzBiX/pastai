package main

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"
)

func TestOptionsPrecedence(t *testing.T) {
	t.Setenv("PASTAI_LISTEN", "")
	t.Setenv("PASTAI_PUBLIC_URL", "")
	dir := t.TempDir()
	expect := func(args []string, listen []string, publicURL string, idle time.Duration) {
		t.Helper()
		o, err := parseOptions(dir, args)
		if err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(o.listen, listen) || o.publicURL != publicURL || o.idle != idle {
			t.Fatalf("got %+v", o)
		}
	}
	expect(nil, []string{"127.0.0.1:7717"}, "", 10*time.Minute)

	config := `{"listen": ["127.0.0.1:1", "[::1]:2"], "publicUrl": "https://file", "idleTimeout": "1h"}`
	if err := os.WriteFile(filepath.Join(dir, configFile), []byte(config), 0o600); err != nil {
		t.Fatal(err)
	}
	expect(nil, []string{"127.0.0.1:1", "[::1]:2"}, "https://file", time.Hour)

	t.Setenv("PASTAI_LISTEN", "127.0.0.1:3, 127.0.0.1:4")
	expect(nil, []string{"127.0.0.1:3", "127.0.0.1:4"}, "https://file", time.Hour)
	expect([]string{"--listen", ":5", "--public-url", ""}, []string{":5"}, "", time.Hour)

	if _, err := parseOptions(dir, []string{"--listen", "127.0.0.1:1,"}); err == nil {
		t.Fatal("a trailing comma would listen on all interfaces")
	}
}

func TestInvalidConfig(t *testing.T) {
	path := filepath.Join(t.TempDir(), configFile)
	for _, config := range []string{
		``, `{"listen": "127.0.0.1:1"}`, `{"listen": [""]}`, `{"listen": ["127.0.0.1"]}`,
		`{"publicURI": "https://host"}`, `{"idleTimeout": "10"}`,
	} {
		if err := os.WriteFile(path, []byte(config), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := readConfig(path); err == nil {
			t.Errorf("accepted %s", config)
		}
	}
}

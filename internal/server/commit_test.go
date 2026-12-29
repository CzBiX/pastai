package server_test

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"pastai/internal/protocol"
)

func TestCommit(t *testing.T) {
	h := newHost(t, "")
	c := h.pair()
	c.must("terminals.watch", nil, nil)
	inner := filepath.Join(h.cwd, "inner")
	params := protocol.TerminalCreateParams{Cwd: inner, Cols: 80, Rows: 24}
	if err := os.Mkdir(inner, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := c.call("git.commit", params, nil); err == nil || err.Code != protocol.ErrorCodeBadRequest {
		t.Fatalf("commit outside of a repository: %v", err)
	}

	git := func(args ...string) string {
		t.Helper()
		out, err := exec.Command("git", append([]string{"-C", h.cwd}, args...)...).CombinedOutput()
		if err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	git("init", "-q")
	git("config", "user.name", "Test")
	git("config", "user.email", "test@example.com")
	git("commit", "-q", "--allow-empty", "-m", "first")
	// It keeps omp commit running for as long as the test needs.
	release := filepath.Join(h.data, "release")
	hook := fmt.Sprintf("#!/bin/sh\nwhile [ ! -e '%s' ]; do sleep 0.05; done\n", release)
	hooks := filepath.Join(h.data, "hooks")
	if err := os.Mkdir(hooks, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(hooks, "pre-commit"), []byte(hook), 0o700); err != nil {
		t.Fatal(err)
	}
	git("config", "core.hooksPath", hooks)
	// Outside of the directory asked about. omp needs no model for a change of imports only.
	if err := os.WriteFile(filepath.Join(h.cwd, "a.js"), []byte("import \"./b.js\";\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	var first, second protocol.Terminal
	c.must("git.commit", params, &first)
	if !first.Commit || first.Cwd != h.cwd || first.Title != "omp commit" {
		t.Errorf("terminal: %+v", first)
	}
	h.restartDaemon(false)
	c, _ = h.auth(c.credential)
	c.must("terminals.watch", nil, nil)
	c.must("git.commit", protocol.TerminalCreateParams{Cwd: h.cwd, Cols: 80, Rows: 24}, &second)
	if second.ID != first.ID || !second.Commit {
		t.Errorf("while it runs: %+v, want %s", second, first.ID)
	}
	if running := c.closeTerminal(first.ID, false); running != "omp commit" {
		t.Errorf("closed while it runs: %q", running)
	}
	if err := os.WriteFile(release, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	c.until("the end", func() bool { return len(c.terminals) == 1 && c.terminals[0].Exit != nil })
	if exit := *c.terminals[0].Exit; exit != (protocol.TerminalExit{}) {
		t.Errorf("exit: %+v", exit)
	}
	if count, status := git("rev-list", "--count", "HEAD"), git("status", "--porcelain"); count != "2" || status != "" {
		t.Errorf("%s commits, status %q", count, status)
	}

	// One that ended is not taken for a running one.
	c.must("git.commit", params, &second)
	if second.ID == first.ID {
		t.Error("the ended terminal was returned")
	}
	c.closeTerminal(second.ID, true)
}

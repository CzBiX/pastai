package omp

import (
	"os"
	"path/filepath"
	"testing"
)

func TestShellEnv(t *testing.T) {
	for _, test := range []struct {
		name, startup, from string
		fails               bool
	}{
		{"interactive", "", "interactive", false},
		{"interactive shell replaced by a failing program", `[ "$2" = -i ] && exec false`, "login", true},
		{"interactive shell replaced by a program that succeeds", `[ "$2" = -i ] && exec true`, "login", true},
		{"no usable shell", "exit 1", "daemon", true},
	} {
		t.Run(test.name, func(t *testing.T) {
			shell := filepath.Join(t.TempDir(), "shell")
			script := "#!/bin/sh\n" + test.startup + `
export FROM=login
if [ "$2" = -i ]; then FROM=interactive; shift; fi
eval "$3"
`
			if err := os.WriteFile(shell, []byte(script), 0o755); err != nil {
				t.Fatal(err)
			}
			t.Setenv("SHELL", shell)
			t.Setenv("FROM", "daemon")
			env, err := ShellEnv(t.Context())
			if (err != nil) != test.fails {
				t.Errorf("error: %v", err)
			}
			if from := Getenv(env)("FROM"); from != test.from {
				t.Errorf("environment of %q, want %q", from, test.from)
			}
		})
	}
}

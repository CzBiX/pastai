package omp

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"time"
)

// ShellEnv is the environment of the user's login shell. A daemon started by
// launchd or systemd lacks what the shell's files set, such as PATH and API
// keys. When the shell does not work as an interactive one, the environment may
// lack some of that: it comes with an error saying why.
func ShellEnv(ctx context.Context) ([]string, error) {
	shell := os.Getenv("SHELL")
	if shell == "" {
		shell = "/bin/sh"
	}
	env, err := readShellEnv(ctx, shell, "-l", "-i")
	if err == nil {
		return env, nil
	}
	err = fmt.Errorf("interactive login shell: %w", err)
	// Shell files often replace an interactive shell with tmux or byobu, which
	// fail without a terminal.
	env, plainErr := readShellEnv(ctx, shell, "-l")
	if plainErr == nil {
		return env, fmt.Errorf("%w; used a non-interactive one", err)
	}
	return os.Environ(), fmt.Errorf("%w; non-interactive: %w; used the daemon's own environment", err, plainErr)
}

func readShellEnv(ctx context.Context, shell string, options ...string) ([]string, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	// The marks separate the variables from what shell files print.
	const mark = "__pastai_env__"
	cmd := exec.CommandContext(ctx, shell, append(options, "-c", "printf "+mark+"; env -0; printf "+mark)...)
	cmd.WaitDelay = time.Second
	out, err := cmd.Output()
	parts := bytes.Split(out, []byte(mark))
	if len(parts) != 3 {
		if err == nil {
			err = errors.New("the shell did not run the command")
		}
		return nil, err
	}
	var env []string
	for variable := range strings.SplitSeq(string(parts[1]), "\x00") {
		name, _, ok := strings.Cut(variable, "=")
		switch {
		case !ok, name == "_", name == "PWD", name == "OLDPWD", name == "SHLVL":
			continue
		}
		env = append(env, variable)
	}
	return env, nil
}

// Getenv looks a variable up in an environment list.
func Getenv(env []string) func(string) string {
	return func(name string) string {
		for i := len(env) - 1; i >= 0; i-- {
			if value, ok := strings.CutPrefix(env[i], name+"="); ok {
				return value
			}
		}
		return ""
	}
}

// Find locates the omp executable in an environment's PATH.
func Find(env []string) (string, error) { return LookPath(env, "omp") }

// LookPath locates an executable in an environment's PATH.
func LookPath(env []string, name string) (string, error) {
	for dir := range strings.SplitSeq(Getenv(env)("PATH"), string(os.PathListSeparator)) {
		path := dir + "/" + name
		if info, err := os.Stat(path); dir != "" && err == nil && info.Mode().IsRegular() && info.Mode()&0o111 != 0 {
			return path, nil
		}
	}
	return "", exec.ErrNotFound
}

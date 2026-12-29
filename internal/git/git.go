// Package git reads what changed in a repository by running git, and stages,
// unstages and discards changes. The user's configuration never changes the output.
package git

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"

	"pastai/internal/protocol"
)

const (
	timeout = 20 * time.Second
	// writeTimeout is longer: a filter can have large files to store.
	writeTimeout = 2 * time.Minute
	// maxOutput bounds what is kept of the answer of a git command.
	maxOutput = 64 << 20
)

type Config struct {
	// Path is the git executable; empty when there is none.
	Path string
	// Env is the environment of git processes.
	Env []string
}

type Git struct {
	path string
	env  []string
	// writing keeps changes from failing at each other's lock of the index.
	writing sync.Mutex
}

// keptVariables are those of git that say where its configuration is. Others
// could point it to another repository or change what it prints.
var keptVariables = []string{
	"GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM", "GIT_EXEC_PATH",
	"GIT_CEILING_DIRECTORIES", "GIT_DISCOVERY_ACROSS_FILESYSTEM",
}

func New(cfg Config) *Git {
	g := &Git{path: cfg.Path}
	for _, variable := range cfg.Env {
		name, _, _ := strings.Cut(variable, "=")
		if strings.HasPrefix(name, "GIT_") && !slices.Contains(keptVariables, name) || name == "LANGUAGE" || name == "LC_ALL" {
			continue
		}
		g.env = append(g.env, variable)
	}
	g.env = append(g.env,
		"GIT_OPTIONAL_LOCKS=0", "GIT_TERMINAL_PROMPT=0", "GIT_NO_LAZY_FETCH=1", "GIT_PAGER=cat",
		// Its messages are compared below.
		"LC_ALL=C",
	)
	return g
}

var (
	errNotRepository = errors.New("not a git repository")
	errNotInstalled  = &protocol.Error{Code: protocol.ErrorCodeNotFound, Message: "git is not installed on the host"}
)

// failure is a git command that ended with an exit code.
type failure struct {
	code    int
	message string
}

func (f *failure) Error() string { return "git: " + f.message }

func exitCode(err error) int {
	if f := new(failure); errors.As(err, &f) {
		return f.code
	}
	return -1
}

// output keeps the start of what a process prints and stops it after that.
type output struct {
	kept  bytes.Buffer
	limit int
	cut   bool
	stop  context.CancelFunc
}

func (o *output) Write(p []byte) (int, error) {
	if left := o.limit - o.kept.Len(); len(p) > left {
		o.kept.Write(p[:left])
		o.cut = true
		o.stop()
		return left, errors.New("too much output")
	}
	return o.kept.Write(p)
}

type command struct {
	dir   string
	stdin []byte
	limit int
	// writes: it changes the repository.
	writes bool
}

// run returns the output of git, and whether it was cut at the limit.
func (g *Git) run(ctx context.Context, c command, args ...string) ([]byte, bool, error) {
	if g.path == "" {
		return nil, false, errNotInstalled
	}
	limit := timeout
	if c.writes {
		limit = writeTimeout
	}
	ctx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	running, stop := context.WithCancel(ctx)
	defer stop()
	cmd := exec.CommandContext(running, g.path, append([]string{
		"--no-pager", "-c", "core.quotePath=false", "-c", "diff.orderFile=" + os.DevNull, "-c", "diff.suppressBlankEmpty=false",
		"-c", "diff.context=3", "-c", "diff.interHunkContext=0",
	}, args...)...)
	cmd.Dir, cmd.Env = c.dir, g.env
	// A filter or file system monitor that git started may keep its output open.
	cmd.WaitDelay = time.Second
	if c.writes {
		// Killed at once it would leave its lock of the index behind.
		cmd.Cancel = func() error { return cmd.Process.Signal(syscall.SIGTERM) }
		cmd.WaitDelay = 5 * time.Second
	}
	if c.stdin != nil {
		cmd.Stdin = bytes.NewReader(c.stdin)
	}
	out := &output{limit: c.limit, stop: stop}
	if out.limit == 0 {
		out.limit = maxOutput
	}
	var stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = out, &stderr
	err := cmd.Run()
	switch exit := new(exec.ExitError); {
	case out.cut:
		return out.kept.Bytes(), true, nil
	case ctx.Err() != nil:
		return nil, false, &protocol.Error{Code: protocol.ErrorCodeInternal, Message: "git did not answer in time"}
	case err == nil, errors.Is(err, exec.ErrWaitDelay):
		return out.kept.Bytes(), false, nil
	case errors.As(err, &exit):
		message := strings.TrimSpace(stderr.String())
		if strings.Contains(message, "not a git repository") || strings.Contains(message, "must be run in a work tree") {
			return out.kept.Bytes(), false, errNotRepository
		}
		return out.kept.Bytes(), false, &failure{code: exit.ExitCode(), message: strings.TrimPrefix(message, "fatal: ")}
	default:
		return nil, false, err
	}
}

// text runs git in a repository and returns what it prints, without the last newline.
func (g *Git) text(ctx context.Context, dir string, args ...string) (string, error) {
	out, _, err := g.run(ctx, command{dir: dir}, args...)
	return strings.TrimSuffix(string(out), "\n"), err
}

// repository is the working tree a directory belongs to.
type repository struct {
	root string
	// prefix is the directory inside of root, with a slash at its end unless it is root.
	prefix string
}

func (g *Git) open(ctx context.Context, cwd string) (repository, error) {
	if !filepath.IsAbs(cwd) {
		return repository{}, &protocol.Error{Code: protocol.ErrorCodeBadRequest, Message: "The directory must be an absolute path"}
	}
	if info, err := os.Stat(cwd); err != nil || !info.IsDir() {
		return repository{}, &protocol.Error{Code: protocol.ErrorCodeNotFound, Message: "The directory does not exist: " + cwd}
	}
	out, err := g.text(ctx, cwd, "rev-parse", "--show-toplevel", "--show-prefix")
	if err != nil {
		return repository{}, err
	}
	root, prefix, _ := strings.Cut(out, "\n")
	// git resolves links; the client knows files by the path it asked with.
	if spelled, ok := strings.CutSuffix(filepath.Clean(cwd)+"/", "/"+prefix); ok && prefix != "" && sameFile(spelled, root) {
		root = spelled
	} else if prefix == "" && sameFile(cwd, root) {
		root = filepath.Clean(cwd)
	}
	return repository{root: root, prefix: prefix}, nil
}

// require opens the repository of a directory that must be in one.
func (g *Git) require(ctx context.Context, cwd string) (repository, error) {
	repo, err := g.open(ctx, cwd)
	if errors.Is(err, errNotRepository) {
		return repo, &protocol.Error{Code: protocol.ErrorCodeBadRequest, Message: "This directory is not in a git repository"}
	}
	return repo, err
}

// Root is the top directory of the repository a directory belongs to.
func (g *Git) Root(ctx context.Context, cwd string) (string, error) {
	repo, err := g.require(ctx, cwd)
	return repo.root, err
}

func sameFile(a, b string) bool {
	first, err := os.Stat(a)
	if err != nil {
		return false
	}
	second, err := os.Stat(b)
	return err == nil && os.SameFile(first, second)
}

// locate returns a path relative to the root.
func (r repository) locate(cwd, path string) (string, error) {
	if !filepath.IsAbs(path) {
		path = filepath.Join(r.root, r.prefix, path)
	} else if inside, ok := strings.CutPrefix(path, filepath.Clean(cwd)+"/"); ok {
		path = filepath.Join(r.root, r.prefix, inside)
	}
	inside, err := filepath.Rel(r.root, path)
	if err == nil && !outside(inside) {
		return inside, nil
	}
	// The path may lead here through links. The last part stays: it can be a link in the repository.
	if dir, err := filepath.EvalSymlinks(filepath.Dir(path)); err == nil {
		if root, err := filepath.EvalSymlinks(r.root); err == nil {
			if inside, err := filepath.Rel(root, filepath.Join(dir, filepath.Base(path))); err == nil && !outside(inside) {
				return inside, nil
			}
		}
	}
	return "", errNotRepository
}

func outside(relative string) bool { return relative == ".." || strings.HasPrefix(relative, "../") }

// Files lists the files below a directory that git does not ignore, relative to
// it. The second result is false outside of a repository.
func (g *Git) Files(ctx context.Context, dir string) ([]string, bool, error) {
	out, _, err := g.run(ctx, command{dir: dir}, "ls-files", "-z", "--cached", "--others", "--exclude-standard")
	if errors.Is(err, errNotRepository) || errors.Is(err, errNotInstalled) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	// A conflicted file is listed once per side.
	return slices.Compact(split(out)), true, nil
}

// Ignored tells which entries of a directory git ignores; none outside of a repository.
func (g *Git) Ignored(ctx context.Context, dir string, names []string) map[string]bool {
	ignored := map[string]bool{}
	if len(names) == 0 {
		return ignored
	}
	var in bytes.Buffer
	for _, name := range names {
		in.WriteString("./" + name + "\x00")
	}
	// Exit code 1 means that it ignores none.
	out, _, err := g.run(ctx, command{dir: dir, stdin: in.Bytes()}, "check-ignore", "-z", "--stdin")
	if err != nil {
		return ignored
	}
	for _, path := range split(out) {
		ignored[strings.TrimPrefix(path, "./")] = true
	}
	return ignored
}

// split separates the fields of an output made with -z.
func split(out []byte) []string {
	text := strings.TrimSuffix(string(out), "\x00")
	if text == "" {
		return nil
	}
	return strings.Split(text, "\x00")
}

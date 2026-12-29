package git

import (
	"context"
	"errors"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"pastai/internal/protocol"
)

// lockWait is how long a change waits for another git process, whose lock of
// the index is mostly gone at once. Even git diff takes it.
const lockWait = 2 * time.Second

// Stage puts changes of the working tree into the index. A conflict counts as
// resolved then, so it must be named.
func (g *Git) Stage(ctx context.Context, p protocol.GitPathsParams) error {
	return g.write(ctx, p, func(repo repository, changed []change) error {
		var paths []string
		for _, change := range changed {
			if change.tree != ' ' && !change.repository && (len(p.Paths) > 0 || !change.conflicted()) {
				paths = append(paths, change.path)
			}
		}
		return g.apply(ctx, repo, paths, "add", "-A")
	})
}

// Unstage takes changes out of the index; the working tree stays as it is.
func (g *Git) Unstage(ctx context.Context, p protocol.GitPathsParams) error {
	return g.write(ctx, p, func(repo repository, changed []change) error {
		var paths []string
		for _, change := range changed {
			if change.staged && !change.conflicted() {
				paths = append(paths, change.path)
			}
		}
		return g.apply(ctx, repo, paths, "reset", "-q")
	})
}

// Discard makes files what they are in the index, and deletes those that are
// not in there. What is staged stays.
func (g *Git) Discard(ctx context.Context, p protocol.GitPathsParams) error {
	if len(p.Paths) == 0 {
		return &protocol.Error{Code: protocol.ErrorCodeBadRequest, Message: "No files to discard the changes of"}
	}
	return g.write(ctx, p, func(repo repository, changed []change) error {
		var announced, created, restored []string
		for _, change := range changed {
			info, err := os.Lstat(filepath.Join(repo.root, change.path))
			switch {
			case change.conflicted():
				return &protocol.Error{Code: protocol.ErrorCodeBadRequest, Message: "Resolve the conflict first: " + change.path}
			case change.repository, change.tree == 'M' && err == nil && info.IsDir():
				return &protocol.Error{Code: protocol.ErrorCodeBadRequest, Message: "This is another git repository: " + change.path}
			case change.untracked:
				created = append(created, change.path)
			case change.tree == 'A':
				// From git add --intent-to-add: the index has only its name.
				announced = append(announced, change.path)
				created = append(created, change.path)
			case change.tree != ' ':
				restored = append(restored, change.path)
			}
		}
		if err := g.apply(ctx, repo, announced, "reset", "-q"); err != nil {
			return err
		}
		// Before the others come back: one can be where a directory was.
		if err := repo.remove(created); err != nil {
			return err
		}
		return g.apply(ctx, repo, restored, "restore")
	})
}

// write calls change with those of the named paths that git reports as changed,
// or with all of them when none is named.
func (g *Git) write(ctx context.Context, p protocol.GitPathsParams, act func(repository, []change) error) error {
	repo, err := g.require(ctx, p.Cwd)
	if err != nil {
		return err
	}
	g.writing.Lock()
	defer g.writing.Unlock()
	changed, err := g.changed(ctx, repo)
	if err != nil {
		return err
	}
	if len(p.Paths) > 0 {
		wanted := make(map[string]bool, len(p.Paths))
		for _, path := range p.Paths {
			wanted[path] = true
		}
		changed = slices.DeleteFunc(changed, func(c change) bool { return !wanted[c.path] })
	}
	return act(repo, changed)
}

// apply runs a command of git that changes these paths.
func (g *Git) apply(ctx context.Context, repo repository, paths []string, args ...string) error {
	if len(paths) == 0 {
		// Without paths git would take all.
		return nil
	}
	args = slices.Concat([]string{"--literal-pathspecs", "-c", "submodule.recurse=false"}, args,
		[]string{"--pathspec-from-file=-", "--pathspec-file-nul"})
	c := command{dir: repo.root, stdin: []byte(strings.Join(paths, "\x00")), writes: true}
	for start := time.Now(); ; time.Sleep(50 * time.Millisecond) {
		_, _, err := g.run(ctx, c, args...)
		f := new(failure)
		if !errors.As(err, &f) {
			return err
		}
		message := f.message
		if strings.Contains(message, "index.lock': File exists") {
			if time.Since(start) < lockWait {
				continue
			}
			message = "Another git process is working in this repository. Try again when it is done."
		}
		return &protocol.Error{Code: protocol.ErrorCodeInternal, Message: message}
	}
}

// remove deletes files, and the directories that are empty then.
func (r repository) remove(files []string) error {
	if len(files) == 0 {
		return nil
	}
	// It does not follow links out of the repository.
	root, err := os.OpenRoot(r.root)
	if err != nil {
		return err
	}
	defer root.Close()
	for _, file := range files {
		if err := root.Remove(file); err != nil && !errors.Is(err, os.ErrNotExist) {
			return &protocol.Error{Code: protocol.ErrorCodeInternal, Message: err.Error()}
		}
		// Programs work in the directory asked about: it stays.
		for dir := path.Dir(file); dir != "." && !strings.HasPrefix(r.prefix, dir+"/"); dir = path.Dir(dir) {
			if root.Remove(dir) != nil {
				break
			}
		}
	}
	return nil
}

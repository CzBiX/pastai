package git

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"pastai/internal/protocol"
)

const (
	// maxChanges bounds the files a status names.
	maxChanges = 2000
	// maxPatch bounds the patch of one file.
	maxPatch = 2 << 20
	// maxCounted and maxCountedSize bound the untracked files whose lines are counted.
	maxCounted     = 1000
	maxCountedSize = 2 << 20
	// sniffed is how much of a file git looks at to tell whether it is binary.
	sniffed = 8000
)

// diffOptions are the options of git diff that the user can set in a configuration.
var diffOptions = []string{
	"--no-ext-diff", "--no-textconv", "--no-color", "--no-relative", "--submodule=short", "--ignore-submodules=untracked", "--find-renames", "-l1000",
	"--src-prefix=a/", "--dst-prefix=b/",
}

func diffArgs(args ...string) []string {
	return slices.Concat([]string{"--literal-pathspecs", "diff"}, diffOptions, args)
}

// base is what the working tree is compared with.
type base struct {
	// tree is a commit, or the empty tree before the first one.
	tree string
	// defaultBranch is set when the changes can be compared with it; branch when they are.
	defaultBranch string
	branch        bool
}

func (g *Git) base(ctx context.Context, repo repository, wanted protocol.GitBase) (base, error) {
	if _, err := g.text(ctx, repo.root, "rev-parse", "--verify", "--quiet", "HEAD^{commit}"); exitCode(err) == 1 {
		tree, err := g.text(ctx, repo.root, "hash-object", "-t", "tree", os.DevNull)
		return base{tree: tree}, err
	} else if err != nil {
		return base{}, err
	}
	b := base{tree: "HEAD"}
	name, refs, err := g.defaultBranch(ctx, repo)
	if err != nil || name == "" {
		return b, err
	}
	// With several refs it is the point closest to the head.
	fork, err := g.text(ctx, repo.root, append([]string{"merge-base", "HEAD"}, refs...)...)
	if exitCode(err) == 1 {
		// The branches have nothing in common.
		return b, nil
	}
	if err != nil {
		return b, err
	}
	b.defaultBranch = name
	if wanted == protocol.GitBaseBranch {
		b.tree, b.branch = fork, true
	}
	return b, nil
}

// defaultBranch returns its name and the refs that stand for it. The local
// branch is left out while it is checked out: it cannot be compared with itself.
func (g *Git) defaultBranch(ctx context.Context, repo repository) (string, []string, error) {
	const remote, local = "refs/remotes/origin/", "refs/heads/"
	names := []string{"main", "master"}
	if head, err := g.text(ctx, repo.root, "symbolic-ref", "--quiet", remote+"HEAD"); err == nil {
		names = []string{strings.TrimPrefix(head, remote)}
	} else if name, err := g.text(ctx, repo.root, "config", "--get", "init.defaultBranch"); err == nil && name != "" {
		names = append([]string{name}, names...)
	}
	current, err := g.text(ctx, repo.root, "symbolic-ref", "--quiet", "HEAD")
	if err != nil && exitCode(err) != 1 {
		return "", nil, err
	}
	args := []string{"for-each-ref", "--format=%(refname)"}
	for _, name := range names {
		args = append(args, remote+name, local+name)
	}
	out, err := g.text(ctx, repo.root, args...)
	if err != nil {
		return "", nil, err
	}
	existing := strings.Split(out, "\n")
	for _, name := range names {
		var refs []string
		known := false
		for _, ref := range []string{remote + name, local + name} {
			if slices.Contains(existing, ref) {
				known = true
				if ref != current {
					refs = append(refs, ref)
				}
			}
		}
		if len(refs) > 0 {
			return name, refs, nil
		}
		if known {
			break
		}
	}
	return "", nil, nil
}

// Status lists what changed in the repository a directory belongs to.
func (g *Git) Status(ctx context.Context, p protocol.GitStatusParams) (protocol.GitStatus, error) {
	status := protocol.GitStatus{Changes: []protocol.GitChange{}}
	repo, err := g.open(ctx, p.Cwd)
	if errors.Is(err, errNotRepository) {
		return status, nil
	}
	if err != nil {
		return status, err
	}
	status.Repository, status.Root, status.Prefix = true, repo.root, repo.prefix
	b, err := g.base(ctx, repo, p.Base)
	if err != nil {
		return status, err
	}
	status.Base, status.DefaultBranch = protocol.GitBaseHead, b.defaultBranch
	if b.branch {
		status.Base = protocol.GitBaseBranch
	}

	out, _, err := g.run(ctx, command{dir: repo.root},
		"status", "--porcelain=v2", "-z", "--branch", "--ahead-behind", "--untracked-files=all", "--no-renames", "--ignore-submodules=untracked")
	if err != nil {
		return status, err
	}
	untracked, conflicted, staged := readStatus(&status, split(out))
	out, _, err = g.run(ctx, command{dir: repo.root}, diffArgs("--raw", "--numstat", "-z", b.tree, "--")...)
	if err != nil {
		return status, err
	}
	changes := readChanges(split(out))
	for path := range conflicted {
		change := changes[path]
		change.Path, change.Kind = path, protocol.GitChangeKindConflicted
		changes[path] = change
	}
	for _, path := range untracked {
		name, repository := strings.CutSuffix(path, "/")
		// It may also be there as deleted, when git no longer tracks it.
		changes[name] = protocol.GitChange{Path: name, Kind: protocol.GitChangeKindUntracked, Repository: repository}
	}
	list := listChanges(changes)
	status.Changes, status.Total = list.Changes, list.Total

	counted := 0
	for i := range status.Changes {
		change := &status.Changes[i]
		if change.Kind != protocol.GitChangeKindUntracked || change.Repository {
			continue
		}
		if counted++; counted > maxCounted || ctx.Err() != nil {
			break
		}
		change.Added, change.Binary = countLines(filepath.Join(repo.root, change.Path))
		changes[change.Path] = *change
	}
	if !staged || b.branch {
		return status, nil
	}

	out, _, err = g.run(ctx, command{dir: repo.root}, diffArgs("--cached", "--raw", "--numstat", "-z", b.tree, "--")...)
	if err != nil {
		return status, err
	}
	inIndex := readChanges(split(out))
	out, _, err = g.run(ctx, command{dir: repo.root}, diffArgs("--raw", "--numstat", "-z", "--")...)
	if err != nil {
		return status, err
	}
	inTree := readChanges(split(out))
	for path := range conflicted {
		delete(inIndex, path)
		inTree[path] = changes[path]
	}
	for _, path := range untracked {
		name := strings.TrimSuffix(path, "/")
		inTree[name] = changes[name]
	}
	first, second := listChanges(inIndex), listChanges(inTree)
	status.Staged, status.Unstaged = &first, &second
	return status, nil
}

// listChanges sorts changes by path, and names only so many of them.
func listChanges(changes map[string]protocol.GitChange) protocol.GitChangeList {
	list := make([]protocol.GitChange, 0, len(changes))
	for _, change := range changes {
		list = append(list, change)
	}
	slices.SortFunc(list, func(a, b protocol.GitChange) int { return strings.Compare(a.Path, b.Path) })
	return protocol.GitChangeList{Changes: list[:min(len(list), maxChanges)], Total: len(list)}
}

// readStatus takes the branch from the fields of git status, and returns the
// untracked and conflicted paths, and whether anything is staged. Untracked
// repositories end with a slash.
func readStatus(status *protocol.GitStatus, fields []string) (untracked []string, conflicted map[string]bool, staged bool) {
	conflicted = map[string]bool{}
	for _, field := range fields {
		kind, rest, _ := strings.Cut(field, " ")
		switch kind {
		case "#":
			name, value, _ := strings.Cut(rest, " ")
			switch name {
			case "branch.oid":
				if value != "(initial)" {
					status.Commit = value[:min(len(value), 8)]
				}
			case "branch.head":
				if value != "(detached)" {
					status.Branch = value
				}
			case "branch.upstream":
				status.Upstream = value
			case "branch.ab":
				ahead, behind, _ := strings.Cut(value, " ")
				status.Ahead, _ = strconv.Atoi(strings.TrimPrefix(ahead, "+"))
				status.Behind, _ = strconv.Atoi(strings.TrimPrefix(behind, "-"))
			}
		case "1":
			// 1 <XY> …; there are no renames.
			staged = staged || !strings.HasPrefix(rest, ".")
		case "?":
			untracked = append(untracked, rest)
		case "u":
			// u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
			if parts := strings.SplitN(field, " ", 11); len(parts) == 11 {
				conflicted[parts[10]] = true
			}
		}
	}
	return untracked, conflicted, staged
}

// readChanges reads the fields of git diff --raw --numstat -z.
func readChanges(fields []string) map[string]protocol.GitChange {
	changes := map[string]protocol.GitChange{}
	next := func() string {
		if len(fields) == 0 {
			return ""
		}
		field := fields[0]
		fields = fields[1:]
		return field
	}
	for len(fields) > 0 {
		field := next()
		if raw, ok := strings.CutPrefix(field, ":"); ok {
			// <mode> <mode> <hash> <hash> <status>, then the path or both paths.
			parts := strings.Fields(raw)
			if len(parts) < 5 {
				continue
			}
			change := protocol.GitChange{Path: next(), Kind: protocol.GitChangeKindModified}
			switch parts[4][0] {
			case 'A':
				change.Kind = protocol.GitChangeKindAdded
			case 'D':
				change.Kind = protocol.GitChangeKindDeleted
			case 'R':
				change.Kind = protocol.GitChangeKindRenamed
				change.OldPath, change.Path = change.Path, next()
			case 'U':
				change.Kind = protocol.GitChangeKindConflicted
			}
			change.Repository = parts[0] == "160000" || parts[1] == "160000"
			changes[change.Path] = change
			continue
		}
		// <added> <removed> <path>; the path is empty when both paths follow.
		parts := strings.SplitN(field, "\t", 3)
		if len(parts) < 3 {
			continue
		}
		path := parts[2]
		if path == "" {
			next()
			path = next()
		}
		change := changes[path]
		change.Path = path
		if parts[0] == "-" {
			change.Binary = true
		} else {
			added, _ := strconv.Atoi(parts[0])
			removed, _ := strconv.Atoi(parts[1])
			change.Added, change.Removed = change.Added+added, change.Removed+removed
		}
		changes[path] = change
	}
	return changes
}

// countLines counts the lines of an untracked file as git would; 0 when it is large.
func countLines(path string) (lines int, binary bool) {
	info, err := os.Lstat(path)
	if err != nil {
		return 0, false
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return 1, false
	}
	if !info.Mode().IsRegular() || info.Size() > maxCountedSize {
		return 0, false
	}
	file, err := os.Open(path)
	if err != nil {
		return 0, false
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, maxCountedSize))
	if err != nil {
		return 0, false
	}
	if bytes.IndexByte(data[:min(len(data), sniffed)], 0) >= 0 {
		return 0, true
	}
	lines = bytes.Count(data, []byte("\n"))
	if len(data) > 0 && data[len(data)-1] != '\n' {
		lines++
	}
	return lines, false
}

// Diff returns the patch of one file.
func (g *Git) Diff(ctx context.Context, p protocol.GitDiffParams) (protocol.GitDiff, error) {
	if !filepath.IsAbs(p.Path) {
		p.Path = filepath.Join(p.Cwd, p.Path)
	}
	// The repository is that of the file: the directory may hold several, or be around a submodule.
	dir := filepath.Dir(p.Path)
	for dir != "/" {
		if info, err := os.Stat(dir); err == nil && info.IsDir() {
			break
		}
		dir = filepath.Dir(dir)
	}
	repo, err := g.open(ctx, dir)
	var path string
	if err == nil {
		path, err = repo.locate(dir, p.Path)
	}
	if errors.Is(err, errNotRepository) {
		return protocol.GitDiff{}, nil
	}
	if err != nil {
		return protocol.GitDiff{}, err
	}
	diff := protocol.GitDiff{Repository: true}
	b, err := g.base(ctx, repo, p.Base)
	if err != nil {
		return diff, err
	}
	if b.branch {
		diff.DefaultBranch = b.defaultBranch
	}

	// against is what the file is compared with, and which side of it: the index or the working tree.
	against, staged := []string{b.tree}, false
	if !b.branch {
		switch p.Part {
		case protocol.GitPartStaged:
			against, staged = []string{"--cached", b.tree}, true
		case protocol.GitPartUnstaged:
			against = nil
		}
	}
	untracked := false
	if !staged {
		if untracked, err = g.lists(ctx, repo, "--others", path); err != nil {
			return diff, err
		}
	}
	args := diffArgs("--no-index", "--", os.DevNull, path)
	if !untracked {
		if info, err := os.Stat(filepath.Join(repo.root, path)); !staged && err == nil && info.IsDir() {
			if submodule, err := g.lists(ctx, repo, "--cached", path); err != nil {
				return diff, err
			} else if !submodule {
				if _, err := os.Lstat(filepath.Join(repo.root, path, ".git")); err != nil {
					return diff, &protocol.Error{Code: protocol.ErrorCodeBadRequest, Message: "This is a directory"}
				}
				diff.Nested = true
				return diff, nil
			}
		}
		// Only with both paths does git see that a file was renamed.
		out, _, err := g.run(ctx, command{dir: repo.root},
			diffArgs(slices.Concat([]string{"--name-status", "-z", "--diff-filter=R"}, against, []string{"--"})...)...)
		if err != nil {
			return diff, err
		}
		for renames := split(out); len(renames) >= 3; renames = renames[3:] {
			if renames[2] == path {
				diff.OldPath = renames[1]
			}
		}
		args = diffArgs(slices.Concat(against, []string{"--", path})...)
		if diff.OldPath != "" {
			args = append(args, diff.OldPath)
		}
	}
	out, cut, err := g.run(ctx, command{dir: repo.root, limit: maxPatch}, args...)
	// With --no-index, 1 means that the files differ.
	if err != nil && (!untracked || exitCode(err) != 1) {
		return diff, err
	}
	if cut {
		out = out[:bytes.LastIndexByte(out, '\n')+1]
		diff.Truncated = true
	}
	head, _, _ := bytes.Cut(out, []byte("\n@@ "))
	if bytes.Contains(head, []byte("\nBinary files ")) {
		diff.Binary = true
		return diff, nil
	}
	diff.Patch = string(out)
	return diff, nil
}

// lists tells whether git ls-files names exactly this path.
func (g *Git) lists(ctx context.Context, repo repository, which, path string) (bool, error) {
	out, _, err := g.run(ctx, command{dir: repo.root}, "--literal-pathspecs", "ls-files", "-z", which, "--exclude-standard", "--", path)
	return slices.Contains(split(out), path), err
}

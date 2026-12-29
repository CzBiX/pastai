package git

import (
	"context"
	"errors"
	"slices"
	"strconv"
	"strings"

	"pastai/internal/protocol"
)

const (
	maxRefs    = 500
	maxCommits = 80
)

// change is a line of git status; path is relative to the root of the repository.
type change struct {
	path              string
	staged, untracked bool
	// index and tree are the letters of git for what is staged and what is not.
	index, tree byte
	// repository: it is another one that git does not track.
	repository bool
}

func (c change) conflicted() bool {
	return c.index == 'U' || c.tree == 'U' || c.index == c.tree && (c.index == 'A' || c.index == 'D')
}

func (g *Git) changed(ctx context.Context, repo repository) ([]change, error) {
	out, _, err := g.run(ctx, command{dir: repo.root},
		"status", "--porcelain", "-z", "--untracked-files=all", "--no-renames", "--ignore-submodules=untracked")
	if err != nil {
		return nil, err
	}
	var changed []change
	for _, field := range split(out) {
		if len(field) > 3 {
			path, repository := strings.CutSuffix(field[3:], "/")
			untracked := field[0] == '?'
			changed = append(changed, change{
				path: path, untracked: untracked, staged: !untracked && field[0] != ' ',
				index: field[0], tree: field[1], repository: repository,
			})
		}
	}
	return changed, nil
}

// Changed lists the paths with uncommitted changes below a directory, relative
// to it; none outside of a repository.
func (g *Git) Changed(ctx context.Context, dir string) ([]string, error) {
	repo, err := g.open(ctx, dir)
	if errors.Is(err, errNotRepository) || errors.Is(err, errNotInstalled) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	changed, err := g.changed(ctx, repo)
	if err != nil {
		return nil, err
	}
	var paths []string
	for _, change := range changed {
		if path, ok := strings.CutPrefix(change.path, repo.prefix); ok {
			paths = append(paths, path)
		}
	}
	return paths, nil
}

// Refs lists what a message can refer to in a repository, the newest first.
func (g *Git) Refs(ctx context.Context, p protocol.GitRefsParams) (protocol.GitRefs, error) {
	refs := protocol.GitRefs{Branches: []string{}, Tags: []string{}, Commits: []protocol.GitCommit{}}
	repo, err := g.open(ctx, p.Cwd)
	if errors.Is(err, errNotRepository) || errors.Is(err, errNotInstalled) {
		return refs, nil
	}
	if err != nil {
		return refs, err
	}
	const heads, tags = "refs/heads/", "refs/tags/"
	for _, kind := range []struct {
		prefix string
		names  *[]string
	}{{heads, &refs.Branches}, {tags, &refs.Tags}} {
		out, err := g.text(ctx, repo.root,
			"for-each-ref", "--sort=-creatordate", "--format=%(refname)", "--count="+strconv.Itoa(maxRefs), kind.prefix)
		if err != nil {
			return refs, err
		}
		for name := range strings.Lines(out) {
			*kind.names = append(*kind.names, strings.TrimPrefix(strings.TrimSpace(name), kind.prefix))
		}
	}
	current, err := g.text(ctx, repo.root, "symbolic-ref", "--quiet", "HEAD")
	if err != nil && exitCode(err) != 1 {
		return refs, err
	}
	refs.Branch = strings.TrimPrefix(current, heads)
	if name, against, err := g.defaultBranch(ctx, repo); err != nil {
		return refs, err
	} else if name != "" && name != refs.Branch {
		refs.Base = name
		if !slices.Contains(against, heads+name) {
			refs.Base = "origin/" + name
		}
	}
	changed, err := g.changed(ctx, repo)
	if err != nil {
		return refs, err
	}
	for _, change := range changed {
		if change.staged {
			refs.Staged++
		}
		if !change.untracked {
			refs.Changed++
		}
	}
	if _, err := g.text(ctx, repo.root, "rev-parse", "--verify", "--quiet", "HEAD"); err != nil {
		if exitCode(err) == 1 {
			// There is no commit yet.
			return refs, nil
		}
		return refs, err
	}
	out, _, err := g.run(ctx, command{dir: repo.root},
		"log", "-z", "--no-show-signature", "--no-patch", "--format=%h %s", "--max-count="+strconv.Itoa(maxCommits))
	if err != nil {
		return refs, err
	}
	for _, line := range split(out) {
		hash, subject, _ := strings.Cut(line, " ")
		refs.Commits = append(refs.Commits, protocol.GitCommit{Hash: hash, Subject: subject})
	}
	return refs, nil
}

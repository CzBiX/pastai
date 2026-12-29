package files

import (
	"cmp"
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"pastai/internal/protocol"
)

const (
	// maxFound bounds the answer of a search.
	maxFound = 60
	// maxWalked and maxWalkTime bound the search outside of a repository.
	maxWalked   = 20_000
	maxWalkTime = 2 * time.Second
	// listedFor is how long a list of files serves the next letters of a query.
	listedFor = 5 * time.Second
)

// listing is the files below a directory.
type listing struct {
	cwd       string
	at        time.Time
	paths     []string
	truncated bool
}

func (f *Files) forget() {
	f.mu.Lock()
	f.listed, f.changes = listing{}, changes{}
	f.mu.Unlock()
}

// Search finds files by their path, the best match first.
func (f *Files) Search(ctx context.Context, p protocol.FileSearchParams) (protocol.FileSearchResult, error) {
	result := protocol.FileSearchResult{Paths: []string{}}
	cwd, err := resolve(p.Cwd, "")
	if err != nil {
		return result, err
	}
	if info, err := os.Stat(cwd); err != nil {
		return result, failed(err)
	} else if !info.IsDir() {
		return result, badRequest("This is not a directory")
	}
	files, err := f.below(ctx, cwd)
	if err != nil {
		return result, err
	}
	result.Truncated = files.truncated
	terms := strings.Fields(strings.ToLower(p.Query))
	type match struct {
		path  string
		score int
	}
	var matches []match
	for _, path := range files.paths {
		if score, ok := rate(path, terms); ok {
			matches = append(matches, match{path, score})
		}
	}
	slices.SortFunc(matches, func(a, b match) int {
		return cmp.Or(cmp.Compare(b.score, a.score), cmp.Compare(len(a.path), len(b.path)), strings.Compare(a.path, b.path))
	})
	for _, match := range matches {
		// git also lists submodules, and files that were deleted without telling it.
		if info, err := os.Stat(filepath.Join(cwd, match.path)); err != nil || !info.Mode().IsRegular() {
			continue
		}
		if result.Paths = append(result.Paths, match.path); len(result.Paths) == maxFound {
			break
		}
	}
	return result, nil
}

func (f *Files) below(ctx context.Context, cwd string) (listing, error) {
	f.mu.Lock()
	listed := f.listed
	f.mu.Unlock()
	if listed.cwd == cwd && time.Since(listed.at) < listedFor {
		return listed, nil
	}
	paths, repository, err := f.git.Files(ctx, cwd)
	if err != nil {
		return listing{}, err
	}
	listed = listing{cwd: cwd, paths: paths}
	if !repository {
		listed.paths, listed.truncated = walk(cwd)
	}
	listed.at = time.Now()
	f.mu.Lock()
	f.listed = listed
	f.mu.Unlock()
	return listed, nil
}

// walk lists files level by level, so that a limit cuts off the deepest ones.
// It does not follow links.
func walk(root string) (paths []string, truncated bool) {
	end := time.Now().Add(maxWalkTime)
	seen := 0
	for dirs := []string{""}; len(dirs) > 0; dirs = dirs[1:] {
		if time.Now().After(end) {
			return paths, true
		}
		entries, err := os.ReadDir(filepath.Join(root, dirs[0]))
		if err != nil {
			continue
		}
		for _, entry := range entries {
			if seen++; seen > maxWalked {
				return paths, true
			}
			path := filepath.Join(dirs[0], entry.Name())
			switch {
			case !entry.IsDir():
				paths = append(paths, path)
			case entry.Name() != ".git" && entry.Name() != "node_modules":
				dirs = append(dirs, path)
			}
		}
	}
	return paths, false
}

// rate tells how well a path matches; every term must.
func rate(path string, terms []string) (int, bool) {
	lower := strings.ToLower(path)
	name := lower[strings.LastIndexByte(lower, '/')+1:]
	total := 0
	for _, term := range terms {
		score := 0
		switch {
		case name == term:
			score = 1000
		case strings.HasPrefix(name, term):
			score = 900
		case strings.Contains(name, term):
			score = 800
		case strings.Contains(lower, term):
			score = 700
		default:
			// The letters in order, better in the name and with few gaps.
			if gaps, ok := spread(name, term); ok {
				score = max(1, 600-gaps)
			} else if gaps, ok := spread(lower, term); ok {
				score = max(1, 300-gaps)
			} else {
				return 0, false
			}
		}
		total += score
	}
	return total, true
}

// spread finds the letters of a term in order and counts what lies between
// them; the start of a word or directory counts less.
func spread(text, term string) (int, bool) {
	gaps, at := 0, 0
	for _, letter := range term {
		found := strings.IndexRune(text[at:], letter)
		if found < 0 {
			return 0, false
		}
		if at > 0 && found > 0 {
			if strings.IndexByte("/._- ", text[at+found-1]) >= 0 {
				gaps += 2
			} else {
				gaps += 5 + found
			}
		}
		_, size := utf8.DecodeRuneInString(text[at+found:])
		at += found + size
	}
	return gaps, true
}

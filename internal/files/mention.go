package files

import (
	"cmp"
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"pastai/internal/protocol"
)

const (
	// maxMentioned bounds the matches of a search, maxListed the entries of a directory.
	maxMentioned = 25
	maxListed    = 200
)

// changes is what git reports as changed below a directory.
type changes struct {
	cwd   string
	at    time.Time
	paths []string
}

// Mention finds what an @ of a message can name, as omp's composer does: an
// empty query lists the changed files and the directory, a directory lists what
// is in it, and anything else searches below the directory it starts with.
func (f *Files) Mention(ctx context.Context, p protocol.FileSearchParams) (protocol.FileMentionResult, error) {
	result := protocol.FileMentionResult{Entries: []protocol.FileMention{}}
	cwd, err := resolve(p.Cwd, "")
	if err != nil {
		return result, err
	}
	query := strings.TrimSpace(p.Query)
	if query == "~" || query == ".." || strings.HasSuffix(query, "/..") {
		query += "/"
	}
	// The directory stays as it was typed.
	cut := strings.LastIndexByte(query, '/') + 1
	typed, name := query[:cut], query[cut:]
	place := typed
	if rest, ok := strings.CutPrefix(typed, "~/"); ok {
		home, err := os.UserHomeDir()
		if err != nil {
			return result, err
		}
		place = filepath.Join(home, rest)
	}
	dir, err := resolve(cwd, place)
	if err != nil {
		return result, err
	}
	inside, err := filepath.Rel(cwd, dir)
	outside := err != nil || inside == ".." || strings.HasPrefix(inside, "../")
	info, err := os.Stat(dir)
	exists := err == nil && info.IsDir()
	if outside {
		if !exists {
			// It is still being typed.
			return result, nil
		}
		return f.mentionListed(ctx, dir, typed, name, nil)
	}
	changed, err := f.changed(ctx, cwd)
	if err != nil {
		return result, err
	}
	if query == "" {
		for _, path := range changed {
			if info, err := os.Stat(filepath.Join(cwd, path)); err != nil || !info.Mode().IsRegular() {
				continue
			}
			result.Entries = append(result.Entries, protocol.FileMention{Path: path, Changed: true})
			if len(result.Entries) == maxMentioned {
				break
			}
		}
		listed, err := f.mentionListed(ctx, dir, "", "", changed)
		if err != nil {
			return result, err
		}
		for _, entry := range listed.Entries {
			if !entry.Changed || !slices.Contains(result.Entries, entry) {
				result.Entries = append(result.Entries, entry)
			}
		}
		result.Truncated = listed.Truncated
		return result, nil
	}
	if !exists {
		dir, inside, typed, name = cwd, ".", "", query
	} else if name == "" {
		return f.mentionListed(ctx, dir, typed, "", below(changed, inside))
	}
	listed, err := f.below(ctx, cwd)
	if err != nil {
		return result, err
	}
	result.Entries = append(result.Entries, find(dir, typed, name, below(listed.paths, inside), below(changed, inside))...)
	result.Truncated = listed.truncated
	if len(result.Entries) == 0 {
		// What git ignores can still be named.
		return f.mentionListed(ctx, dir, typed, name, nil)
	}
	return result, nil
}

// changed lists what git reports as changed below a directory, for as long as a list of files.
func (f *Files) changed(ctx context.Context, cwd string) ([]string, error) {
	f.mu.Lock()
	known := f.changes
	f.mu.Unlock()
	if known.cwd == cwd && time.Since(known.at) < listedFor {
		return known.paths, nil
	}
	paths, err := f.git.Changed(ctx, cwd)
	if err != nil {
		return nil, err
	}
	f.mu.Lock()
	f.changes = changes{cwd: cwd, at: time.Now(), paths: paths}
	f.mu.Unlock()
	return paths, nil
}

// below keeps the paths in a directory, relative to it.
func below(paths []string, dir string) []string {
	if dir == "." {
		return paths
	}
	var kept []string
	for _, path := range paths {
		if rest, ok := strings.CutPrefix(path, dir+"/"); ok {
			kept = append(kept, rest)
		}
	}
	return kept
}

// mentionListed lists the entries of a directory that start with a name.
func (f *Files) mentionListed(ctx context.Context, dir, typed, name string, changed []string) (protocol.FileMentionResult, error) {
	result := protocol.FileMentionResult{Entries: []protocol.FileMention{}}
	listed, err := f.List(ctx, protocol.FileParams{Cwd: dir})
	if err != nil {
		return result, err
	}
	result.Truncated = listed.Truncated
	for _, entry := range listed.Entries {
		if entry.Kind == protocol.FileKindOther || entry.Name == ".DS_Store" ||
			!strings.HasPrefix(strings.ToLower(entry.Name), strings.ToLower(name)) {
			continue
		}
		if len(result.Entries) == maxListed {
			result.Truncated = true
			break
		}
		result.Entries = append(result.Entries, protocol.FileMention{
			Path:      typed + entry.Name,
			Directory: entry.Kind == protocol.FileKindDirectory,
			Changed:   slices.Contains(changed, entry.Name),
		})
	}
	return result, nil
}

// find returns the best matches among files and the directories they are in.
func find(dir, typed, query string, paths, changed []string) []protocol.FileMention {
	terms := strings.Fields(strings.ToLower(query))
	edited := make(map[string]bool, len(changed))
	for _, path := range changed {
		edited[path] = true
	}
	type match struct {
		protocol.FileMention
		score int
	}
	var matches []match
	add := func(path string, directory bool) {
		if score, ok := rate(path, terms); ok {
			matches = append(matches, match{protocol.FileMention{Path: path, Directory: directory, Changed: edited[path]}, score})
		}
	}
	dirs := map[string]bool{}
	for _, path := range paths {
		add(path, false)
		for parent := filepath.Dir(path); parent != "." && !dirs[parent]; parent = filepath.Dir(parent) {
			dirs[parent] = true
			add(parent, true)
		}
	}
	slices.SortFunc(matches, func(a, b match) int {
		if a.score == b.score && a.Changed != b.Changed {
			if a.Changed {
				return -1
			}
			return 1
		}
		return cmp.Or(cmp.Compare(b.score, a.score), cmp.Compare(len(a.Path), len(b.Path)), strings.Compare(a.Path, b.Path))
	})
	var found []protocol.FileMention
	for _, match := range matches {
		// git also lists submodules, and files that were deleted without telling it.
		info, err := os.Stat(filepath.Join(dir, match.Path))
		if err != nil || !info.IsDir() && !info.Mode().IsRegular() {
			continue
		}
		match.Path, match.Directory = typed+match.Path, info.IsDir()
		if found = append(found, match.FileMention); len(found) == maxMentioned {
			break
		}
	}
	return found
}

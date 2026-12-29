package omp

import (
	"io"
	"os"
	"path/filepath"
	"strings"
)

// Lineage knows the ids that belong to a conversation: those of the sessions it
// was copied from, and of the subagents of all of them. The zero value is ready.
type Lineage struct {
	path string
	// heads are the headers read so far, which never change.
	heads map[string]*header
	ids   map[string]bool
}

// Has reports whether id belongs to the conversation in the session file path.
// It looks at the disk only for ids it does not know.
func (l *Lineage) Has(path, id string) bool {
	if path == "" {
		return false
	}
	if path != l.path {
		*l = Lineage{path: path, heads: map[string]*header{}, ids: map[string]bool{}}
	}
	if !l.ids[id] {
		l.scan()
	}
	return l.ids[id]
}

func (l *Lineage) scan() {
	seen := map[string]bool{}
	for path := l.path; path != "" && !seen[path]; {
		seen[path] = true
		eachAgentFile(path, func(path, _ string) { l.head(path) })
		head := l.head(path)
		if head == nil {
			return
		}
		parent := head.ParentSession
		switch {
		case parent == "", head.ForkTrigger == "linked":
			// A linked session only names the other one.
			return
		case filepath.IsAbs(parent):
			path = parent
		default:
			l.ids[parent] = true
			path = siblingFile(path, parent)
		}
	}
}

// head returns the header of a session file, nil while it has none.
func (l *Lineage) head(path string) *header {
	if head := l.heads[path]; head != nil {
		return head
	}
	file, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer file.Close()
	prefix, err := io.ReadAll(io.LimitReader(file, prefixBytes))
	if err != nil {
		return nil
	}
	head, _ := parseHeader(prefix)
	if head != nil {
		l.heads[path], l.ids[head.ID] = head, true
	}
	return head
}

// siblingFile is the file of the session id in the directory of another one, empty
// when there is none.
func siblingFile(path, id string) string {
	dir := filepath.Dir(path)
	entries, _ := os.ReadDir(dir)
	for _, entry := range entries {
		if strings.HasSuffix(entry.Name(), "_"+id+".jsonl") {
			return filepath.Join(dir, entry.Name())
		}
	}
	return ""
}

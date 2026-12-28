package omp

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"

	"pastai/internal/protocol"
)

// UnsupportedError reports a session file written in a newer format.
type UnsupportedError struct{ Version int }

func (e *UnsupportedError) Error() string {
	return fmt.Sprintf("The session file has version %d, but pastai supports only up to %d. Upgrade pastai", e.Version, SessionVersion)
}

// Meta is what the active branch says about the session.
type Meta struct {
	Title    string
	Cwd      string
	Model    *protocol.ModelRef
	Thinking string
	Context  int64
	Todo     []protocol.TodoPhase
	Status   Status
}

// Transcript holds a session's entries and shows its active branch. It is fed
// from the session file or from get_entries, never both at once.
type Transcript struct {
	Meta Meta

	entries map[string]*entry
	last    string
	leaf    string
	items   []*protocol.Item
	images  map[string][]byte

	// File position, for reading what was appended.
	path   string
	offset int64
	// guard is the text right before offset; a mismatch means the file was rewritten.
	guard []byte
}

// Change is how the visible items changed.
type Change struct {
	// Appended follows the items shown before; ignored when Reset.
	Appended []*protocol.Item
	// Reset: the branch changed, so all items must be shown again.
	Reset bool
}

func NewTranscript(cwd string) *Transcript {
	t := &Transcript{Meta: Meta{Cwd: cwd}}
	t.clear()
	return t
}

func (t *Transcript) clear() {
	t.entries = map[string]*entry{}
	t.images = map[string][]byte{}
	t.last, t.leaf, t.items = "", "", nil
	t.offset, t.guard = 0, nil
}

// LastID is the cursor for get_entries.
func (t *Transcript) LastID() string { return t.last }

// Items are the visible items of the active branch, oldest first.
func (t *Transcript) Items() []*protocol.Item { return t.items }

// Image returns an image that came inline instead of as a blob reference.
func (t *Transcript) Image(ref string) []byte { return t.images[ref] }

// Load reads path, or what was appended to it since the last Load.
func (t *Transcript) Load(path string) (Change, error) {
	file, err := os.Open(path)
	if err != nil {
		return Change{}, err
	}
	defer file.Close()
	stat, err := file.Stat()
	if err != nil {
		return Change{}, err
	}
	rewritten := path != t.path || stat.Size() < t.offset
	if !rewritten && len(t.guard) > 0 {
		now := make([]byte, len(t.guard))
		if _, err := file.ReadAt(now, t.offset-int64(len(now))); err != nil || !bytes.Equal(now, t.guard) {
			rewritten = true
		}
	}
	if rewritten {
		// Keep the shown items, so a file that says the same causes no reset.
		shown := t.items
		t.clear()
		t.path, t.items = path, shown
	}
	if stat.Size() == t.offset {
		return Change{}, nil
	}

	prefix := make([]byte, min(stat.Size(), prefixBytes))
	if _, err := file.ReadAt(prefix, 0); err != nil && err != io.EOF {
		return Change{}, err
	}
	head, title := parseHeader(prefix)
	if head == nil {
		return Change{}, fmt.Errorf("unrecognized session file: %s", path)
	}
	if head.Version > SessionVersion {
		return Change{}, &UnsupportedError{head.Version}
	}
	t.Meta.Cwd, t.Meta.Title = head.Cwd, CleanLine(title)

	if _, err := file.Seek(t.offset, io.SeekStart); err != nil {
		return Change{}, err
	}
	// An unfinished last line is left for the next Load.
	var added []entry
	eachLine(io.LimitReader(file, stat.Size()-t.offset), func(line []byte) bool {
		t.offset += int64(len(line))
		t.guard = append(t.guard[:0], line[max(0, len(line)-64):]...)
		if e := parseEntry(line); e.id != "" {
			added = append(added, e)
		}
		return true
	})
	return t.add(added, nil), nil
}

// Replace takes the whole of get_entries.
func (t *Transcript) Replace(entries []json.RawMessage, leaf string) {
	t.clear()
	t.path = ""
	t.Append(entries, leaf)
}

// Append takes a get_entries answer since LastID.
func (t *Transcript) Append(entries []json.RawMessage, leaf string) Change {
	// From here on the file position is stale; the next Load starts over.
	t.path = ""
	added := make([]entry, 0, len(entries))
	for _, raw := range entries {
		if e := parseEntry(raw); e.id != "" {
			added = append(added, e)
		}
	}
	return t.add(added, &leaf)
}

func (t *Transcript) add(added []entry, leaf *string) Change {
	for i := range added {
		e := &added[i]
		t.entries[e.id] = e
		t.last = e.id
		if e.leaf == "" || e.leaf == e.id || t.entries[e.leaf] != nil {
			t.leaf = e.leaf
		}
		if e.title != "" {
			t.Meta.Title = CleanLine(e.title)
		}
		for ref, data := range e.images {
			t.images[ref] = data
		}
		e.images = nil
	}
	if leaf != nil {
		t.leaf = *leaf
	}
	return t.rebuild()
}

// rebuild walks the active branch and compares it with the items shown so far.
func (t *Transcript) rebuild() Change {
	var branch []*entry
	for id := t.leaf; id != "" && len(branch) <= len(t.entries); {
		e := t.entries[id]
		if e == nil {
			break
		}
		branch = append(branch, e)
		id = e.parent
	}
	meta := Meta{Title: t.Meta.Title, Cwd: t.Meta.Cwd}
	items := make([]*protocol.Item, 0, len(t.items)+4)
	for i := len(branch) - 1; i >= 0; i-- {
		e := branch[i]
		if e.item != nil {
			items = append(items, e.item)
		}
		if e.model != nil {
			meta.Model = e.model
		}
		if e.thinking != "" {
			meta.Thinking = e.thinking
		}
		if e.context != 0 {
			meta.Context = e.context
		}
		if e.todo != nil {
			meta.Todo = e.todo
		}
		if e.status != StatusUnknown {
			meta.Status = e.status
		}
	}
	old := t.items
	t.Meta, t.items = meta, items
	if len(items) < len(old) || len(old) > 0 && items[len(old)-1].ID != old[len(old)-1].ID {
		return Change{Reset: true}
	}
	return Change{Appended: items[len(old):]}
}

// Page returns up to limit items before the item with id before, or the last
// ones when before is empty. It does not cross a /clear unless asked from there.
func (t *Transcript) Page(before string, limit int) protocol.Page {
	end := len(t.items)
	if before != "" {
		for end = len(t.items) - 1; end >= 0 && t.items[end].ID != before; end-- {
		}
		if end < 0 {
			return protocol.Page{Items: []protocol.Item{}}
		}
	}
	start := end
	for start > 0 && end-start < limit {
		start--
		if t.items[start].Kind == protocol.ItemKindClear {
			break
		}
	}
	page := protocol.Page{Items: make([]protocol.Item, 0, end-start), HasMore: start > 0}
	for _, item := range t.items[start:end] {
		page.Items = append(page.Items, Trim(*item))
	}
	return page
}

// Item returns an item of the branch in full.
func (t *Transcript) Item(id string) *protocol.Item {
	if e := t.entries[id]; e != nil {
		return e.item
	}
	return nil
}

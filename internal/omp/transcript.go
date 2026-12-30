package omp

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"slices"

	"pastai/internal/protocol"
)

// UnsupportedError reports a session file written in a newer format.
type UnsupportedError struct{ Version int }

func (e *UnsupportedError) Error() string {
	return fmt.Sprintf("The session file has version %d, but Pastai supports only up to %d. Upgrade Pastai", e.Version, SessionVersion)
}

// Meta is what the active branch says about the session.
type Meta struct {
	Title    string
	Cwd      string
	Model    *protocol.ModelRef
	Thinking string
	Context  int64
	// Usage covers all branches; nil until a model answered.
	Usage  *protocol.Usage
	Todo   []protocol.TodoPhase
	Status Status
	// Predictions are likely next messages of the user, most likely first.
	Predictions []string
}

// Transcript holds a session's entries and shows its active branch. It is fed
// from the session file or from get_entries, never both at once.
type Transcript struct {
	Meta Meta

	entries map[string]*entry
	// order holds the entries as they were recorded.
	order []*entry
	// next are the shown entries that directly follow a shown one ("" at the
	// start), without what was recorded aside; several are branches.
	next map[string][]string
	last string
	// tail is where omp continues; leaf is the end of the branch shown here. They
	// differ when a branch was picked that omp was not moved to, and leaf goes
	// where tail moves.
	tail   string
	leaf   string
	items  []*protocol.Item
	images map[string][]byte
	// spent sums the usage of all entries.
	spent protocol.Usage
	// predicted holds the last prediction made after an entry. It need not be on
	// the branch: omp may have recorded something else, like a title, meanwhile.
	predicted map[string][]string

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
	t.order, t.next = nil, map[string][]string{}
	t.images = map[string][]byte{}
	t.last, t.tail, t.leaf, t.items = "", "", "", nil
	t.offset, t.guard = 0, nil
	t.spent = protocol.Usage{}
	t.predicted = map[string][]string{}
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
	// Entries that omp already told about do not move the picked branch.
	var known map[string]*entry
	if rewritten {
		// Keep the shown items, so a file that says the same causes no reset.
		shown, leaf := t.items, t.leaf
		known = t.entries
		t.clear()
		t.path, t.items, t.leaf = path, shown, leaf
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
	for i := range added {
		e := &added[i]
		t.record(e)
		if e.leaf == "" || e.leaf == e.id || t.entries[e.leaf] != nil {
			t.tail = e.leaf
			if known[e.id] == nil {
				t.leaf = e.leaf
			}
		}
	}
	if t.entries[t.leaf] == nil {
		t.leaf = t.tail
	}
	return t.rebuild(), nil
}

// Replace takes the whole of get_entries; for picked see Append.
func (t *Transcript) Replace(entries []json.RawMessage, leaf, picked string) {
	t.clear()
	t.Append(entries, leaf, picked)
}

// Append takes a get_entries answer since LastID. picked, when set, is the end
// of the branch to show: omp keeps out of a message without a reply, so its
// leaf can be before that.
func (t *Transcript) Append(entries []json.RawMessage, leaf, picked string) Change {
	// From here on the file position is stale; the next Load starts over.
	t.path = ""
	for _, raw := range entries {
		if e := parseEntry(raw); e.id != "" {
			t.record(&e)
		}
	}
	moved := leaf != t.tail
	t.tail = leaf
	switch {
	case picked != "" && !t.follows(leaf, picked):
		t.leaf = picked
	case picked != "" || moved:
		t.leaf = leaf
	}
	return t.rebuild()
}

func (t *Transcript) record(e *entry) {
	var before *turn
	if parent := t.entries[e.parent]; parent != nil {
		e.above = parent.above
		if parent.item != nil {
			e.above = parent.id
		}
		before = parent.turn
	}
	e.takeTurn(before)
	if e.item != nil && e.leaf == e.id {
		t.next[e.above] = append(t.next[e.above], e.id)
	}
	if u := e.usage; u != nil && t.entries[e.id] == nil {
		addUsage(&t.spent, u)
	}
	t.entries[e.id] = e
	t.order = append(t.order, e)
	if e.predicted {
		t.predicted[e.parent] = e.predictions
	}
	t.last = e.id
	if e.title != "" {
		t.Meta.Title = CleanLine(e.title)
	}
	for ref, data := range e.images {
		t.images[ref] = data
	}
	e.images = nil
}

// follows reports whether the branch ending at leaf contains id.
func (t *Transcript) follows(leaf, id string) bool {
	for steps := 0; leaf != id; steps++ {
		e := t.entries[leaf]
		if e == nil || steps > len(t.entries) {
			return false
		}
		leaf = e.parent
	}
	return true
}

// Shows reports whether the entry is on the shown branch.
func (t *Transcript) Shows(id string) bool { return t.follows(t.leaf, id) }

// Picked is the end of the shown branch when omp has yet to be moved there.
func (t *Transcript) Picked() string {
	if t.leaf == t.tail {
		return ""
	}
	return t.leaf
}

// End is the newest entry at or after the one with id, on any branch; empty
// when there is no such entry.
func (t *Transcript) End(id string) string {
	end := ""
	after := map[string]bool{}
	for _, e := range t.order {
		if e.id != id && !after[e.parent] {
			continue
		}
		after[e.id] = true
		if e.id == id || e.leaf == e.id {
			end = e.id
		}
	}
	return end
}

// Select shows the branch that ends at leaf.
func (t *Transcript) Select(leaf string) Change {
	t.leaf = leaf
	return t.rebuild()
}

// Unpick drops the picked branch: the next change shows where omp continues.
func (t *Transcript) Unpick() { t.leaf = t.tail }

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
	var prompt promptCache
	for i := len(branch) - 1; i >= 0; i-- {
		e := branch[i]
		if e.item != nil {
			items = append(items, e.item)
		}
		if e.said {
			meta.Predictions = nil
		}
		if predictions, ok := t.predicted[e.id]; ok {
			meta.Predictions = predictions
		}
		if e.newContext {
			prompt = promptCache{}
		}
		if e.own {
			prompt.add(e.usage)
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
	if t.spent != (protocol.Usage{}) {
		usage := t.spent
		usage.CacheHit = prompt.hit()
		meta.Usage = &usage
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
	return t.page(start, end)
}

func (t *Transcript) page(start, end int) protocol.Page {
	page := protocol.Page{Items: make([]protocol.Item, 0, end-start), HasMore: start > 0}
	for _, item := range t.items[start:end] {
		page.Items = append(page.Items, t.Show(item))
	}
	return page
}

// Span returns the items from the one with id from up to the one before before,
// also across a /clear; false when the branch does not have them in that order.
func (t *Transcript) Span(from, before string) (protocol.Page, bool) {
	index := func(id string) int {
		return slices.IndexFunc(t.items, func(item *protocol.Item) bool { return item.ID == id })
	}
	start, end := index(from), index(before)
	if start < 0 || end < start {
		return protocol.Page{}, false
	}
	return t.page(start, end), true
}

// Images lists the images of the branch, oldest first.
func (t *Transcript) Images() []protocol.SessionImage {
	images := []protocol.SessionImage{}
	type call struct{ itemID, intent string }
	calls := map[string]call{}
	for _, item := range t.items {
		at := protocol.SessionImage{ItemID: item.ID, Kind: item.Kind, Time: item.Time}
		if item.Kind == protocol.ItemKindToolResult {
			from, ok := calls[item.ToolCallID]
			if !ok {
				// The conversation shows a result only with its call.
				continue
			}
			at.ItemID, at.Intent = from.itemID, from.intent
			at.ToolCallID, at.ToolName = item.ToolCallID, item.ToolName
		}
		for _, block := range item.Blocks {
			switch {
			case block.Type == protocol.BlockTypeTool:
				calls[block.ToolCallID] = call{item.ID, block.Intent}
			case block.Type == protocol.BlockTypeImage && block.Ref != "":
				at.Ref = block.Ref
				images = append(images, at)
			}
		}
	}
	return images
}

// PageFrom is the last page, made longer when needed to reach back to the item
// with id.
func (t *Transcript) PageFrom(id string, limit int) protocol.Page {
	at := slices.IndexFunc(t.items, func(item *protocol.Item) bool { return item.ID == id })
	if at >= 0 {
		limit = max(limit, len(t.items)-at)
	}
	return t.Page("", limit)
}

// Show is an item as it is sent with a page.
func (t *Transcript) Show(item *protocol.Item) protocol.Item {
	shown := Trim(*item)
	if next := t.next[t.entries[item.ID].above]; len(next) > 1 && slices.Contains(next, item.ID) {
		// Not the slice itself, which grows while the item is being encoded.
		shown.Branches = slices.Clone(next)
	}
	return shown
}

// Item returns an item of the branch in full.
func (t *Transcript) Item(id string) *protocol.Item {
	if e := t.entries[id]; e != nil {
		return e.item
	}
	return nil
}

// Result returns the result of a tool call; nil when the branch has none.
func (t *Transcript) Result(toolCallID string) *protocol.Item {
	for _, item := range slices.Backward(t.items) {
		if item.Kind == protocol.ItemKindToolResult && item.ToolCallID == toolCallID {
			return item
		}
	}
	return nil
}

// ShellRun returns how the bash call with this id ran; empty without a result.
func (t *Transcript) ShellRun(toolCallID string) ShellRun {
	if item := t.Result(toolCallID); item != nil {
		return t.entries[item.ID].shell
	}
	return ShellRun{}
}

// Call returns the block of a tool call in full; nil when the branch has none.
func (t *Transcript) Call(toolCallID string) *protocol.Block {
	for _, item := range slices.Backward(t.items) {
		if call := FindCall(item.Blocks, toolCallID); call != nil {
			return call
		}
	}
	return nil
}

// FindCall returns the block of a tool call among those of a message.
func FindCall(blocks []protocol.Block, toolCallID string) *protocol.Block {
	at := slices.IndexFunc(blocks, func(b protocol.Block) bool {
		return b.Type == protocol.BlockTypeTool && b.ToolCallID == toolCallID
	})
	if at < 0 {
		return nil
	}
	return &blocks[at]
}

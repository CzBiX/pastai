package omp

import (
	"bufio"
	"bytes"
	"cmp"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"

	"pastai/internal/protocol"
)

// SessionVersion is the newest session file format this package reads.
const SessionVersion = 3

const (
	prefixBytes = 4096
	suffixBytes = 32 * 1024
	previewLen  = 200
)

// Status is how a session file ends.
type Status int

const (
	StatusUnknown Status = iota
	StatusComplete
	// StatusInterrupted: the last turn was cut off.
	StatusInterrupted
	StatusAborted
	StatusError
)

// Info is what a listing shows of one session file.
type Info struct {
	Path     string
	ID       string
	Version  int
	Cwd      string
	Title    string
	Preview  string
	Created  time.Time
	Modified time.Time
	// LastMessage is when the last message was written, zero without one. Modified
	// is no substitute: omp also writes when it opens, closes or warms up a session.
	LastMessage time.Time
	Status      Status

	parent       string
	forkTrigger  string
	branchOf     string
	continuation string
	foreign      bool
	replied      bool
}

type header struct {
	Type           string `json:"type"`
	Version        int    `json:"version"`
	ID             string `json:"id"`
	Timestamp      string `json:"timestamp"`
	Cwd            string `json:"cwd"`
	Title          string `json:"title"`
	Origin         string `json:"origin"`
	ParentSession  string `json:"parentSession"`
	ForkTrigger    string `json:"forkTrigger"`
	BranchOf       string `json:"branchOf"`
	ContinuationOf string `json:"continuationOf"`
}

type scanned struct {
	mtime time.Time
	size  int64
	info  *Info
	turn  turnScan
}

// turnScan is when the last turn in the first offset bytes of a file began.
type turnScan struct {
	offset, startedAt int64
}

// Lister lists session files, rereading only those that changed.
type Lister struct {
	dirs  Dirs
	mu    sync.Mutex
	cache map[string]scanned
}

func NewLister(dirs Dirs) *Lister {
	return &Lister{dirs: dirs, cache: map[string]scanned{}}
}

// Active is when the conversation last went on: its last message, or the file's
// last write while there is none.
func (i *Info) Active() time.Time {
	if i.LastMessage.IsZero() {
		return i.Modified
	}
	return i.LastMessage
}

// List returns every session file worth showing, the last active first.
func (l *Lister) List() ([]*Info, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	projects, err := os.ReadDir(l.dirs.Sessions)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	next := make(map[string]scanned, len(l.cache))
	type job struct {
		path string
		stat os.FileInfo
	}
	var stale []job
	for _, project := range projects {
		if !project.IsDir() {
			continue
		}
		dir := filepath.Join(l.dirs.Sessions, project.Name())
		files, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		for _, file := range files {
			if !strings.HasSuffix(file.Name(), ".jsonl") {
				continue
			}
			path := filepath.Join(dir, file.Name())
			stat, err := os.Stat(path)
			if err != nil || stat.IsDir() {
				continue
			}
			if old, ok := l.cache[path]; ok && old.size == stat.Size() && old.mtime.Equal(stat.ModTime()) {
				next[path] = old
				continue
			}
			stale = append(stale, job{path, stat})
		}
	}

	infos := make([]*Info, len(stale))
	var group sync.WaitGroup
	slots := make(chan struct{}, min(16, runtime.NumCPU()*2))
	for i, j := range stale {
		slots <- struct{}{}
		group.Go(func() {
			infos[i] = scanFile(j.path, j.stat)
			<-slots
		})
	}
	group.Wait()
	for i, j := range stale {
		next[j.path] = scanned{j.stat.ModTime(), j.stat.Size(), infos[i], l.cache[j.path].turn}
	}
	l.cache = next

	list := make([]*Info, 0, len(next))
	for _, entry := range next {
		if entry.info != nil && !entry.info.foreign && !entry.info.empty() {
			list = append(list, entry.info)
		}
	}
	slices.SortFunc(list, func(a, b *Info) int {
		if c := cmp.Or(b.Active().Compare(a.Active()), b.Modified.Compare(a.Modified)); c != 0 {
			return c
		}
		return strings.Compare(b.Path, a.Path)
	})
	return list, nil
}

// TurnStart is when the last turn in a listed file began, 0 when unknown. It is
// not part of Info, because a turn can be long and few sessions are at work.
func (l *Lister) TurnStart(path string) int64 {
	l.mu.Lock()
	defer l.mu.Unlock()
	known, ok := l.cache[path]
	if !ok {
		return 0
	}
	known.turn = scanTurn(path, known.size, known.turn)
	l.cache[path] = known
	return known.turn.startedAt
}

// scanTurn reads what was added to a file since the last scan, from the end back
// to the message that began the turn.
func scanTurn(path string, size int64, last turnScan) turnScan {
	if size < last.offset {
		last = turnScan{}
	}
	if size == last.offset {
		return last
	}
	file, err := os.Open(path)
	if err != nil {
		return last
	}
	defer file.Close()
	for length := int64(suffixBytes); ; length *= 4 {
		start := max(last.offset, size-length)
		tail := make([]byte, size-start)
		if _, err := file.ReadAt(tail, start); err != nil {
			return last
		}
		// An unfinished last line is left for the next scan.
		tail = tail[:bytes.LastIndexByte(tail, '\n')+1]
		for _, line := range slices.Backward(bytes.Split(tail, []byte("\n"))) {
			if at := turnStart(line); at > 0 {
				return turnScan{start + int64(len(tail)), at}
			}
		}
		if start == last.offset {
			return turnScan{start + int64(len(tail)), last.startedAt}
		}
	}
}

// turnStart is when the message in line began a turn, 0 when it did not.
func turnStart(line []byte) int64 {
	if !bytes.Contains(line, []byte(`"role":"user"`)) && !bytes.Contains(line, []byte(`"skill-prompt"`)) &&
		!bytes.Contains(line, []byte(`"userInitiated":true`)) {
		return 0
	}
	e := parseEntry(line)
	if e.item == nil || !StartsTurn(e.item) {
		return 0
	}
	return e.recordedAt
}

// empty mirrors omp's isEmptySession: never answered and nothing to name it by.
func (i *Info) empty() bool {
	return !i.replied && i.Title == "" && i.Preview == "" && i.Version <= SessionVersion
}

func scanFile(path string, stat os.FileInfo) *Info {
	file, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer file.Close()
	prefix := make([]byte, prefixBytes)
	n, err := io.ReadFull(file, prefix)
	if err != nil && err != io.ErrUnexpectedEOF {
		return nil
	}
	prefix = prefix[:n]
	head, title := parseHeader(prefix)
	if head == nil {
		return nil
	}
	info := &Info{
		Path: path, ID: head.ID, Version: head.Version, Cwd: head.Cwd, Title: CleanLine(title),
		Modified: stat.ModTime(), parent: head.ParentSession, forkTrigger: head.ForkTrigger,
		branchOf: head.BranchOf, continuation: head.ContinuationOf, foreign: head.Origin != "",
	}
	info.Created, _ = time.Parse(time.RFC3339, head.Timestamp)
	if info.Version > SessionVersion {
		return info
	}

	// Usually the last message is near the end; read further back when it is
	// longer than the suffix or much follows it.
	for size := int64(suffixBytes); ; size *= 4 {
		tail := make([]byte, min(stat.Size(), size))
		if _, err := file.ReadAt(tail, stat.Size()-int64(len(tail))); err != nil && err != io.EOF {
			return info
		}
		if last := lastMessage(tail); last != nil {
			info.LastMessage, _ = time.Parse(time.RFC3339, last.Timestamp)
			info.Status = messageStatus(last.Message)
			info.replied = last.Message.Role == "assistant" || last.Message.Role == "toolResult"
			break
		}
		if size >= stat.Size() {
			break
		}
	}
	// The first prompt can sit behind a large entry (memory recall), so read on
	// until it and one reply were seen, as omp does.
	_, _ = file.Seek(0, io.SeekStart)
	command := ""
	eachLine(file, func(line []byte) bool {
		if info.Preview == "" {
			info.Preview = firstPrompt(line)
		}
		if command == "" {
			command = firstCommand(line)
		}
		if !info.replied && bytes.Contains(line, []byte(`"role":"assistant"`)) {
			info.replied = true
		}
		return info.Preview == "" || !info.replied
	})
	if info.Preview == "" {
		info.Preview = command
	}
	return info
}

// parseHeader reads the title slot and session header at the start of a file.
func parseHeader(prefix []byte) (*header, string) {
	var title string
	slot := false
	for line := range bytes.Lines(prefix) {
		line = bytes.TrimSpace(line)
		if len(line) == 0 {
			continue
		}
		var head header
		if json.Unmarshal(line, &head) != nil {
			return nil, ""
		}
		switch {
		case head.Type == "title" && !slot:
			slot, title = true, head.Title
			continue
		case head.Type == "session" && head.ID != "":
			if !slot {
				title = head.Title
			}
			return &head, title
		}
		return nil, ""
	}
	return nil, ""
}

// eachLine calls visit with every complete line until it returns false.
func eachLine(r io.Reader, visit func([]byte) bool) {
	reader := bufio.NewReaderSize(r, 64*1024)
	var long []byte
	for {
		part, err := reader.ReadSlice('\n')
		if err == bufio.ErrBufferFull {
			long = append(long, part...)
			continue
		}
		if err != nil {
			return
		}
		line := part
		if len(long) > 0 {
			long = append(long, part...)
			line = long
		}
		if !visit(line) {
			return
		}
		long = long[:0]
	}
}

func firstPrompt(line []byte) string {
	if !bytes.Contains(line, []byte(`"role":"user"`)) && !bytes.Contains(line, []byte(`"skill-prompt"`)) {
		return ""
	}
	item := parseEntry(line).item
	if item == nil || item.Kind != "user" {
		return ""
	}
	for _, block := range item.Blocks {
		if text := CleanLine(block.Text); text != "" {
			return clip(text, previewLen)
		}
	}
	return ""
}

// firstCommand is a command the user ran with `!`, as it was typed.
func firstCommand(line []byte) string {
	if !bytes.Contains(line, []byte(`"role":"bashExecution"`)) {
		return ""
	}
	item := parseEntry(line).item
	if item == nil || item.Kind != protocol.ItemKindShell {
		return ""
	}
	mark := "!"
	if item.Excluded {
		mark = "!!"
	}
	return clip(mark+CleanLine(item.Label), previewLen)
}

// lastMessage returns the last message entry in tail, which may start inside a line.
func lastMessage(tail []byte) *rawEntry {
	lines := bytes.Split(tail, []byte("\n"))
	for _, line := range slices.Backward(lines) {
		if len(line) == 0 || line[0] != '{' || !bytes.Contains(line, []byte(`"type":"message"`)) {
			continue
		}
		var entry rawEntry
		if json.Unmarshal(line, &entry) != nil || entry.Type != "message" || entry.Message == nil {
			continue
		}
		return &entry
	}
	return nil
}

// messageStatus derives how a session ended from its last message.
func messageStatus(m *rawMessage) Status {
	switch m.Role {
	case "assistant":
		switch m.StopReason {
		case "error":
			return StatusError
		case "aborted":
			// omp labels a stop by the user; any other abort is its process ending.
			if m.ErrorMessage == userInterrupt {
				return StatusAborted
			}
			return StatusInterrupted
		case "length":
			return StatusInterrupted
		}
		for _, block := range m.blocks() {
			if block.Type == "toolCall" {
				return StatusInterrupted
			}
		}
		return StatusComplete
	case "toolResult", "user", "developer":
		return StatusInterrupted
	}
	return StatusUnknown
}

const userInterrupt = "Interrupted by user"

// CleanLine is the first line of s without control characters and without the
// private-use icons omp puts in front of titles for terminal fonts.
func CleanLine(s string) string {
	s = strings.TrimSpace(s)
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		s = s[:i]
	}
	return strings.TrimSpace(strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f || r >= 0xe000 && r <= 0xf8ff || r >= 0xf0000 {
			return -1
		}
		return r
	}, s))
}

// clip cuts s to at most n bytes on a rune boundary.
func clip(s string, n int) string {
	if len(s) <= n {
		return s
	}
	for n > 0 && s[n]&0xc0 == 0x80 {
		n--
	}
	return s[:n]
}

// Folded is one row of a session list: the newest copy of a conversation.
type Folded struct {
	*Info
	Hidden int
}

// Fold groups copies of one conversation as omp's /resume does: files that
// continue another one, and automatic forks (rewind, edit, retry). Pinned
// sessions keep a row of their own. list must be ordered as List returns it.
func Fold(list []*Info, pinned map[string]bool) []Folded {
	byKey := make(map[string]*Info, len(list)*2)
	for _, info := range list {
		byKey[info.Path] = info
		byKey[info.ID] = info
	}
	parentOf := func(info *Info) *Info {
		if info.continuation != "" {
			return byKey[info.continuation]
		}
		if info.parent == "" {
			return nil
		}
		parent := byKey[info.parent]
		if at := byKey[info.branchOf]; info.branchOf != "" && at != nil {
			parent = at
		}
		switch info.forkTrigger {
		case "rewind", "edit", "retry":
			return parent
		case "":
			// Written before triggers were recorded: the same name means the same conversation.
			if parent != nil && info.name() == parent.name() {
				return parent
			}
		}
		return nil
	}
	rootOf := func(info *Info) *Info {
		seen := map[*Info]bool{info: true}
		for {
			parent := parentOf(info)
			if parent == nil || seen[parent] {
				return info
			}
			seen[parent] = true
			info = parent
		}
	}
	rows := make([]Folded, 0, len(list))
	rowOf := map[*Info]int{}
	for _, info := range list {
		if pinned[info.ID] {
			rows = append(rows, Folded{Info: info})
			continue
		}
		root := rootOf(info)
		if row, ok := rowOf[root]; ok {
			rows[row].Hidden++
			continue
		}
		rowOf[root] = len(rows)
		rows = append(rows, Folded{Info: info})
	}
	return rows
}

// WentOn returns the session in which the conversation of another one may have gone
// on, because its file was in use; nil when there is none. omp --resume opens that
// one instead (findSessionContinuation in session-listing.ts).
func WentOn(list []*Info, id string) *Info {
	at := slices.IndexFunc(list, func(info *Info) bool { return info.ID == id })
	if at < 0 {
		return nil
	}
	for _, info := range list {
		// omp also looks for the last message in the copy, which can only be in one
		// that is as new.
		if info.continuation == id && !info.LastMessage.Before(list[at].LastMessage) {
			return info
		}
	}
	return nil
}

func (i *Info) name() string {
	if i.Title != "" {
		return i.Title
	}
	return i.Preview
}

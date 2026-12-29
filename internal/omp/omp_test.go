package omp

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"pastai/internal/protocol"
)

const sessionHead = `{"type":"title","v":1,"title":"T","updatedAt":"","pad":""}
{"type":"session","version":3,"id":"s1","timestamp":"2026-12-28T00:00:00Z","cwd":"/w"}
`

func kinds(t *Transcript) string {
	var out []string
	for _, item := range t.Items() {
		out = append(out, string(item.Kind)+":"+item.ID)
	}
	return strings.Join(out, " ")
}

func appendTo(t *testing.T, path, text string) {
	t.Helper()
	file, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	if _, err := file.WriteString(text); err != nil {
		t.Fatal(err)
	}
}

func user(id, parent, text string) string {
	return `{"type":"message","id":"` + id + `","parentId":"` + parent + `","message":{"role":"user","content":"` + text + `","timestamp":1}}` + "\n"
}

func TestTranscriptFollowsFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "s.jsonl")
	appendTo(t, path, sessionHead+user("a", "", "one")+
		`{"type":"compaction","id":"c","parentId":"a","summary":"sum","tokensBefore":10,"tokensAfter":2}`+"\n"+
		user("b", "c", "two"))
	tr := NewTranscript("")
	load := func() Change {
		t.Helper()
		change, err := tr.Load(path)
		if err != nil {
			t.Fatal(err)
		}
		return change
	}
	load()
	if got := kinds(tr); got != "user:a compaction:c user:b" {
		t.Fatalf("items: %s", got)
	}

	// Half a line is not an entry yet.
	line := user("d", "b", "three")
	appendTo(t, path, line[:20])
	if change := load(); change.Reset || len(change.Appended) != 0 {
		t.Fatalf("partial line: %+v", change)
	}
	appendTo(t, path, line[20:])
	if change := load(); change.Reset || len(change.Appended) != 1 || change.Appended[0].ID != "d" {
		t.Fatalf("completed line: %+v", change)
	}

	// An entry on another branch replaces what follows its parent.
	appendTo(t, path, user("e", "a", "other"))
	if change := load(); !change.Reset || kinds(tr) != "user:a user:e" {
		t.Fatalf("branch switch: %+v %s", change, kinds(tr))
	}
	// A late entry of the old branch does not move the leaf.
	appendTo(t, path, `{"type":"model_usage","id":"u","parentId":"d","activeLeafId":"e"}`+"\n")
	if load(); kinds(tr) != "user:a user:e" {
		t.Fatalf("off-branch entry: %s", kinds(tr))
	}

	if err := os.WriteFile(path, []byte(sessionHead+user("x", "", "rewritten")), 0o600); err != nil {
		t.Fatal(err)
	}
	if change := load(); !change.Reset || kinds(tr) != "user:x" {
		t.Fatalf("rewritten file: %+v %s", change, kinds(tr))
	}
}

func TestBranches(t *testing.T) {
	path := filepath.Join(t.TempDir(), "s.jsonl")
	hidden := func(id, parent, extra string) string {
		return `{"type":"model_change","id":"` + id + `","parentId":"` + parent + `","model":"p/m"` + extra + "}\n"
	}
	// b and, behind a hidden entry, c and d follow a; e and f go on from b and c.
	appendTo(t, path, sessionHead+user("a", "", "a")+user("b", "a", "b")+user("e", "b", "e")+
		hidden("h", "a", "")+user("c", "h", "c")+user("f", "c", "f")+user("d", "h", "d")+
		hidden("u", "e", `,"activeLeafId":"d"`))
	tr := NewTranscript("")
	load := func() Change {
		t.Helper()
		change, err := tr.Load(path)
		if err != nil {
			t.Fatal(err)
		}
		return change
	}
	branches := func() string {
		var out []string
		for _, item := range tr.Page("", 50).Items {
			out = append(out, item.ID+"="+strings.Join(item.Branches, ","))
		}
		return strings.Join(out, " ")
	}
	load()
	if got := branches(); got != "a= d=b,c,d" || tr.Picked() != "" {
		t.Fatalf("branches: %s, picked %q", got, tr.Picked())
	}
	// What was recorded aside ends no branch.
	if tr.End("b") != "e" || tr.End("c") != "f" || tr.End("x") != "" {
		t.Fatalf("ends: %q %q %q", tr.End("b"), tr.End("c"), tr.End("x"))
	}
	if change := tr.Select("e"); !change.Reset || branches() != "a= b=b,c,d e=" || tr.Picked() != "e" {
		t.Fatalf("select: %+v %s", change, branches())
	}
	if page := tr.PageFrom("b", 1); len(page.Items) != 2 {
		t.Fatalf("page from b: %d items", len(page.Items))
	}

	// omp goes there, and what it told stays shown when the file is read again.
	if change := tr.Append(nil, "e", "e"); change.Reset || tr.Picked() != "" {
		t.Fatalf("append: %+v %q", change, tr.Picked())
	}
	if change := load(); change.Reset || tr.Picked() != "e" {
		t.Fatalf("reload: %+v %q", change, tr.Picked())
	}
	// omp stays before a message without a reply; it is shown until omp goes on.
	tr.Append(nil, "b", "e")
	if tr.Append(nil, "b", ""); !tr.Shows("e") {
		t.Fatalf("unanswered: %s", branches())
	}
	appendTo(t, path, user("g", "b", "g"))
	if change := load(); !change.Reset || branches() != "a= b=b,c,d g=e,g" || tr.Picked() != "" {
		t.Fatalf("new entry: %+v %s", change, branches())
	}
}

func TestNewerFormatIsRefused(t *testing.T) {
	dir := t.TempDir()
	project := filepath.Join(dir, "sessions", "p")
	if err := os.MkdirAll(project, 0o700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(project, "s.jsonl")
	appendTo(t, path, strings.Replace(sessionHead, `"version":3`, `"version":4`, 1))
	var unsupported *UnsupportedError
	if _, err := NewTranscript("").Load(path); !errors.As(err, &unsupported) {
		t.Fatalf("Load: %v", err)
	}
	list, err := NewLister(Dirs{Sessions: filepath.Join(dir, "sessions")}).List()
	if err != nil || len(list) != 1 || list[0].Version != 4 {
		t.Fatalf("List: %v %v", list, err)
	}
}

func TestFold(t *testing.T) {
	// Newest first, as List returns them.
	list := []*Info{
		{ID: "continued", Path: "5", Title: "a", parent: "root", continuation: "root"},
		{ID: "fork", Path: "4", Title: "a", parent: "root", forkTrigger: "fork"},
		{ID: "pinned", Path: "3", Title: "a", parent: "1", forkTrigger: "rewind"},
		{ID: "retry", Path: "2", Title: "b", parent: "1", forkTrigger: "retry"},
		{ID: "root", Path: "1", Title: "a"},
		{ID: "renamed", Path: "0", Title: "c", parent: "root"},
	}
	var got []string
	hidden := 0
	for _, row := range Fold(list, map[string]bool{"pinned": true}) {
		got = append(got, row.ID)
		hidden += row.Hidden
	}
	if strings.Join(got, " ") != "continued fork pinned renamed" || hidden != 2 {
		t.Fatalf("rows %v, hidden %d", got, hidden)
	}
}

func TestLongTextIsCut(t *testing.T) {
	long := strings.Repeat("界", maxText)
	item := protocol.Item{Kind: protocol.ItemKindToolResult, Blocks: []protocol.Block{{Text: long}}}
	cut := Trim(item)
	if len(cut.Blocks[0].Text) > maxText || !strings.HasPrefix(long, cut.Blocks[0].Text) || cut.Blocks[0].Truncated != maxText {
		t.Errorf("cut to %d bytes, truncated %d", len(cut.Blocks[0].Text), cut.Blocks[0].Truncated)
	}
	if item.Blocks[0].Text != long {
		t.Error("the stored item was changed")
	}

	args := `{"command":"` + strings.Repeat("x", 2*maxArg) + `","timeout":10}`
	call := protocol.Item{Kind: protocol.ItemKindAssistant, Blocks: []protocol.Block{ToolBlock("1", "bash", "", json.RawMessage(args))}}
	block := Trim(call).Blocks[0]
	if len(block.Args) > maxArg+100 || block.Truncated != len(args) || !strings.Contains(string(block.Args), `"timeout":10`) {
		t.Errorf("arguments cut to %d bytes, truncated %d", len(block.Args), block.Truncated)
	}
	if string(call.Blocks[0].Args) != args {
		t.Error("the stored arguments were changed")
	}
}

func TestLastMessageTime(t *testing.T) {
	message := func(at, text string) string {
		return `{"type":"message","timestamp":"` + at + `","message":{"role":"assistant","stopReason":"stop","content":[{"type":"text","text":"` + text + `"}]}}` + "\n"
	}
	const (
		at   = "2026-12-28T01:00:00.123Z"
		exit = `{"type":"custom","customType":"session_exit","timestamp":"2026-12-29T00:00:00Z"}` + "\n"
	)
	for name, test := range map[string]struct{ body, want string }{
		"bookkeeping after it":   {message(at, "hi") + exit, at},
		"longer than the suffix": {message("2026-12-28T00:30:00Z", "old") + message(at, strings.Repeat("x", 5*suffixBytes)) + exit, at},
		"far from the end":       {message(at, "hi") + strings.Repeat(exit, 2*suffixBytes/len(exit)), at},
		"no message in the file": {exit, ""},
		"no message, long file":  {strings.Repeat(exit, 2*suffixBytes/len(exit)), ""},
	} {
		dir := t.TempDir()
		if err := os.Mkdir(filepath.Join(dir, "p"), 0o700); err != nil {
			t.Fatal(err)
		}
		appendTo(t, filepath.Join(dir, "p", "s.jsonl"), sessionHead+test.body)
		list, err := NewLister(Dirs{Sessions: dir}).List()
		if err != nil || len(list) != 1 {
			t.Fatalf("%s: %v %v", name, list, err)
		}
		want, _ := time.Parse(time.RFC3339, test.want)
		if !list[0].LastMessage.Equal(want) {
			t.Errorf("%s: %v, want %v", name, list[0].LastMessage, want)
		}
	}
}

func TestListOrder(t *testing.T) {
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "p"), 0o700); err != nil {
		t.Fatal(err)
	}
	day := func(n int) time.Time { return time.Date(2026, 12, n, 0, 0, 0, 0, time.UTC) }
	for _, file := range []struct {
		id, extra         string
		message, modified int
	}{
		{"root", "", 10, 20}, // opened long after its last message
		{"retry", `,"parentSession":"root","forkTrigger":"retry"`, 12, 12},
		{"other", "", 11, 11},
		{"empty", "", 0, 13},
		{"same", "", 11, 14},
	} {
		text := `{"type":"title","v":1,"title":"` + file.id + `"}` + "\n" +
			`{"type":"session","version":3,"id":"` + file.id + `","timestamp":"2026-12-01T00:00:00Z","cwd":"/w"` + file.extra + "}\n"
		if file.message != 0 {
			text += `{"type":"message","timestamp":"` + day(file.message).Format(time.RFC3339) + `","message":{"role":"assistant","content":[]}}` + "\n"
		}
		path := filepath.Join(dir, "p", file.id+".jsonl")
		appendTo(t, path, text)
		if err := os.Chtimes(path, day(file.modified), day(file.modified)); err != nil {
			t.Fatal(err)
		}
	}
	list, err := NewLister(Dirs{Sessions: dir}).List()
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, row := range Fold(list, nil) {
		got = append(got, fmt.Sprintf("%s@%d", row.ID, row.Active().UTC().Day()))
	}
	if strings.Join(got, " ") != "empty@13 retry@12 same@11 other@11" {
		t.Fatalf("rows %v", got)
	}
}

func TestUsage(t *testing.T) {
	path := filepath.Join(t.TempDir(), "s.jsonl")
	usage := func(input, read, write int, cost string) string {
		return fmt.Sprintf(`"usage":{"input":%d,"output":1,"cacheRead":%d,"cacheWrite":%d,"cost":{"total":%s}}`, input, read, write, cost)
	}
	assistant := func(id, parent, usage string) string {
		return `{"type":"message","id":"` + id + `","parentId":"` + parent + `","message":{"role":"assistant","content":[],` + usage + "}}\n"
	}
	tr := NewTranscript("")
	check := func(what, text string, want protocol.SessionUsage) {
		t.Helper()
		appendTo(t, path, text)
		if _, err := tr.Load(path); err != nil {
			t.Fatal(err)
		}
		if tr.Meta.Usage == nil || *tr.Meta.Usage != want {
			t.Fatalf("%s: %+v, want %+v", what, tr.Meta.Usage, want)
		}
	}
	appendTo(t, path, sessionHead)
	if appendTo(t, path, user("a", "", "one")); tr.Meta.Usage != nil {
		t.Fatalf("usage without an answer: %+v", tr.Meta.Usage)
	}
	check("cache", assistant("b", "a", usage(10, 60, 30, "0.5")),
		protocol.SessionUsage{Input: 10, Output: 1, CacheRead: 60, CacheWrite: 30, Cost: 0.5, CacheHit: 0.6})
	check("calls beside the agent's own", `{"type":"model_usage","id":"c","parentId":"b",`+usage(5, 0, 0, "0.25")+"}\n"+
		`{"type":"message","id":"d","parentId":"c","message":{"role":"toolResult","toolName":"task","content":[],"details":{`+usage(5, 0, 0, "0.25")+"}}}\n",
		protocol.SessionUsage{Input: 20, Output: 3, CacheRead: 60, CacheWrite: 30, Cost: 1, CacheHit: 0.6})
	check("another branch", assistant("e", "a", usage(50, 50, 0, "0")),
		protocol.SessionUsage{Input: 70, Output: 4, CacheRead: 110, CacheWrite: 30, Cost: 1, CacheHit: 0.5})
	check("compaction", `{"type":"compaction","id":"f","parentId":"e","summary":"s","tokensAfter":2}`+"\n",
		protocol.SessionUsage{Input: 70, Output: 4, CacheRead: 110, CacheWrite: 30, Cost: 1})
}

func TestGenerationTime(t *testing.T) {
	e := parseEntry([]byte(`{"type":"message","id":"a","message":{"role":"assistant","content":[],"usage":{"output":292},"duration":3337.256}}`))
	if e.item == nil || e.item.OutputTokens != 292 || e.item.DurationMs != 3337 {
		t.Fatalf("item: %+v", e.item)
	}
}

func TestPredictions(t *testing.T) {
	path := filepath.Join(t.TempDir(), "s.jsonl")
	reply := func(id, parent, reply, extra string) string {
		return `{"type":"model_usage","purpose":"composer-prediction","id":"` + id + `","parentId":"` + parent +
			`","stopReason":"stop","completion":{"reply":"` + reply + `"}` + extra + "}\n"
	}
	tr := NewTranscript("")
	appendTo(t, path, sessionHead)
	for _, step := range []struct{ name, text, want string }{
		{"made", user("a", "", "one") + reply("b", "a", "run it", ""), "run it"},
		{"a title keeps it", `{"type":"title_change","id":"c","parentId":"b","title":"T"}` + "\n", "run it"},
		{"an advisor keeps it", `{"type":"custom_message","customType":"advisor","id":"d","parentId":"c","content":"x"}` + "\n", "run it"},
		{"a message voids it", user("e", "d", "two"), ""},
		{"beside the branch", `{"type":"title_change","id":"f","parentId":"e","title":"T"}` + "\n" + reply("g", "e", "- a b\\n2. A, b!\\n`c`", `,"activeLeafId":"f"`), "a b|c"},
		{"declined", reply("h", "f", "NO_PREDICTION", ""), ""},
	} {
		appendTo(t, path, step.text)
		if _, err := tr.Load(path); err != nil {
			t.Fatal(err)
		}
		if got := strings.Join(tr.Meta.Predictions, "|"); got != step.want {
			t.Errorf("%s: %q, want %q", step.name, got, step.want)
		}
	}
}

func TestShellOutcome(t *testing.T) {
	for _, test := range []struct{ name, text, details, want string }{
		{"failed", "a\n\n[took 1.83s]\n[next call: cwd → /p]\n\n[exit code 2]", `{"wallTimeMs":1830,"exitCode":2}`, "a\n\n[next call: cwd → /p]"},
		{"printed the same", "[took 1.00s]\nb\n\n[took 2.00s]", `{"wallTimeMs":2000}`, "[took 1.00s]\nb"},
		{"not told", "[exit code 1]", `{}`, "[exit code 1]"},
		{"background", "a\n\n[backgrounded as sh-1 (incoming message), deadline 9s total; result arrives as follow-up; never poll]", `{"async":{"jobId":"sh-1"}}`, "a"},
		{"only notes", "[took 1.00s]", `{"wallTimeMs":1000}`, ""},
	} {
		item := protocol.Item{Blocks: []protocol.Block{textBlock(protocol.BlockTypeText, test.text)}}
		shellOutcome(&item, json.RawMessage(test.details))
		if got := item.Blocks[0].Text; got != test.want {
			t.Errorf("%s: %q", test.name, got)
		}
	}
}

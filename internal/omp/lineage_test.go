package omp

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLineage(t *testing.T) {
	dir := t.TempDir()
	write := func(name, id, extra string) string {
		t.Helper()
		path := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		appendTo(t, path, `{"type":"session","version":3,"id":"`+id+`","cwd":"/x"`+extra+"}\n")
		return path
	}
	root := write("1_root.jsonl", "root", "")
	write("1_root/Agent.jsonl", "root-agent", `,"parentSession":"`+root+`","forkTrigger":"task"`)
	write("1_root/Agent/Agent.Child.jsonl", "child", "")
	write("2_continued.jsonl", "continued", `,"parentSession":"root","continuationOf":"root"`)
	fork := write("3_fork.jsonl", "fork", `,"parentSession":"`+filepath.Join(dir, "2_continued.jsonl")+`","forkTrigger":"fork"`)
	linked := write("4_linked.jsonl", "linked", `,"parentSession":"`+root+`","forkTrigger":"linked"`)
	loop := write("5_loop.jsonl", "loop", `,"parentSession":"loop"`)

	for path, want := range map[string]map[string]bool{
		root:   {"root": true, "root-agent": true, "child": true, "fork": false, "linked": false},
		fork:   {"fork": true, "continued": true, "root": true, "root-agent": true, "child": true, "linked": false},
		linked: {"linked": true, "root": false},
		loop:   {"loop": true, "root": false},
		"":     {"": false, "root": false},
	} {
		var lineage Lineage
		for id, has := range want {
			if lineage.Has(path, id) != has {
				t.Errorf("%s has %q: %v", filepath.Base(path), id, !has)
			}
		}
	}

	// A subagent that is started later, and a file that is written later.
	var lineage Lineage
	late := filepath.Join(dir, "6_late.jsonl")
	if lineage.Has(late, "late") || lineage.Has(late, "late-agent") {
		t.Error("ids of a session without a file")
	}
	write("6_late.jsonl", "late", "")
	write("6_late/Agent.jsonl", "late-agent", "")
	if !lineage.Has(late, "late-agent") || !lineage.Has(late, "late") {
		t.Error("what was written later is missing")
	}
}

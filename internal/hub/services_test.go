package hub

import (
	"reflect"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"pastai/internal/protocol"
)

func TestParseServices(t *testing.T) {
	now := time.UnixMilli(10_000_000)
	list, err := parseServices([]byte(`{"daemon":{"pid":1},"reports":[
		{"scope":{"kind":"global"},"units":[{"id":"global","kind":"proc","key":"g","state":"running","startedAt":9000000}]},
		{"scope":{"kind":"session"},"units":[{"id":"session","kind":"proc","key":"s","state":"running","startedAt":9000000}]},
		{"scope":{"kind":"project","dir":"/private/tmp"},"units":[
			{"id":"headless","kind":"proc","key":"omp.browser.headless","state":"running","startedAt":9000000},
			{"id":"headed","kind":"proc","key":"omp.browser.headed","state":"exited","startedAt":9000000,"exitedAt":9000001},
			{"id":"external","kind":"external","key":"python","state":"running","startedAt":9000000},
			{"id":"old","kind":"proc","key":"old","state":"failed","startedAt":1,"exitedAt":6399999},
			{"id":"lost","kind":"proc","key":"lost","state":"exited","startedAt":1},
			{"id":"ended","kind":"proc","key":"ended","state":"failed","startedAt":9500000,"exitedAt":9500001,"exitCode":3,"restartCount":2},
			{"id":"kept","kind":"proc","key":"kept","state":"exited","startedAt":1,"exitedAt":6400000,"exitCode":143,"exitReason":"stopped"},
			{"id":"long","kind":"proc","key":"web","state":"ready","owner":"o","startedAt":1,
				"command":"/bin/omp __omp_worker_shell_process --source /x/shell.sh -- npm run dev -- --port 1"},
			{"id":"new","kind":"proc","key":"new","state":"starting","startedAt":9000000,"command":"adb -- logcat"}]}]}`), now)
	if err != nil {
		t.Fatal(err)
	}
	want := []protocol.Service{
		{ID: "new", Name: "new", Status: "starting", Command: "adb -- logcat", StartedAt: 9000000},
		{ID: "long", Name: "web", Status: "ready", Command: "npm run dev -- --port 1", Owner: "o", StartedAt: 1},
		{ID: "ended", Name: "ended", Status: "failed", StartedAt: 9500000, EndedAt: 9500001, ExitCode: 3, Restarts: 2},
		{ID: "kept", Name: "kept", Status: "exited", StartedAt: 1, EndedAt: 6400000},
	}
	if !reflect.DeepEqual(list, want) {
		t.Fatalf("services: %+v", list)
	}
}

func TestServiceLog(t *testing.T) {
	for in, want := range map[string]string{
		"one\n[two]\n\x1b[2m[web: running]\x1b[22m\n": "one\n[two]\n",
		"[web: exited]\n":   "",
		"one\n[other: x]\n": "one\n[other: x]",
	} {
		if got := serviceLog(in, "web"); got != want {
			t.Errorf("%q: %q", in, got)
		}
	}
	// The limit falls into the middle of a character.
	got := serviceLog(strings.Repeat("€", serviceLogBytes)+"\n[web: running]\n", "web")
	if len(got) > serviceLogBytes || len(got) < serviceLogBytes-3 || !utf8.ValidString(got) {
		t.Errorf("%d bytes, valid: %v", len(got), utf8.ValidString(got))
	}
}

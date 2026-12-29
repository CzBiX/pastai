package terminal

import (
	"bytes"
	"log/slog"
	"reflect"
	"strings"
	"testing"
	"testing/synctest"
	"time"
	"unicode/utf8"

	"pastai/internal/supervisor"
)

// From every position of an output, what is shown from there on must leave a
// terminal in the state that the whole output does.
func TestReplayFromAnywhere(t *testing.T) {
	output := "\x1b[>1u$ é中文\x1b[31mred\x1b[0m\x1b[?1000;1002h\x1b[?1006h\x1b[?1002l\x1b[?25l\x1b(B" +
		"\x1b]2;a title\x1b\\\x1b[?1049h\x1b[?1;2004h\x1b=\x1b[>5u\x1b[=2;2u\x1bPq#0\x07[?25h\x1b\\\x1b[?1003h中" +
		"\x1b]0;other\x07\x1b[?7l\x1b[?12;2026h\x1b[38;2;1;2;3mx\x18\x1b[?1\x1b[?25\x18h\x1b_text\x1b\\end"
	var whole tracker
	title := ""
	whole.title = func(text string) { title = text }
	whole.feed([]byte(output))
	if title != "other" {
		t.Errorf("title: %q", title)
	}
	want := "\x1bc\x1b[>1u\x1b[?25l\x1b[?1006h\x1b[?1049h\x1b[?1h\x1b[?2004h\x1b[?1003h\x1b[?7l\x1b[>7u\x1b="
	// Sequences of their own each, so their order here is that of the output.
	if got := string(whole.restore()); got != strings.Replace(want, "\x1b[?25l\x1b[?1006h", "\x1b[?1006h\x1b[?25l", 1) {
		t.Errorf("restored: %q", got)
	}
	for cut := range len(output) {
		var bytewise tracker
		for i := range cut {
			bytewise.feed([]byte{output[i]})
		}
		term := &Terminal{ring: ring{size: 1 << 10}, lost: bytewise}
		term.ring.write([]byte(output[cut:]), nil)
		state, from := term.replay()
		rest := output[cut+int(from):]
		if len(rest) > 0 && rest[0]&0xc0 == 0x80 {
			t.Fatalf("cut at %d: starts within a character", cut)
		}
		var again tracker
		again.feed([]byte("\x1b[?66h\x1b[?25"))
		again.feed(append(state, rest...))
		if !bytes.Equal(again.restore(), whole.restore()) {
			t.Fatalf("cut at %d: %q then %q gives %q, want %q", cut, state, rest, again.restore(), whole.restore())
		}
	}
	var reset tracker
	reset.feed([]byte(output + "\x1bc"))
	if got := string(reset.restore()); got != "\x1bc" {
		t.Errorf("after a reset: %q", got)
	}
}

func TestRing(t *testing.T) {
	const size = 10
	var all, lost []byte
	r := ring{size: size, start: 7, end: 7}
	for n := range 35 {
		p := bytes.Repeat([]byte{byte('a' + n%26)}, n%23)
		all = append(all, p...)
		r.write(p, func(old []byte) { lost = append(lost, old...) })
		var kept []byte
		for at := r.start; at < r.end; {
			part := r.peek(at, 4)
			kept = append(kept, part...)
			at += int64(len(part))
		}
		if len(kept) != min(size, len(all)) || !bytes.Equal(append(bytes.Clone(lost), kept...), all) || r.end != 7+int64(len(all)) {
			t.Fatalf("after %d writes: lost %q, kept %q of %q", n, lost, kept, all)
		}
	}
}

func manager(t *testing.T, keeper *supervisor.Keeper) (*Manager, *supervisor.Client) {
	t.Helper()
	processes, err := keeper.Connect()
	if err != nil {
		t.Fatal(err)
	}
	return New(Config{Env: []string{"PATH=/bin:/usr/bin"}, Processes: processes, Log: slog.New(slog.DiscardHandler)}), processes
}

// show reads what a new viewer gets until it ends with a text.
func show(t *testing.T, terminal *Terminal, end string) string {
	t.Helper()
	wake := make(chan struct{}, 1)
	v := terminal.Attach(func() {
		select {
		case wake <- struct{}{}:
		default:
		}
	})
	defer v.Detach()
	var out []byte
	for deadline := time.After(20 * time.Second); !bytes.HasSuffix(out, []byte(end)); {
		step, ok := v.Next(0, 4000)
		switch {
		case !ok:
			select {
			case <-wake:
			case <-deadline:
				t.Fatalf("no %q at the end of %d bytes", end, len(out))
			}
		case step.Reset:
			out = nil
		default:
			out = append(out, step.Data...)
		}
	}
	return string(out)
}

func TestCutScrollbackSurvivesRestart(t *testing.T) {
	keeper := supervisor.NewKeeper()
	defer keeper.Close()
	m, processes := manager(t, keeper)
	created, err := m.Create(Options{
		Cwd: "/", Cols: 80, Rows: 24, Path: "/bin/sh",
		Args: []string{"-c", `printf '\033]0;busy\007\033[?1049h\033[?2004h'; yes 'é中' | head -c 1500000; printf 'one'; read x; printf 'two'; read x; exit 4`},
	})
	if err != nil {
		t.Fatal(err)
	}
	const state = "\x1bc\x1b[?1049h\x1b[?2004h"
	check := func(what, out string) {
		t.Helper()
		if !strings.HasPrefix(out, state) || len(out) > scrollback+100 || len(out) < scrollback-100 {
			t.Fatalf("%s: %d bytes, starting with %q", what, len(out), out[:40])
		}
		if first, _ := utf8.DecodeRuneInString(out[len(state):]); first == utf8.RuneError {
			t.Fatalf("%s: starts within a character: %q", what, out[len(state):len(state)+20])
		}
	}
	// This viewer kept up, so it got everything.
	if out := show(t, created, "one"); len(out) < 1500000 {
		t.Fatalf("only %d bytes shown", len(out))
	}
	check("before", show(t, created, "one"))
	for _, crash := range []bool{false, true} {
		if !crash {
			m.Close()
		}
		processes.Close()
		m, processes = manager(t, keeper)
		if created, err = m.Get(created.ID); err != nil {
			t.Fatal(err)
		}
		check("after", show(t, created, "one"))
		if title := created.Describe().Title; title != "busy" {
			t.Errorf("title: %q", title)
		}
	}
	created.Write([]byte("\n"))
	check("later", show(t, created, "two"))
	created.Write([]byte("\n"))
	select {
	case <-created.Ended():
	case <-time.After(5 * time.Second):
		t.Fatal("it does not end")
	}
	if exit := created.Describe().Exit; exit == nil || exit.Code != 4 {
		t.Errorf("exit: %+v", exit)
	}
	processes.Close()
}

func TestProgramThatDoesNotStart(t *testing.T) {
	keeper := supervisor.NewKeeper()
	defer keeper.Close()
	m, processes := manager(t, keeper)
	defer processes.Close()
	created, err := m.Create(Options{Cwd: "/", Cols: 80, Rows: 24, Path: "/does/not/exist"})
	if err != nil {
		t.Fatal(err)
	}
	<-created.Ended()
	if exit := created.Describe().Exit; exit.Code != -1 || !strings.Contains(exit.Error, "no such file") {
		t.Errorf("exit: %+v", exit)
	}
}

func TestEnvironment(t *testing.T) {
	got := environment([]string{"TERM=dumb", "TMUX=x", "LANG=zh_CN.UTF-8", "A=b=c"})
	if want := []string{"TERM=xterm-256color", "COLORTERM=truecolor", "LANG=zh_CN.UTF-8", "A=b=c"}; !reflect.DeepEqual(got, want) {
		t.Errorf("environment: %q", got)
	}
	if got := environment(nil); len(got) != 3 || !strings.HasPrefix(got[2], "LC_CTYPE=") {
		t.Errorf("without a locale: %q", got)
	}
}

// A query that came while nobody watched is answered only while the program can
// still wait for it, or the answer ends up as input of the next one.
func TestOldQueriesAreNotAnswered(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		terminal := &Terminal{process: &supervisor.Process{}, ring: ring{size: 1 << 10}}
		unanswered := func() int {
			t.Helper()
			v := terminal.Attach(func() {})
			defer v.Detach()
			step, _ := v.Next(0, 100)
			prelude := len(v.ahead)
			return int(terminal.ring.end) + prelude - step.Replay
		}
		terminal.output([]byte("old\x1b[c"))
		time.Sleep(time.Second)
		terminal.output([]byte("new\x1b[6n"))
		if n := unanswered(); n != 13 {
			t.Errorf("%d bytes to answer at once, want all", n)
		}
		time.Sleep(answerWithin - 500*time.Millisecond)
		if n := unanswered(); n != 7 {
			t.Errorf("%d bytes to answer later, want those of the second output", n)
		}
		time.Sleep(time.Second)
		if n := unanswered(); n != 0 {
			t.Errorf("%d bytes to answer in the end", n)
		}
		terminal.output([]byte("again"))
		if n := unanswered(); n != 5 {
			t.Errorf("%d bytes of new output to answer", n)
		}
	})
}

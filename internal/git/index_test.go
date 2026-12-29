package git

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"pastai/internal/protocol"
)

type action func(context.Context, protocol.GitPathsParams) error

func (f *fixture) do(act action, paths ...string) {
	f.t.Helper()
	if err := act(f.t.Context(), protocol.GitPathsParams{Cwd: f.dir, Paths: paths}); err != nil {
		f.t.Fatal(err)
	}
}

// refuse wants an error that is shown to the user.
func (f *fixture) refuse(act action, message string, paths ...string) {
	f.t.Helper()
	err := act(f.t.Context(), protocol.GitPathsParams{Cwd: f.dir, Paths: paths})
	if failure, ok := err.(*protocol.Error); !ok || !strings.Contains(failure.Message, message) {
		f.t.Errorf("error %v, want %q", err, message)
	}
}

// wantState compares git status --porcelain, whose lines are joined with commas.
func (f *fixture) wantState(want string) {
	f.t.Helper()
	got := f.run("status", "--porcelain", "-z", "--untracked-files=all", "--no-renames")
	if got = strings.ReplaceAll(strings.TrimSuffix(got, "\x00"), "\x00", ","); got != want {
		f.t.Errorf("state %q, want %q", got, want)
	}
}

func (f *fixture) wantFile(path, want string) {
	f.t.Helper()
	if data, err := os.ReadFile(filepath.Join(f.dir, path)); err != nil || string(data) != want {
		f.t.Errorf("%s: %q, %v", path, data, err)
	}
}

func TestStageAndUnstage(t *testing.T) {
	f := newFixture(t)
	odd := ":(glob)* ä.txt"
	f.write("a", "1\n")
	f.write("b", "1\n")
	f.write("gone", "1\n")
	f.commit("first")
	f.write("a", "2\n")
	f.write("b", "2\n")
	f.write(odd, "1\n")
	f.remove("gone")
	f.do(f.git.Stage, "a", "gone", odd, "never there")
	f.wantState("A  " + odd + ",M  a, M b,D  gone")
	f.do(f.git.Unstage, odd, "gone", "b")
	f.wantState("M  a, M b, D gone,?? " + odd)
	f.do(f.git.Stage)
	f.wantState("A  " + odd + ",M  a,M  b,D  gone")
	f.do(f.git.Unstage)
	f.wantState(" M a, M b, D gone,?? " + odd)
	f.do(f.git.Unstage)
	f.wantFile("a", "2\n")
}

func TestUnstageWithoutCommits(t *testing.T) {
	f := newFixture(t)
	f.write("a", "1\n")
	f.do(f.git.Stage)
	f.wantState("A  a")
	f.do(f.git.Unstage)
	f.wantState("?? a")
}

func TestParts(t *testing.T) {
	f := newFixture(t)
	f.write("a", "1\n2\n3\n")
	f.write("old", strings.Repeat("line\n", 20))
	f.commit("first")
	if status := f.status("", ""); status.Staged != nil || status.Unstaged != nil {
		t.Errorf("parts of nothing: %+v", status)
	}
	f.write("a", "1\n2\nstaged\n")
	f.run("mv", "old", "new")
	f.run("add", "a")
	f.write("a", "unstaged\n2\nstaged\n")
	f.write("c", "1\n2\n")
	status := f.status("", "")
	if status.Staged == nil || status.Unstaged == nil {
		t.Fatalf("no parts: %+v", status)
	}
	f.wantChanges(protocol.GitStatus{Changes: status.Staged.Changes, Total: status.Staged.Total},
		protocol.GitChange{Path: "a", Kind: modified, Added: 1, Removed: 1},
		protocol.GitChange{Path: "new", OldPath: "old", Kind: renamed})
	f.wantChanges(protocol.GitStatus{Changes: status.Unstaged.Changes, Total: status.Unstaged.Total},
		protocol.GitChange{Path: "a", Kind: modified, Added: 1, Removed: 1},
		protocol.GitChange{Path: "c", Kind: untracked, Added: 2})

	part := func(path string, part protocol.GitPart) protocol.GitDiff {
		t.Helper()
		diff, err := f.git.Diff(t.Context(), protocol.GitDiffParams{Cwd: f.dir, Path: path, Part: part})
		if err != nil {
			t.Fatal(err)
		}
		return diff
	}
	f.wantPatch(part("a", protocol.GitPartStaged), " 1", " 2", "-3", "+staged")
	f.wantPatch(part("a", protocol.GitPartUnstaged), "-1", "+unstaged", " 2", " staged")
	if diff := part("new", protocol.GitPartStaged); diff.OldPath != "old" {
		t.Errorf("renamed: %+v", diff)
	}
	// No longer tracked, but still there: its deletion is staged.
	f.run("rm", "-q", "--cached", "-f", "a")
	f.wantPatch(part("a", protocol.GitPartStaged), "-1", "-2", "-3")
	f.wantPatch(part("a", protocol.GitPartUnstaged), "+unstaged", "+2", "+staged")
}

func TestDiscard(t *testing.T) {
	f := newFixture(t)
	f.write("a", "1\n")
	f.write("gone", "1\n")
	f.write("kept", "1\n")
	f.write("was file", "1\n")
	f.write("was dir/x", "1\n")
	f.commit("first")
	f.write("a", "2\n")
	f.run("add", "a")
	f.write("a", "3\n")
	f.write("kept", "2\n")
	f.remove("gone")
	f.write("new/deep/b", "1\n")
	f.write("announced", "1\n")
	f.run("add", "-N", "announced")
	f.remove("was file")
	f.write("was file/x", "1\n")
	if err := os.RemoveAll(filepath.Join(f.dir, "was dir")); err != nil {
		t.Fatal(err)
	}
	f.write("was dir", "1\n")
	f.do(f.git.Discard, "a", "gone", "new/deep/b", "announced", "was file", "was file/x", "was dir", "was dir/x", "never there")
	f.wantState("M  a, M kept")
	f.wantFile("a", "2\n")
	f.wantFile("gone", "1\n")
	f.wantFile("was file", "1\n")
	f.wantFile("was dir/x", "1\n")
	if _, err := os.Stat(filepath.Join(f.dir, "new")); err == nil {
		t.Error("an empty directory stays")
	}
	// It has only staged changes now.
	f.do(f.git.Discard, "a")
	f.wantFile("a", "2\n")
	f.refuse(f.git.Discard, "No files")
}

func TestDiscardKeepsDirectoryAskedAbout(t *testing.T) {
	f := newFixture(t)
	f.write("sub/dir/a", "1\n")
	if err := f.git.Discard(t.Context(), protocol.GitPathsParams{Cwd: filepath.Join(f.dir, "sub/dir"), Paths: []string{"sub/dir/a"}}); err != nil {
		t.Fatal(err)
	}
	if entries, err := os.ReadDir(filepath.Join(f.dir, "sub/dir")); err != nil || len(entries) > 0 {
		t.Errorf("%v, %v", entries, err)
	}
}

func TestConflictIsStagedOnlyByName(t *testing.T) {
	f := newFixture(t)
	f.write("a", "1\n")
	f.commit("first")
	f.run("checkout", "-q", "-b", "topic")
	f.write("a", "2\n")
	f.commit("ours")
	f.run("checkout", "-q", "main")
	f.write("a", "3\n")
	f.commit("theirs")
	if _, err := f.try("merge", "topic"); err == nil {
		t.Fatal("no conflict")
	}
	f.write("b", "1\n")
	f.do(f.git.Stage)
	f.wantState("UU a,A  b")
	status := f.status("", "")
	if len(status.Staged.Changes) != 1 || len(status.Unstaged.Changes) != 1 || status.Unstaged.Changes[0].Kind != conflicted {
		t.Errorf("parts: %+v, %+v", status.Staged, status.Unstaged)
	}
	f.do(f.git.Unstage)
	f.wantState("UU a,?? b")
	f.refuse(f.git.Discard, "Resolve the conflict", "b", "a")
	f.wantFile("b", "1\n")
	f.write("a", "4\n")
	f.do(f.git.Stage, "a")
	f.wantState("M  a,?? b")
	// The merge goes on.
	if _, err := os.Stat(filepath.Join(f.dir, ".git/MERGE_HEAD")); err != nil {
		t.Error(err)
	}
}

func TestOtherRepositoriesAreNotDiscarded(t *testing.T) {
	inner := newFixture(t)
	inner.write("a", "1\n")
	inner.commit("first")
	f := newFixture(t)
	f.run("submodule", "--quiet", "add", inner.dir, "module")
	f.commit("first")
	module := &fixture{t: t, git: f.git, env: f.env, dir: filepath.Join(f.dir, "module")}
	module.write("a", "2\n")
	module.write("order", "")
	module.commit("second")
	f.run("init", "-q", "nested")
	f.write("nested/a", "1\n")
	for _, path := range []string{"module", "nested"} {
		f.refuse(f.git.Discard, "another git repository", path)
	}
	f.do(f.git.Stage)
	if staged := f.status("", "").Staged; staged == nil || len(staged.Changes) != 1 || staged.Changes[0].Path != "module" {
		t.Errorf("staged: %+v", staged)
	}
	f.wantFile("nested/a", "1\n")
}

func TestLockedIndex(t *testing.T) {
	f := newFixture(t)
	f.write("a", "1\n")
	f.write(".git/index.lock", "")
	f.refuse(f.git.Stage, "Another git process", "a")
	f.remove(".git/index.lock")
	f.do(f.git.Stage, "a")
}

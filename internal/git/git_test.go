package git

import (
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"pastai/internal/protocol"
)

// configuration turns on what would change the output of git.
const configuration = `
[user]
	name = Test
	email = test@example.com
[init]
	defaultBranch = main
[color]
	ui = always
[core]
	pager = false
	quotePath = true
[status]
	short = true
	relativePaths = true
	showUntrackedFiles = no
	renames = false
[diff]
	noprefix = true
	mnemonicPrefix = true
	external = false
	context = 0
	relative = true
	submodule = log
	suppressBlankEmpty = true
	renames = false
	renameLimit = 1
	ignoreSubmodules = all
	orderFile = order
[diff "upper"]
	textconv = tr a-z A-Z <
[commit]
	gpgSign = false
[protocol "file"]
	allow = always
`

type fixture struct {
	t   *testing.T
	git *Git
	dir string
	env []string
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	path, err := exec.LookPath("git")
	if err != nil {
		t.Skip("git is not installed")
	}
	config := filepath.Join(t.TempDir(), "config")
	if err := os.WriteFile(config, []byte(configuration), 0o600); err != nil {
		t.Fatal(err)
	}
	// The last ones would lead git elsewhere.
	env := append(os.Environ(), "GIT_CONFIG_GLOBAL="+config, "GIT_CONFIG_NOSYSTEM=1")
	f := &fixture{t: t, dir: t.TempDir(), env: env, git: New(Config{Path: path, Env: append(env, "GIT_DIR=/nowhere", "GIT_EXTERNAL_DIFF=false")})}
	f.run("init", "-q")
	if err := os.WriteFile(filepath.Join(f.dir, ".git/info/exclude"), []byte("/order\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	f.write("order", "*.txt\n")
	return f
}

func (f *fixture) run(args ...string) string {
	f.t.Helper()
	out, err := f.try(args...)
	if err != nil {
		f.t.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return out
}

func (f *fixture) try(args ...string) (string, error) {
	cmd := exec.Command(f.git.path, args...)
	cmd.Dir, cmd.Env = f.dir, f.env
	out, err := cmd.CombinedOutput()
	return string(out), err
}

func (f *fixture) write(path, text string) {
	f.t.Helper()
	path = filepath.Join(f.dir, path)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		f.t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		f.t.Fatal(err)
	}
}

func (f *fixture) remove(path string) {
	f.t.Helper()
	if err := os.Remove(filepath.Join(f.dir, path)); err != nil {
		f.t.Fatal(err)
	}
}

func (f *fixture) commit(message string) {
	f.t.Helper()
	f.run("add", "-A")
	f.run("commit", "-q", "-m", message)
}

func (f *fixture) status(cwd string, base protocol.GitBase) protocol.GitStatus {
	f.t.Helper()
	status, err := f.git.Status(f.t.Context(), protocol.GitStatusParams{Cwd: filepath.Join(f.dir, cwd), Base: base})
	if err != nil {
		f.t.Fatal(err)
	}
	return status
}

func (f *fixture) diff(cwd, path string, base protocol.GitBase) protocol.GitDiff {
	f.t.Helper()
	diff, err := f.git.Diff(f.t.Context(), protocol.GitDiffParams{Cwd: filepath.Join(f.dir, cwd), Path: path, Base: base})
	if err != nil {
		f.t.Fatal(err)
	}
	return diff
}

func (f *fixture) wantChanges(status protocol.GitStatus, want ...protocol.GitChange) {
	f.t.Helper()
	if !slices.Equal(status.Changes, want) || status.Total != len(want) {
		f.t.Errorf("changes:\n got %+v\nwant %+v", status.Changes, want)
	}
}

func (f *fixture) wantPatch(diff protocol.GitDiff, lines ...string) {
	f.t.Helper()
	if want := strings.Join(lines, "\n"); !strings.Contains(diff.Patch, want) {
		f.t.Errorf("patch does not have\n%s\nbut is\n%s", want, diff.Patch)
	}
}

const (
	added      = protocol.GitChangeKindAdded
	modified   = protocol.GitChangeKindModified
	deleted    = protocol.GitChangeKindDeleted
	renamed    = protocol.GitChangeKindRenamed
	untracked  = protocol.GitChangeKindUntracked
	conflicted = protocol.GitChangeKindConflicted
)

func TestOutsideOfRepository(t *testing.T) {
	f := newFixture(t)
	dir := t.TempDir()
	if status, err := f.git.Status(t.Context(), protocol.GitStatusParams{Cwd: dir}); err != nil || status.Repository {
		t.Errorf("status: %+v, %v", status, err)
	}
	if diff, err := f.git.Diff(t.Context(), protocol.GitDiffParams{Cwd: dir, Path: "a"}); err != nil || diff.Repository {
		t.Errorf("diff: %+v, %v", diff, err)
	}
	if _, repository, err := f.git.Files(t.Context(), dir); err != nil || repository {
		t.Errorf("files: %v, %v", repository, err)
	}
	if _, err := f.git.Status(t.Context(), protocol.GitStatusParams{Cwd: filepath.Join(dir, "gone")}); err == nil {
		t.Error("no error for a directory that does not exist")
	}
}

func TestWithoutCommits(t *testing.T) {
	f := newFixture(t)
	f.write("staged", "1\n2\n")
	f.run("add", "staged")
	f.write("new", "1")
	status := f.status("", protocol.GitBaseBranch)
	f.wantChanges(status, protocol.GitChange{Path: "new", Kind: untracked, Added: 1}, protocol.GitChange{Path: "staged", Kind: added, Added: 2})
	if status.Branch != "main" || status.Commit != "" || status.Base != protocol.GitBaseHead || status.DefaultBranch != "" {
		t.Errorf("status: %+v", status)
	}
	f.wantPatch(f.diff("", "staged", ""), "+1", "+2")
	f.wantPatch(f.diff("", "new", ""), "+1", `\ No newline at end of file`)
}

func TestChanges(t *testing.T) {
	f := newFixture(t)
	body := strings.Repeat("line\n", 20)
	odd := "ä \"q\"\t:(glob)*.txt"
	f.write("old name", body)
	f.write("gone", "1\n")
	f.write("untracked again", "1\n")
	f.write(odd, "1\n\n3\n")
	f.write("sub/inner", "1\n")
	f.write("binary", "\x00\x01")
	f.write("same", "1\n")
	f.write(".gitattributes", "*.up diff=upper\n")
	f.write("text.up", "abc\n")
	f.commit("first")
	f.run("mv", "old name", "new name")
	f.remove("gone")
	f.run("rm", "-q", "--cached", "untracked again")
	f.write(odd, "1\n\n4\n")
	f.write("sub/inner", "2\n")
	f.write("sub/new", "1\n2\n")
	f.write("binary", "\x00\x02")
	f.write("text.up", "abd\n")
	f.write("new binary", "\x00")
	// Staged and undone: nothing changed in the end.
	f.write("same", "2\n")
	f.run("add", "same")
	f.write("same", "1\n")

	want := []protocol.GitChange{
		{Path: "binary", Kind: modified, Binary: true},
		{Path: "gone", Kind: deleted, Removed: 1},
		{Path: "new binary", Kind: untracked, Binary: true},
		{Path: "new name", OldPath: "old name", Kind: renamed},
		{Path: "sub/inner", Kind: modified, Added: 1, Removed: 1},
		{Path: "sub/new", Kind: untracked, Added: 2},
		{Path: "text.up", Kind: modified, Added: 1, Removed: 1},
		{Path: "untracked again", Kind: untracked, Added: 1},
		{Path: odd, Kind: modified, Added: 1, Removed: 1},
	}
	f.wantChanges(f.status("", ""), want...)
	inner := f.status("sub", "")
	f.wantChanges(inner, want...)
	if inner.Prefix != "sub/" || inner.Root != f.dir {
		t.Errorf("root %q, prefix %q", inner.Root, inner.Prefix)
	}

	f.wantPatch(f.diff("", odd, ""), "@@ -1,3 +1,3 @@", " 1", " ", "-3", "+4")
	f.wantPatch(f.diff("sub", "inner", ""), "-1", "+2")
	f.wantPatch(f.diff("sub", "../gone", ""), "-1")
	f.wantPatch(f.diff("sub", filepath.Join(f.dir, "sub/new"), ""), "+1", "+2")
	f.wantPatch(f.diff("", "text.up", ""), "-abc", "+abd")
	if diff := f.diff("", "new name", ""); diff.OldPath != "old name" || strings.Contains(diff.Patch, "+line") {
		t.Errorf("renamed: %+v", diff)
	}
	for _, path := range []string{"binary", "new binary"} {
		if diff := f.diff("", path, ""); !diff.Binary || diff.Patch != "" {
			t.Errorf("%s: %+v", path, diff)
		}
	}
	if diff := f.diff("", "same", ""); diff.Patch != "" {
		t.Errorf("same: %+v", diff)
	}
	if _, err := f.git.Diff(t.Context(), protocol.GitDiffParams{Cwd: f.dir, Path: "sub"}); err == nil {
		t.Error("no error for a directory")
	}
}

// Reading must not write: git refreshes its index when it may.
func TestIndexStays(t *testing.T) {
	f := newFixture(t)
	f.write("a", "1\n")
	f.commit("first")
	index := filepath.Join(f.dir, ".git/index")
	before, _ := os.ReadFile(index)
	f.write("a", "1\n")
	f.wantChanges(f.status("", ""))
	f.diff("", "a", "")
	if after, _ := os.ReadFile(index); !slices.Equal(before, after) {
		t.Error("the index was written")
	}
}

func TestDefaultBranch(t *testing.T) {
	f := newFixture(t)
	f.write("a", "1\n")
	f.commit("first")
	if status := f.status("", protocol.GitBaseBranch); status.DefaultBranch != "" || status.Base != protocol.GitBaseHead {
		t.Errorf("on the default branch: %+v", status)
	}
	f.run("checkout", "-q", "-b", "topic")
	f.write("b", "1\n")
	f.commit("second")
	f.write("c", "1\n")
	f.run("checkout", "-q", "main")
	f.write("main only", "1\n")
	f.run("add", "main only")
	f.run("commit", "-q", "-m", "third")
	f.run("checkout", "-q", "topic")

	uncommitted := f.status("", "")
	f.wantChanges(uncommitted, protocol.GitChange{Path: "c", Kind: untracked, Added: 1})
	if uncommitted.DefaultBranch != "main" {
		t.Errorf("default branch %q", uncommitted.DefaultBranch)
	}
	f.wantChanges(f.status("", protocol.GitBaseBranch),
		protocol.GitChange{Path: "b", Kind: added, Added: 1}, protocol.GitChange{Path: "c", Kind: untracked, Added: 1})
	f.wantPatch(f.diff("", "b", protocol.GitBaseBranch), "+1")
	if diff := f.diff("", "b", ""); diff.Patch != "" {
		t.Errorf("b against the head: %+v", diff)
	}

	f.run("checkout", "-q", "--orphan", "unrelated")
	f.run("commit", "-q", "-m", "other")
	if status := f.status("", protocol.GitBaseBranch); status.DefaultBranch != "" {
		t.Errorf("unrelated branch: %+v", status)
	}
}

func TestUpstreamAndDetachedHead(t *testing.T) {
	f := newFixture(t)
	f.write("a", "1\n")
	f.commit("first")
	clone := &fixture{t: t, git: f.git, env: f.env, dir: filepath.Join(t.TempDir(), "clone")}
	f.run("clone", "-q", f.dir, clone.dir)
	clone.write(".git/info/exclude", "/order\n")
	clone.write("order", "")
	f.write("a", "2\n")
	f.commit("theirs")
	clone.write("b", "1\n")
	clone.commit("ours 1")
	clone.write("b", "2\n")
	clone.commit("ours 2")
	clone.run("fetch", "-q")
	status := clone.status("", protocol.GitBaseBranch)
	if status.Upstream != "origin/main" || status.Ahead != 2 || status.Behind != 1 || status.DefaultBranch != "main" {
		t.Errorf("status: %+v", status)
	}
	// What was not pushed.
	clone.wantChanges(status, protocol.GitChange{Path: "b", Kind: added, Added: 1})
	clone.run("checkout", "-q", "--detach")
	if status := clone.status("", ""); status.Branch != "" || status.Commit == "" {
		t.Errorf("detached: %+v", status)
	}
}

func TestConflict(t *testing.T) {
	f := newFixture(t)
	f.write("a", "1\n")
	f.write("b", "1\n")
	f.commit("first")
	f.run("checkout", "-q", "-b", "topic")
	f.write("a", "2\n")
	f.write("b", "2\n")
	f.commit("ours")
	f.run("checkout", "-q", "main")
	f.write("a", "3\n")
	f.run("rm", "-q", "b")
	f.run("add", "a")
	f.run("commit", "-q", "-m", "theirs")
	if _, err := f.try("merge", "topic"); err == nil {
		t.Fatal("no conflict")
	}
	changes := f.status("", "").Changes
	if len(changes) != 2 || changes[0].Kind != conflicted || changes[1].Kind != conflicted {
		t.Errorf("changes: %+v", changes)
	}
	f.wantPatch(f.diff("", "a", ""), "+<<<<<<< HEAD", " 3", "+=======", "+2")
	files, _, err := f.git.Files(t.Context(), f.dir)
	if err != nil || !slices.Equal(files, []string{"a", "b"}) {
		t.Errorf("files: %q, %v", files, err)
	}
}

func TestSubmodule(t *testing.T) {
	inner := newFixture(t)
	inner.write("a", "1\n")
	inner.commit("first")
	f := newFixture(t)
	f.run("submodule", "--quiet", "add", inner.dir, "module")
	f.commit("first")
	f.run("init", "-q", "nested")
	f.write("nested/a", "1\n")
	module := &fixture{t: t, git: f.git, env: f.env, dir: filepath.Join(f.dir, "module")}
	module.write("a", "2\n")
	f.write("nested/order", "")
	module.write("order", "")
	module.commit("second")

	status := f.status("", "")
	f.wantChanges(status,
		protocol.GitChange{Path: "module", Kind: modified, Added: 1, Removed: 1, Repository: true},
		protocol.GitChange{Path: "nested", Kind: untracked, Repository: true})
	f.wantPatch(f.diff("", "module", ""), "-Subproject commit ")
	if diff := f.diff("", "nested", ""); !diff.Nested {
		t.Errorf("nested: %+v", diff)
	}
}

func TestDiffBelongsToRepositoryOfFile(t *testing.T) {
	inner := newFixture(t)
	inner.write("sub/a", "1\n")
	inner.commit("first")
	f := newFixture(t)
	f.run("submodule", "--quiet", "add", inner.dir, "module")
	f.commit("first")
	f.write("module/sub/a", "2\n")
	f.wantPatch(f.diff("", "module/sub/a", ""), "-1", "+2")
	if err := os.RemoveAll(filepath.Join(f.dir, "module/sub")); err != nil {
		t.Fatal(err)
	}
	f.wantPatch(f.diff("", "module/sub/a", ""), "-1")
	// From a directory that is in no repository.
	outside := t.TempDir()
	diff, err := f.git.Diff(t.Context(), protocol.GitDiffParams{Cwd: outside, Path: filepath.Join(f.dir, "module/sub/a")})
	if err != nil {
		t.Fatal(err)
	}
	f.wantPatch(diff, "-1")
}

func TestManyRenames(t *testing.T) {
	f := newFixture(t)
	for _, name := range []string{"a", "b", "c"} {
		f.write(name, strings.Repeat(name+" line\n", 20))
	}
	f.commit("first")
	for _, name := range []string{"a", "b", "c"} {
		f.run("mv", name, "new "+name)
		// Exact renames have no limit.
		f.write("new "+name, strings.Repeat(name+" line\n", 20)+"more\n")
	}
	for _, change := range f.status("", "").Changes {
		if change.Kind != renamed {
			t.Errorf("%+v", change)
		}
	}
}

func TestLinks(t *testing.T) {
	f := newFixture(t)
	f.write("sub/a", "1\n")
	f.commit("first")
	f.write("sub/a", "2\n")
	if err := os.Symlink("sub/a", filepath.Join(f.dir, "link")); err != nil {
		t.Fatal(err)
	}
	f.wantChanges(f.status("", ""), protocol.GitChange{Path: "link", Kind: untracked, Added: 1}, protocol.GitChange{Path: "sub/a", Kind: modified, Added: 1, Removed: 1})
	f.wantPatch(f.diff("", "link", ""), "+sub/a")
	// A directory reached through a link belongs to the repository too.
	outer := filepath.Join(t.TempDir(), "outer")
	if err := os.Symlink(filepath.Join(f.dir, "sub"), outer); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"a", filepath.Join(outer, "a")} {
		diff, err := f.git.Diff(t.Context(), protocol.GitDiffParams{Cwd: outer, Path: path})
		if err != nil {
			t.Fatal(err)
		}
		f.wantPatch(diff, "-1", "+2")
	}
}

func TestLargePatchIsCut(t *testing.T) {
	f := newFixture(t)
	f.write("large", strings.Repeat("0123456789\n", maxPatch/10))
	diff := f.diff("", "large", "")
	if !diff.Truncated || len(diff.Patch) > maxPatch || !strings.HasSuffix(diff.Patch, "+0123456789\n") {
		t.Errorf("truncated %v, %d bytes", diff.Truncated, len(diff.Patch))
	}
}

func TestIgnored(t *testing.T) {
	f := newFixture(t)
	f.write(".gitignore", "*.log\nout/\n")
	f.write("a.log", "")
	f.write("out/b", "")
	f.write(":odd ä.log", "")
	f.write("kept", "")
	ignored := f.git.Ignored(t.Context(), f.dir, []string{"a.log", "out", ":odd ä.log", "kept"})
	if len(ignored) != 3 || ignored["kept"] {
		t.Errorf("ignored: %v", ignored)
	}
	if inside := f.git.Ignored(t.Context(), filepath.Join(f.dir, "out"), []string{"b"}); !inside["b"] {
		t.Errorf("inside of an ignored directory: %v", inside)
	}
	files, _, err := f.git.Files(t.Context(), f.dir)
	if err != nil || !slices.Equal(files, []string{".gitignore", "kept"}) {
		t.Errorf("files: %q, %v", files, err)
	}
}

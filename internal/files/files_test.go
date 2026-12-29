package files

import (
	"errors"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"syscall"
	"testing"

	"golang.org/x/sys/unix"

	"pastai/internal/git"
	"pastai/internal/protocol"
)

func newFiles(t *testing.T) (*Files, string) {
	t.Helper()
	path, err := exec.LookPath("git")
	if err != nil {
		t.Skip("git is not installed")
	}
	return New(Config{Git: git.New(git.Config{Path: path, Env: os.Environ()})}), t.TempDir()
}

func put(t *testing.T, path, text string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
}

func wantFile(t *testing.T, path, want string) {
	t.Helper()
	if got, err := os.ReadFile(path); err != nil || string(got) != want {
		t.Errorf("%s: %q, %v; want %q", path, got, err, want)
	}
}

func codeOf(err error) protocol.ErrorCode {
	if e := new(protocol.Error); errors.As(err, &e) {
		return e.Code
	}
	return ""
}

func (f *Files) mustRead(t *testing.T, cwd, path string) protocol.FileContent {
	t.Helper()
	content, err := f.Read(protocol.FileReadParams{Cwd: cwd, Path: path})
	if err != nil {
		t.Fatal(err)
	}
	return content
}

func TestList(t *testing.T) {
	f, dir := newFiles(t)
	if out, err := exec.Command("git", "init", "-q", dir).CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	put(t, filepath.Join(dir, ".gitignore"), "ignored\n")
	put(t, filepath.Join(dir, "ignored"), "")
	put(t, filepath.Join(dir, "B"), "")
	put(t, filepath.Join(dir, "a"), "")
	put(t, filepath.Join(dir, "z/inner"), "")
	for name, target := range map[string]string{"broken": "nowhere", "to dir": "z", "to file": "a"} {
		if err := os.Symlink(target, filepath.Join(dir, name)); err != nil {
			t.Fatal(err)
		}
	}
	result, err := f.List(t.Context(), protocol.FileParams{Cwd: dir})
	want := []protocol.FileEntry{
		{Name: "to dir", Kind: protocol.FileKindDirectory, Symlink: true},
		{Name: "z", Kind: protocol.FileKindDirectory},
		{Name: ".gitignore", Kind: protocol.FileKindFile},
		{Name: "a", Kind: protocol.FileKindFile},
		{Name: "B", Kind: protocol.FileKindFile},
		{Name: "broken", Kind: protocol.FileKindOther, Symlink: true},
		{Name: "ignored", Kind: protocol.FileKindFile, Ignored: true},
		{Name: "to file", Kind: protocol.FileKindFile, Symlink: true},
	}
	if err != nil || !slices.Equal(result.Entries, want) {
		t.Errorf("list: %+v, %v", result.Entries, err)
	}
	result, err = f.List(t.Context(), protocol.FileParams{Cwd: dir, Path: "to dir"})
	if err != nil || len(result.Entries) != 1 || result.Entries[0].Name != "inner" {
		t.Errorf("list of a link: %+v, %v", result.Entries, err)
	}
	if _, err := f.List(t.Context(), protocol.FileParams{Cwd: dir, Path: "gone"}); codeOf(err) != protocol.ErrorCodeNotFound {
		t.Errorf("list of a missing directory: %v", err)
	}
}

func TestSearch(t *testing.T) {
	for _, repository := range []bool{true, false} {
		f, dir := newFiles(t)
		if repository {
			if out, err := exec.Command("git", "init", "-q", dir).CombinedOutput(); err != nil {
				t.Fatalf("%v: %s", err, out)
			}
			put(t, filepath.Join(dir, ".gitignore"), "node_modules\n")
		}
		for _, path := range []string{"src/server/conn.go", "src/server/server.go", "web/connect/index.ts", "Ünï/näme.txt", "node_modules/conn.go"} {
			put(t, filepath.Join(dir, path), "")
		}
		for query, want := range map[string][]string{
			"conn":       {"src/server/conn.go", "web/connect/index.ts"},
			"SERVER con": {"src/server/conn.go"},
			"srvrsrvr":   {"src/server/server.go"},
			"näm":        {"Ünï/näme.txt"},
			"nothing":    {},
		} {
			result, err := f.Search(t.Context(), protocol.FileSearchParams{Cwd: dir, Query: query})
			if err != nil || !slices.Equal(result.Paths, want) {
				t.Errorf("repository %v, %q: %q, %v; want %q", repository, query, result.Paths, err, want)
			}
		}
	}
}

func TestReadKinds(t *testing.T) {
	f, dir := newFiles(t)
	read := func(text string) protocol.FileContent {
		put(t, filepath.Join(dir, "file"), text)
		return f.mustRead(t, dir, "file")
	}
	if c := read(""); c.Kind != protocol.ContentKindText || c.ReadOnly != "" || c.Revision == "" {
		t.Errorf("empty: %+v", c)
	}
	if c := read("a\xffb"); c.Kind != protocol.ContentKindText || c.ReadOnly != protocol.ReadOnlyEncoding || c.Text != "a\uFFFDb" {
		t.Errorf("not UTF-8: %+v", c)
	}
	if c := read("a\x00b"); c.Kind != protocol.ContentKindBinary {
		t.Errorf("binary: %+v", c)
	}
	if c := read("\x89PNG\r\n\x1a\n"); c.Kind != protocol.ContentKindImage || c.Revision == "" {
		t.Errorf("image: %+v", c)
	}
	if data, mime, err := f.Image(protocol.FileParams{Cwd: dir, Path: "file"}); err != nil || mime != "image/png" || len(data) != 8 {
		t.Errorf("image: %q, %s, %v", data, mime, err)
	}
	if c := read(strings.Repeat("a", protocol.MaxEditable)); c.ReadOnly != "" {
		t.Errorf("largest editable: %s", c.ReadOnly)
	}
	if c := read(strings.Repeat("a", protocol.MaxEditable+1)); c.ReadOnly != protocol.ReadOnlySize || len(c.Text) != protocol.MaxEditable+1 {
		t.Errorf("view-only: %s, %d", c.ReadOnly, len(c.Text))
	}
	if c := read(strings.Repeat("a", protocol.MaxText+1)); c.Kind != protocol.ContentKindLarge || c.Text != "" {
		t.Errorf("too large: %s, %d", c.Kind, len(c.Text))
	}
	c := read("text")
	again, err := f.Read(protocol.FileReadParams{Cwd: dir, Path: "file", Known: c.Revision})
	if err != nil || !again.Unchanged || again.Text != "" {
		t.Errorf("known: %+v, %v", again, err)
	}
	if _, err := f.Read(protocol.FileReadParams{Cwd: dir, Path: "."}); codeOf(err) != protocol.ErrorCodeBadRequest {
		t.Errorf("directory: %v", err)
	}
	if _, err := f.Read(protocol.FileReadParams{Cwd: dir, Path: "file/inner"}); codeOf(err) != protocol.ErrorCodeNotFound {
		t.Errorf("below a file: %v", err)
	}
}

func TestWriteConflicts(t *testing.T) {
	f, dir := newFiles(t)
	path := filepath.Join(dir, "file")
	put(t, path, "one\n")
	params := protocol.FileWriteParams{Cwd: dir, Path: "file", Text: "mine\n", Revision: f.mustRead(t, dir, "file").Revision}
	put(t, path, "theirs\n")
	if _, err := f.Write(params); codeOf(err) != protocol.ErrorCodeFileChanged {
		t.Errorf("changed file: %v", err)
	}
	wantFile(t, path, "theirs\n")
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if _, err := f.Write(params); codeOf(err) != protocol.ErrorCodeFileChanged {
		t.Errorf("deleted file: %v", err)
	}
	if _, err := os.Stat(path); err == nil {
		t.Error("the deleted file is back")
	}
	params.Overwrite = true
	written, err := f.Write(params)
	if err != nil {
		t.Fatal(err)
	}
	wantFile(t, path, "mine\n")
	if c := f.mustRead(t, dir, "file"); c.Revision != written.Revision || c.Size != written.Size {
		t.Errorf("read %+v after %+v", c, written)
	}
	put(t, path, "theirs\n")
	if _, err := f.Write(params); err != nil {
		t.Error(err)
	}
	wantFile(t, path, "mine\n")
	if entries, _ := os.ReadDir(dir); len(entries) != 1 {
		t.Errorf("left behind: %v", entries)
	}
}

func TestWriteNoticesLateChange(t *testing.T) {
	f, dir := newFiles(t)
	path := filepath.Join(dir, "file")
	for _, inPlace := range []bool{false, true} {
		put(t, path, "one\n")
		if inPlace {
			if err := os.Link(path, filepath.Join(dir, "other")); err != nil {
				t.Fatal(err)
			}
		}
		params := protocol.FileWriteParams{Cwd: dir, Path: "file", Text: "mine\n", Revision: f.mustRead(t, dir, "file").Revision}
		// An agent writes after the first check.
		f.preparing = func() { put(t, path, "theirs\n") }
		if _, err := f.Write(params); codeOf(err) != protocol.ErrorCodeFileChanged {
			t.Errorf("in place %v: %v", inPlace, err)
		}
		wantFile(t, path, "theirs\n")
	}
}

// A limit of the process stands for a full disk: both cut off what is written.
func TestFailedWriteKeepsFile(t *testing.T) {
	f, dir := newFiles(t)
	path := filepath.Join(dir, "file")
	old := strings.Repeat("old\n", 1000)
	put(t, path, old)
	params := protocol.FileWriteParams{Cwd: dir, Path: "file", Text: strings.Repeat("new\n", 1<<19), Revision: f.mustRead(t, dir, "file").Revision}
	signal.Ignore(syscall.SIGXFSZ)
	defer signal.Reset(syscall.SIGXFSZ)
	var before syscall.Rlimit
	if err := syscall.Getrlimit(syscall.RLIMIT_FSIZE, &before); err != nil {
		t.Fatal(err)
	}
	for _, inPlace := range []bool{false, true} {
		if inPlace {
			if err := os.Link(path, filepath.Join(dir, "other")); err != nil {
				t.Fatal(err)
			}
		}
		limit := before
		limit.Cur = 1 << 20
		if err := syscall.Setrlimit(syscall.RLIMIT_FSIZE, &limit); err != nil {
			t.Fatal(err)
		}
		_, err := f.Write(params)
		if err := syscall.Setrlimit(syscall.RLIMIT_FSIZE, &before); err != nil {
			t.Fatal(err)
		}
		if err == nil {
			t.Errorf("in place %v: no error", inPlace)
		}
		wantFile(t, path, old)
	}
}

func TestWriteKeepsAttributes(t *testing.T) {
	rules := []string{""}
	if runtime.GOOS == "darwin" {
		// The second one forbids to replace the file.
		rules = []string{"everyone allow read", "everyone deny delete"}
	}
	for _, rule := range rules {
		f, dir := newFiles(t)
		path := filepath.Join(dir, "file")
		put(t, path, "1\n")
		if err := unix.Setxattr(path, "user.pastai", []byte("kept"), 0); errors.Is(err, unix.ENOTSUP) {
			t.Skip("the file system has no extended attributes")
		} else if err != nil {
			t.Fatal(err)
		}
		if rule != "" {
			if out, err := exec.Command("/bin/chmod", "+a", rule, path).CombinedOutput(); err != nil {
				t.Fatalf("%v: %s", err, out)
			}
			t.Cleanup(func() { _ = exec.Command("/bin/chmod", "-N", path).Run() })
		}
		params := protocol.FileWriteParams{Cwd: dir, Path: "file", Text: "2\n", Revision: f.mustRead(t, dir, "file").Revision}
		if _, err := f.Write(params); err != nil {
			t.Fatal(err)
		}
		wantFile(t, path, "2\n")
		value := make([]byte, 16)
		if n, err := unix.Getxattr(path, "user.pastai", value); err != nil || string(value[:n]) != "kept" {
			t.Errorf("attribute: %q, %v", value[:max(n, 0)], err)
		}
		if rule != "" {
			if out, _ := exec.Command("/bin/ls", "-le", path).Output(); !strings.Contains(string(out), rule) {
				t.Errorf("access control list: %s", out)
			}
		}
		if entries, _ := os.ReadDir(dir); len(entries) != 1 {
			t.Errorf("left behind: %v", entries)
		}
	}
}

func TestWriteKeepsLineEnds(t *testing.T) {
	f, dir := newFiles(t)
	for name, test := range map[string]struct{ disk, shown, edited, want string }{
		"LF":                 {"a\nb\n", "a\nb\n", "a\nc\n", "a\nc\n"},
		"CRLF":               {"a\r\nb\r\n", "a\nb\n", "a\nc\n", "a\r\nc\r\n"},
		"CRLF, no last one":  {"a\r\nb", "a\nb", "a\nc", "a\r\nc"},
		"no last one":        {"a\nb", "a\nb", "a\nc", "a\nc"},
		"mixed":              {"a\r\nb\nc", "a\r\nb\nc", "a\r\nb\nd", "a\r\nb\nd"},
		"byte order mark":    {"\uFEFFa\n", "\uFEFFa\n", "\uFEFFb\n", "\uFEFFb\n"},
		"emptied, then more": {"a\r\n", "a\n", "", ""},
	} {
		put(t, filepath.Join(dir, "file"), test.disk)
		c := f.mustRead(t, dir, "file")
		if c.Text != test.shown {
			t.Errorf("%s: read %q", name, c.Text)
		}
		params := protocol.FileWriteParams{Cwd: dir, Path: "file", Text: test.edited, Revision: c.Revision, CRLF: c.CRLF}
		if _, err := f.Write(params); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		wantFile(t, filepath.Join(dir, "file"), test.want)
	}
}

func TestWriteKeepsFile(t *testing.T) {
	f, dir := newFiles(t)
	real := filepath.Join(dir, "real/script")
	put(t, real, "1\n")
	if err := os.Chmod(real, 0o751); err != nil {
		t.Fatal(err)
	}
	link, other := filepath.Join(dir, "link"), filepath.Join(dir, "other")
	if err := os.Symlink("real/script", link); err != nil {
		t.Fatal(err)
	}
	write := func(path, text string) error {
		c := f.mustRead(t, dir, path)
		_, err := f.Write(protocol.FileWriteParams{Cwd: dir, Path: path, Text: text, Revision: c.Revision})
		return err
	}
	if err := write("link", "2\n"); err != nil {
		t.Fatal(err)
	}
	wantFile(t, real, "2\n")
	if info, err := os.Lstat(link); err != nil || info.Mode()&os.ModeSymlink == 0 {
		t.Errorf("the link is gone: %v, %v", info, err)
	}
	if info, err := os.Stat(real); err != nil || info.Mode().Perm() != 0o751 {
		t.Errorf("mode: %v, %v", info, err)
	}
	// Both names keep the same content.
	if err := os.Link(real, other); err != nil {
		t.Fatal(err)
	}
	if err := write("real/script", "3\n"); err != nil {
		t.Fatal(err)
	}
	wantFile(t, other, "3\n")

	if os.Geteuid() == 0 {
		t.Skip("root may write everything")
	}
	// No new file can be made in the directory, but the file can be written.
	if err := os.Remove(other); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(filepath.Dir(real), 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(filepath.Dir(real), 0o700) })
	if err := write("real/script", "4"); err != nil {
		t.Fatal(err)
	}
	wantFile(t, real, "4")
	if err := os.Chmod(filepath.Dir(real), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(real, 0o400); err != nil {
		t.Fatal(err)
	}
	if c := f.mustRead(t, dir, "real/script"); c.ReadOnly != protocol.ReadOnlyPermission {
		t.Errorf("read-only file: %+v", c)
	}
	if err := write("real/script", "5"); codeOf(err) != protocol.ErrorCodeBadRequest {
		t.Errorf("write of a read-only file: %v", err)
	}
	wantFile(t, real, "4")
}

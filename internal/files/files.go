// Package files lists, finds, reads and writes files for the web app.
package files

import (
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
	"unicode/utf8"

	"golang.org/x/sys/unix"

	"pastai/internal/git"
	"pastai/internal/protocol"
)

const (
	// maxEntries bounds one directory level.
	maxEntries = 5000
	// sniffed is how much of a file decides whether it is binary, as in git.
	sniffed = 8000
)

type Config struct {
	Git *git.Git
}

type Files struct {
	git *git.Git

	// writing keeps two writes from both passing the check of the revision.
	writing sync.Mutex
	// preparing runs before the last check of a write, in tests.
	preparing func()

	mu      sync.Mutex
	listed  listing
	changes changes
}

func New(cfg Config) *Files { return &Files{git: cfg.Git} }

func badRequest(message string) error {
	return &protocol.Error{Code: protocol.ErrorCodeBadRequest, Message: message}
}

func changed(message string) error {
	return &protocol.Error{Code: protocol.ErrorCodeFileChanged, Message: message}
}

// failed turns an error of the file system into one the user can act on.
func failed(err error) error {
	reason := err
	if e := new(fs.PathError); errors.As(err, &e) {
		reason = e.Err
	}
	switch {
	case errors.Is(err, fs.ErrNotExist), errors.Is(err, syscall.ENOTDIR):
		return &protocol.Error{Code: protocol.ErrorCodeNotFound, Message: "This file or directory does not exist"}
	case errors.Is(err, fs.ErrPermission):
		return badRequest("The daemon is not allowed to access it: permission denied")
	default:
		return badRequest("Could not access it: " + reason.Error())
	}
}

// resolve returns the absolute path that a request names.
func resolve(cwd, path string) (string, error) {
	if filepath.IsAbs(path) {
		return filepath.Clean(path), nil
	}
	if !filepath.IsAbs(cwd) {
		return "", badRequest("The directory must be an absolute path")
	}
	return filepath.Join(cwd, path), nil
}

// List returns one level of a directory. The .git of a repository is left out.
func (f *Files) List(ctx context.Context, p protocol.FileParams) (protocol.FileListResult, error) {
	result := protocol.FileListResult{Entries: []protocol.FileEntry{}}
	dir, err := resolve(p.Cwd, p.Path)
	if err != nil {
		return result, err
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return result, failed(err)
	}
	for _, entry := range entries {
		if entry.Name() == ".git" {
			continue
		}
		listed := protocol.FileEntry{Name: entry.Name(), Kind: kindOf(entry.Type())}
		if entry.Type()&fs.ModeSymlink != 0 {
			listed.Symlink = true
			if info, err := os.Stat(filepath.Join(dir, entry.Name())); err == nil {
				listed.Kind = kindOf(info.Mode())
			}
		}
		result.Entries = append(result.Entries, listed)
	}
	slices.SortStableFunc(result.Entries, func(a, b protocol.FileEntry) int {
		if first, second := a.Kind == protocol.FileKindDirectory, b.Kind == protocol.FileKindDirectory; first != second {
			if first {
				return -1
			}
			return 1
		}
		return cmp.Or(strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name)), strings.Compare(a.Name, b.Name))
	})
	if len(result.Entries) > maxEntries {
		result.Entries, result.Truncated = result.Entries[:maxEntries], true
	}
	names := make([]string, len(result.Entries))
	for i, entry := range result.Entries {
		names[i] = entry.Name
	}
	ignored := f.git.Ignored(ctx, dir, names)
	for i := range result.Entries {
		result.Entries[i].Ignored = ignored[result.Entries[i].Name]
	}
	return result, nil
}

func kindOf(mode fs.FileMode) protocol.FileKind {
	switch {
	case mode.IsDir():
		return protocol.FileKindDirectory
	case mode.IsRegular():
		return protocol.FileKindFile
	default:
		return protocol.FileKindOther
	}
}

// open reads a regular file of up to limit bytes; data is nil when it is larger.
func open(path string, limit int64) (data []byte, info fs.FileInfo, err error) {
	// Before opening: a pipe would block.
	info, err = os.Stat(path)
	if err != nil {
		return nil, nil, failed(err)
	}
	if info.IsDir() {
		return nil, nil, badRequest("This is a directory")
	}
	if !info.Mode().IsRegular() {
		return nil, nil, badRequest("This is not a regular file")
	}
	if info.Size() > limit {
		return nil, info, nil
	}
	data, err = os.ReadFile(path)
	if err != nil {
		return nil, nil, failed(err)
	}
	if data == nil {
		data = []byte{}
	}
	return data, info, nil
}

func revision(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:16])
}

func imageType(data []byte) string {
	if mime := http.DetectContentType(data); strings.HasPrefix(mime, "image/") {
		return mime
	}
	return ""
}

// hasCRLF tells whether every line ends with CR LF. A file with both kinds of
// line ends is shown and saved as it is.
func hasCRLF(data []byte) bool {
	pairs := bytes.Count(data, []byte("\r\n"))
	return pairs > 0 && pairs == bytes.Count(data, []byte("\n"))
}

// Read returns the text of a file, or what else it is.
func (f *Files) Read(p protocol.FileReadParams) (protocol.FileContent, error) {
	path, err := resolve(p.Cwd, p.Path)
	if err != nil {
		return protocol.FileContent{}, err
	}
	data, info, err := open(path, protocol.MaxUpload)
	if err != nil {
		return protocol.FileContent{}, err
	}
	content := protocol.FileContent{Kind: protocol.ContentKindLarge, Size: info.Size()}
	if data == nil {
		return content, nil
	}
	content.Size = int64(len(data))
	switch {
	case imageType(data) != "":
		content.Kind = protocol.ContentKindImage
	case bytes.IndexByte(data[:min(len(data), sniffed)], 0) >= 0:
		content.Kind = protocol.ContentKindBinary
		return content, nil
	case len(data) > protocol.MaxText:
		return content, nil
	default:
		content.Kind = protocol.ContentKindText
	}
	content.Revision = revision(data)
	content.Unchanged = content.Revision == p.Known
	if content.Kind == protocol.ContentKindImage {
		return content, nil
	}
	content.CRLF = hasCRLF(data)
	switch {
	case !utf8.Valid(data):
		content.ReadOnly = protocol.ReadOnlyEncoding
	case len(data) > protocol.MaxEditable:
		content.ReadOnly = protocol.ReadOnlySize
	case !writable(path):
		content.ReadOnly = protocol.ReadOnlyPermission
	}
	if !content.Unchanged {
		if content.CRLF {
			data = bytes.ReplaceAll(data, []byte("\r\n"), []byte("\n"))
		}
		content.Text = strings.ToValidUTF8(string(data), "\uFFFD")
	}
	return content, nil
}

// writable asks without opening the file, which would wake those who watch it.
func writable(path string) bool { return unix.Access(path, unix.W_OK) == nil }

// Image returns the bytes and type of an image file.
func (f *Files) Image(p protocol.FileParams) ([]byte, string, error) {
	path, err := resolve(p.Cwd, p.Path)
	if err != nil {
		return nil, "", err
	}
	data, _, err := open(path, protocol.MaxUpload)
	if err != nil {
		return nil, "", err
	}
	mime := imageType(data)
	if mime == "" {
		return nil, "", changed("The file is no longer an image")
	}
	return data, mime, nil
}

// unchanged fails when a file does not have the content of a revision.
func unchanged(path, known string) error {
	data, _, err := open(path, protocol.MaxUpload)
	if failure := new(protocol.Error); errors.As(err, &failure) && failure.Code == protocol.ErrorCodeNotFound {
		return changed("The file was deleted meanwhile")
	}
	if err != nil {
		return err
	}
	if data == nil || revision(data) != known {
		return changed("The file changed on disk meanwhile")
	}
	return nil
}

// Write replaces the text of a file, unless it is not the one the text is based on.
func (f *Files) Write(p protocol.FileWriteParams) (protocol.FileWriteResult, error) {
	var result protocol.FileWriteResult
	path, err := resolve(p.Cwd, p.Path)
	if err != nil {
		return result, err
	}
	f.writing.Lock()
	defer f.writing.Unlock()
	current, info, err := open(path, protocol.MaxUpload)
	gone := false
	if failure := new(protocol.Error); errors.As(err, &failure) && failure.Code == protocol.ErrorCodeNotFound {
		gone = true
	} else if err != nil {
		return result, err
	}
	check := func() error { return nil }
	if !p.Overwrite {
		if gone {
			return result, changed("The file was deleted meanwhile")
		}
		if !utf8.Valid(current) {
			return result, badRequest("The file is not UTF-8 text and cannot be edited")
		}
		check = func() error { return unchanged(path, p.Revision) }
	}
	if err := check(); err != nil {
		return result, err
	}
	text := strings.ReplaceAll(p.Text, "\r\n", "\n")
	if p.CRLF || hasCRLF(current) {
		text = strings.ReplaceAll(text, "\n", "\r\n")
	} else {
		// Line ends that are mixed on purpose, or not, stay as they are.
		text = p.Text
	}
	data := []byte(text)
	if gone {
		err = os.WriteFile(path, data, 0o666)
	} else {
		if f.preparing != nil {
			before := check
			check = func() error { f.preparing(); return before() }
		}
		err = save(path, data, info, check)
	}
	if failure := new(protocol.Error); errors.As(err, &failure) {
		return result, failure
	}
	if err != nil {
		return result, failed(err)
	}
	f.forget()
	return protocol.FileWriteResult{Revision: revision(data), Size: int64(len(data))}, nil
}

// errInPlace: a new file could not take the place of the old one unnoticed.
var errInPlace = errors.New("the file has to be written in place")

// save replaces an existing file at once, or writes into it when a new file
// could not take its place: with another owner, more names, attributes that
// cannot be copied or in a directory that is not writable. Any other failure
// leaves the file as it was. check runs right before the file changes.
func save(path string, data []byte, info fs.FileInfo, check func() error) error {
	path, err := filepath.EvalSymlinks(path)
	if err != nil {
		return err
	}
	// Renaming would also replace a file that must not be written.
	file, err := os.OpenFile(path, os.O_WRONLY, 0)
	if err != nil {
		return err
	}
	defer file.Close()
	if stat, ok := info.Sys().(*syscall.Stat_t); ok && int(stat.Uid) == os.Geteuid() && stat.Nlink == 1 {
		if err := replace(path, data, info.Mode(), int(stat.Gid), check); !errors.Is(err, errInPlace) {
			return err
		}
	}
	if err := check(); err != nil {
		return err
	}
	return overwrite(file, data)
}

// overwrite writes into a file. What makes it longer goes first: on a full
// disk that fails, and the old content is still there.
func overwrite(file *os.File, data []byte) error {
	info, err := file.Stat()
	if err != nil {
		return err
	}
	size := info.Size()
	if int64(len(data)) > size {
		if _, err := file.WriteAt(data[size:], size); err != nil {
			return errors.Join(err, file.Truncate(size))
		}
		data = data[:size]
	} else if err := file.Truncate(int64(len(data))); err != nil {
		return err
	}
	if _, err := file.WriteAt(data, 0); err != nil {
		return err
	}
	return file.Close()
}

// replace writes a new file and gives it the name of the old one. It fails
// with errInPlace when that is not allowed here.
func replace(path string, data []byte, mode fs.FileMode, group int, check func() error) error {
	temp, err := sibling(path)
	if errors.Is(err, fs.ErrPermission) || errors.Is(err, syscall.EROFS) {
		return errInPlace
	}
	if err != nil {
		return err
	}
	defer os.Remove(temp.Name())
	defer temp.Close()
	if err := temp.Chown(-1, group); err != nil {
		return errInPlace
	}
	// After the group, whose change clears special bits.
	if err := temp.Chmod(mode); err != nil {
		return errInPlace
	}
	if _, err := temp.Write(data); err != nil {
		return err
	}
	if err := temp.Sync(); err != nil {
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	// Writing took time, in which an agent may have changed the file.
	if err := check(); err != nil {
		return err
	}
	return os.Rename(temp.Name(), path)
}

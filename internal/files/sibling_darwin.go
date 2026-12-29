package files

import (
	"crypto/rand"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"golang.org/x/sys/unix"
)

const (
	// cloneACL is CLONE_ACL of <sys/clonefile.h>, which x/sys lacks.
	cloneACL = 0x4
	// deleteOK is _DELETE_OK of <sys/unistd.h>.
	deleteOK = 1 << 12
)

// sibling makes a new file beside another one, with its extended attributes
// and access control list. A clone has both, and shares the content until that
// is replaced.
func sibling(path string) (*os.File, error) {
	// An access control list can forbid to replace the file. The clone could not even be removed.
	if err := unix.Access(path, deleteOK); err != nil {
		return nil, fmt.Errorf("%w: %w", errInPlace, err)
	}
	name := filepath.Join(filepath.Dir(path), ".pastai-"+rand.Text())
	if err := unix.Clonefile(path, name, unix.CLONE_NOFOLLOW|cloneACL); err != nil {
		if errors.Is(err, unix.ENOTSUP) || errors.Is(err, unix.EXDEV) {
			return nil, fmt.Errorf("%w: %w", errInPlace, err)
		}
		return nil, &os.PathError{Op: "clone", Path: path, Err: err}
	}
	file, err := os.OpenFile(name, os.O_WRONLY|os.O_TRUNC, 0)
	if err != nil {
		os.Remove(name)
	}
	return file, err
}

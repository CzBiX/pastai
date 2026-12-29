package files

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/unix"
)

// sibling makes a new file beside another one, with its extended attributes.
// Those hold its access control list too.
func sibling(path string) (*os.File, error) {
	file, err := os.CreateTemp(filepath.Dir(path), ".pastai-*")
	if err != nil {
		return nil, err
	}
	if err := copyAttributes(path, file.Name()); err != nil {
		file.Close()
		os.Remove(file.Name())
		return nil, fmt.Errorf("%w: %w", errInPlace, err)
	}
	return file, nil
}

func copyAttributes(from, to string) error {
	wanted, err := attributes(from)
	if err != nil {
		return err
	}
	// The directory may have given it some.
	present, err := attributes(to)
	if err != nil {
		return err
	}
	for name, value := range wanted {
		if old, ok := present[name]; ok && bytes.Equal(old, value) {
			continue
		}
		if err := unix.Lsetxattr(to, name, value, 0); err != nil {
			return err
		}
	}
	for name := range present {
		if _, ok := wanted[name]; !ok {
			if err := unix.Lremovexattr(to, name); err != nil {
				return err
			}
		}
	}
	return nil
}

func attributes(path string) (map[string][]byte, error) {
	list, err := read(func(buffer []byte) (int, error) { return unix.Llistxattr(path, buffer) })
	if errors.Is(err, unix.ENOTSUP) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	values := map[string][]byte{}
	for name := range strings.SplitSeq(string(list), "\x00") {
		if name == "" {
			continue
		}
		value, err := read(func(buffer []byte) (int, error) { return unix.Lgetxattr(path, name, buffer) })
		if err != nil {
			return nil, err
		}
		values[name] = value
	}
	return values, nil
}

// read asks for the size of a value, then for the value.
func read(get func([]byte) (int, error)) ([]byte, error) {
	size, err := get(nil)
	if err != nil || size == 0 {
		return nil, err
	}
	buffer := make([]byte, size)
	size, err = get(buffer)
	return buffer[:max(size, 0)], err
}

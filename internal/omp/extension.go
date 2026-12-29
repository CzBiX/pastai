package omp

import (
	_ "embed"
	"os"
	"path/filepath"
)

// WakesStatus is the setStatus key under which the extension reports what a
// paused run waits for, as JSON; no text when it waits no more.
const WakesStatus = "pastai-wakes"

// RateStatus is the setStatus key under which the extension reports the
// generation speed in tokens per second; no text when it is unknown.
const RateStatus = "pastai-rate"

//go:embed extension.js
var extension []byte

// WriteExtension puts the omp extension of pastai into dir and returns its path.
func WriteExtension(dir string) (string, error) {
	path := filepath.Join(dir, "omp-extension.js")
	return path, os.WriteFile(path, extension, 0o600)
}

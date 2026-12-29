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

// JobsStatus is the setStatus key under which the extension lists the background
// jobs, as JSON; no text when there are none.
const JobsStatus = "pastai-jobs"

// OwnCommands are the commands of the extension, which users do not see.
var OwnCommands = []string{PredictCommand, StopJobCommand, KeepBranchCommand, ShellCommand}

// ShellCommand is the extension's command that runs a shell command of the user,
// given as JSON. It reports the output and the end under this name with setStatus.
const ShellCommand = "pastai-shell"

// KeepBranchCommand is the extension's command that records in the session file
// which branch omp is on: without it, that is only known to the process until it
// writes something else.
const KeepBranchCommand = "pastai-keep-branch"

// StopJobCommand is the extension's command that ends a background job.
const StopJobCommand = "pastai-stop-job"

//go:embed extension.js
var extension []byte

// WriteExtension puts the omp extension of pastai into dir and returns its path.
func WriteExtension(dir string) (string, error) {
	path := filepath.Join(dir, "omp-extension.js")
	return path, os.WriteFile(path, extension, 0o600)
}

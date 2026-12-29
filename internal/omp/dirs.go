// Package omp reads the files of a local omp installation: session transcripts,
// pins and image blobs. It never writes them.
package omp

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// Dirs are the omp directories this package reads.
type Dirs struct {
	Sessions string
	Blobs    string
	// Agent holds session-pins.json.
	Agent string
}

// ResolveDirs finds the directories as omp does (pi-utils dirs.ts): from
// PI_CONFIG_DIR, OMP_PROFILE/PI_PROFILE, PI_CODING_AGENT_DIR and, once its omp
// directory exists, XDG_DATA_HOME.
func ResolveDirs(getenv func(string) string, home string) Dirs {
	profile := strings.TrimSpace(getenv("OMP_PROFILE"))
	if profile == "" {
		profile = strings.TrimSpace(getenv("PI_PROFILE"))
	}
	root := configRoot(getenv, home)
	if profile == "default" {
		profile = ""
	}
	if profile != "" {
		root = filepath.Join(root, "profiles", profile)
	}
	defaultAgent := filepath.Join(root, "agent")
	agent := defaultAgent
	if override := getenv("PI_CODING_AGENT_DIR"); override != "" && profile == "" {
		if rest, ok := strings.CutPrefix(override, "~/"); ok {
			override = filepath.Join(home, rest)
		}
		agent = filepath.Clean(override)
	}
	data := agent
	if xdg := getenv("XDG_DATA_HOME"); xdg != "" && agent == defaultAgent {
		dir := filepath.Join(xdg, "omp")
		if profile != "" {
			dir = filepath.Join(dir, "profiles", profile)
		}
		if info, err := os.Stat(dir); err == nil && info.IsDir() {
			data = dir
		}
	}
	return Dirs{Sessions: filepath.Join(data, "sessions"), Blobs: filepath.Join(data, "blobs"), Agent: agent}
}

// configRoot is the directory all profiles share.
func configRoot(getenv func(string) string, home string) string {
	name := getenv("PI_CONFIG_DIR")
	if name == "" {
		name = ".omp"
	}
	return filepath.Join(home, name)
}

// Pins returns the ids of pinned sessions.
func (d Dirs) Pins() map[string]bool {
	pins := map[string]bool{}
	data, err := os.ReadFile(filepath.Join(d.Agent, "session-pins.json"))
	if err != nil {
		return pins
	}
	var ids []string
	_ = json.Unmarshal(data, &ids)
	for _, id := range ids {
		pins[id] = true
	}
	return pins
}

var blobHash = regexp.MustCompile(`^[0-9a-f]{64}$`)

// ReadBlob returns the image stored under a sha256 hash.
func (d Dirs) ReadBlob(hash string) ([]byte, error) {
	if !blobHash.MatchString(hash) {
		return nil, os.ErrNotExist
	}
	return os.ReadFile(filepath.Join(d.Blobs, hash))
}

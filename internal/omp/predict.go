package omp

import (
	_ "embed"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

const (
	// PredictCommand is the slash command of the extension: it predicts the next
	// message and reports the end under this name with setStatus.
	PredictCommand = "pastai-predict"

	predictionPurpose = "composer-prediction"
	noPrediction      = "NO_PREDICTION"
	maxPrediction     = 500
	maxPredictions    = 4
)

//go:embed predict.js
var predictScript []byte

// WriteExtension puts the omp extension of pastai into dir and returns its path.
func WriteExtension(dir string) (string, error) {
	path := filepath.Join(dir, "omp-extension.js")
	return path, os.WriteFile(path, predictScript, 0o600)
}

var (
	listMarker  = regexp.MustCompile(`^\s*(?:[-*•]|\d{1,2}[.)])\s+`)
	quoted      = regexp.MustCompile("^(?:\"([^\"]*)\"|“([^“”]*)”|`([^`]*)`)$")
	placeholder = regexp.MustCompile(`\$\$\w+\$\$`)
	nonWord     = regexp.MustCompile(`[^\p{L}\p{N}]+`)
)

// parsePredictions reads the messages of a prediction, most likely first, by the
// rules of omp (composer-prediction.ts).
func parsePredictions(reply string) []string {
	var choices []string
	seen := map[string]bool{}
	lines := slices.DeleteFunc(strings.Split(reply, "\n"), func(line string) bool { return strings.TrimSpace(line) == "" })
	for i, line := range lines {
		if len(choices) == 0 && strings.Contains(line, noPrediction) {
			return nil
		}
		text := strings.Join(strings.Fields(CleanLine(listMarker.ReplaceAllString(line, ""))), " ")
		if m := quoted.FindStringSubmatch(text); m != nil {
			text = strings.TrimSpace(m[1] + m[2] + m[3])
		}
		if text == "" || strings.Contains(text, noPrediction) || utf8.RuneCountInString(text) > maxPrediction || placeholder.MatchString(text) {
			continue
		}
		// An introduction of the messages below.
		if i == 0 && len(lines) > 1 && strings.HasSuffix(text, ":") {
			continue
		}
		key := strings.TrimSpace(nonWord.ReplaceAllString(strings.ToLower(text), " "))
		if key == "" {
			key = text
		}
		if seen[key] {
			continue
		}
		seen[key] = true
		if choices = append(choices, text); len(choices) == maxPredictions {
			break
		}
	}
	return choices
}

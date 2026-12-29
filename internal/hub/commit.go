package hub

import "pastai/internal/terminal"

// Commit runs omp commit in a new terminal, for the repository at root. While one
// runs there already, that terminal is returned.
func (h *Hub) Commit(root string, cols, rows int) (*terminal.Terminal, error) {
	h.committing.Lock()
	defer h.committing.Unlock()
	if t := h.cfg.Terminals.Committing(root); t != nil {
		return t, nil
	}
	return h.cfg.Terminals.Create(terminal.Options{
		Cwd: root, Cols: cols, Rows: rows, Path: h.cfg.Omp, Args: []string{"commit"}, Env: h.cfg.Env,
		Name: "omp commit", Commit: true,
	})
}

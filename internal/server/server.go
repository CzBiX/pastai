// Package server exposes the hub over one HTTP port: the embedded web app and a
// WebSocket that carries everything else.
package server

import (
	"crypto/subtle"
	"encoding/json"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"path"
	"strings"
	"sync"
	"uuid"

	"github.com/coder/websocket"

	"pastai/internal/files"
	"pastai/internal/git"
	"pastai/internal/hub"
	"pastai/internal/protocol"
	"pastai/internal/store"
	"pastai/internal/terminal"
)

type Config struct {
	Hub       *hub.Hub
	Files     *files.Files
	Git       *git.Git
	Terminals *terminal.Manager
	Store     *store.Store
	Web       fs.FS
	Version   string
	Log       *slog.Logger
	// PairToken is the first pairing token; a random one by default. Whoever
	// knows it gets a shell, so it must not be guessable.
	PairToken string
	// Development replaces the service worker with one that caches nothing, so
	// that a reload shows the web app that was built last.
	Development bool
}

type Server struct {
	cfg      Config
	hostName string
	homeDir  string

	mu    sync.Mutex
	token string
	conns map[*conn]bool
}

func New(cfg Config) *Server {
	s := &Server{cfg: cfg, token: cfg.PairToken, conns: map[*conn]bool{}}
	if s.token == "" {
		s.token = uuid.NewV4().String()
	}
	s.hostName, _ = os.Hostname()
	s.hostName = strings.TrimSuffix(s.hostName, ".local")
	s.homeDir, _ = os.UserHomeDir()
	return s
}

// PairToken is the current pairing token.
func (s *Server) PairToken() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.token
}

// RotateToken invalidates the pairing token and returns a new one.
func (s *Server) RotateToken() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.token = uuid.NewV4().String()
	return s.token
}

func (s *Server) tokenValid(token string) bool {
	return subtle.ConstantTimeCompare([]byte(token), []byte(s.PairToken())) == 1
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /ws", s.serveWS)
	if s.cfg.Development {
		mux.HandleFunc("GET /sw.js", serveDevWorker)
	}
	mux.HandleFunc("GET /", s.serveWeb)
	return mux
}

// AdminHandler serves the local control socket, which only the user can open.
func (s *Server) AdminHandler() http.Handler {
	mux := http.NewServeMux()
	reply := func(w http.ResponseWriter, token string) {
		_ = json.NewEncoder(w).Encode(map[string]string{"token": token})
	}
	mux.HandleFunc("GET /token", func(w http.ResponseWriter, r *http.Request) { reply(w, s.PairToken()) })
	mux.HandleFunc("POST /token", func(w http.ResponseWriter, r *http.Request) { reply(w, s.RotateToken()) })
	return mux
}

// The page connects to other hosts and shows images from anywhere, but only
// runs its own scripts.
const csp = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src * data: blob:; " +
	"connect-src *; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

// devWorker takes over from the service worker of an earlier build, which would
// go on serving its cached files if there was none to replace it, and reloads
// the pages that came from them. It has no fetch handler; it stays registered
// because Android needs it for notifications.
const devWorker = `importScripts("/notifications.js");
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", event => event.waitUntil(dropCaches()));

async function dropCaches() {
  const names = await caches.keys();
  if (!names.length) return;
  await Promise.all(names.map(name => caches.delete(name)));
  for (const page of await self.clients.matchAll({ type: "window" })) {
    const url = new URL(page.url);
    // A pair link, whose token the page took out of its address: going to it
    // again would only change the fragment.
    if (url.hash) url.searchParams.set("reload", "");
    // Not awaited: a navigation waits for the activation to end.
    void page.navigate(url.href);
  }
}
`

func serveDevWorker(w http.ResponseWriter, _ *http.Request) {
	header := w.Header()
	header.Set("Content-Type", "text/javascript; charset=utf-8")
	header.Set("Content-Security-Policy", csp)
	header.Set("X-Content-Type-Options", "nosniff")
	header.Set("Cache-Control", "no-cache")
	_, _ = w.Write([]byte(devWorker))
}

func (s *Server) serveWeb(w http.ResponseWriter, r *http.Request) {
	header := w.Header()
	header.Set("Content-Security-Policy", csp)
	header.Set("X-Content-Type-Options", "nosniff")
	header.Set("Referrer-Policy", "no-referrer")
	name := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
	// Addresses of tabs: the page reads them itself (web/src/state/route.ts).
	if name == "" || strings.HasPrefix(name, "h/") {
		name = "index.html"
	}
	if info, err := fs.Stat(s.cfg.Web, name); err != nil || info.IsDir() {
		http.NotFound(w, r)
		return
	}
	if strings.HasSuffix(name, ".webmanifest") {
		header.Set("Content-Type", "application/manifest+json")
	}
	if strings.HasPrefix(name, "assets/") {
		header.Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		header.Set("Cache-Control", "no-cache")
	}
	if name == "index.html" {
		// ServeFileFS would redirect index.html to "./".
		data, err := fs.ReadFile(s.cfg.Web, name)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		header.Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write(data)
		return
	}
	http.ServeFileFS(w, r, s.cfg.Web, name)
}

func (s *Server) serveWS(w http.ResponseWriter, r *http.Request) {
	// Any origin may connect: a page of another host's daemon has to. Access
	// depends on the device credential in the first message, never on cookies.
	ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		InsecureSkipVerify: true, CompressionMode: websocket.CompressionContextTakeover, CompressionThreshold: 512,
	})
	if err != nil {
		return
	}
	newConn(s, ws).run(r.Context())
}

func (s *Server) register(c *conn) {
	s.mu.Lock()
	s.conns[c] = true
	s.mu.Unlock()
}

func (s *Server) unregister(c *conn) {
	s.mu.Lock()
	delete(s.conns, c)
	s.mu.Unlock()
}

// shortName is a name the user typed, trimmed and at most 60 characters long.
func shortName(name string) string {
	name = strings.TrimSpace(name)
	if runes := []rune(name); len(runes) > 60 {
		name = strings.TrimSpace(string(runes[:60]))
	}
	return name
}

// rename sets the title of this host and tells every client.
func (s *Server) rename(title string) error {
	title = shortName(title)
	data, err := json.Marshal(protocol.HostTitle{Title: title})
	if err != nil {
		return err
	}
	// Held while storing too, so that clients end up with the title that was stored last.
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.cfg.Store.SetHostTitle(title); err != nil {
		return err
	}
	for c := range s.conns {
		c.Send("host", data)
	}
	return nil
}

func (s *Server) devices(current string) ([]protocol.Device, error) {
	stored, err := s.cfg.Store.Devices()
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	online := map[string]bool{}
	for c := range s.conns {
		online[c.device.ID] = true
	}
	devices := make([]protocol.Device, len(stored))
	for i, d := range stored {
		devices[i] = protocol.Device{
			ID: d.ID, Name: d.Name, CreatedAt: d.CreatedAt, LastSeenAt: d.LastSeenAt,
			Current: d.ID == current, Online: online[d.ID],
		}
	}
	return devices, nil
}

// revoke unpairs a device and disconnects it at once.
func (s *Server) revoke(id string) error {
	if err := s.cfg.Store.RemoveDevice(id); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for c := range s.conns {
		if c.device.ID == id {
			c.close(closeRevoked, "device revoked")
		}
	}
	return nil
}

// Close disconnects every client.
func (s *Server) Close() {
	s.mu.Lock()
	defer s.mu.Unlock()
	for c := range s.conns {
		c.close(websocket.StatusGoingAway, "daemon stopping")
	}
}

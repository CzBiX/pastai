// Package store keeps the daemon's own data in SQLite: paired devices, added
// workspaces, open tabs and the read and archive marks of sessions. Session
// contents stay with omp.
package store

import (
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"time"

	_ "modernc.org/sqlite"
)

const schema = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS devices (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	hash TEXT NOT NULL UNIQUE,
	created_at INTEGER NOT NULL,
	last_seen_at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS workspaces (path TEXT PRIMARY KEY, added_at INTEGER NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS sessions (
	id TEXT PRIMARY KEY,
	read_at INTEGER NOT NULL DEFAULT 0,
	archived INTEGER NOT NULL DEFAULT 0
) STRICT;
`

type Store struct {
	db *sql.DB
	// HostID identifies this daemon across restarts.
	HostID string
	// Since is when the daemon first ran; sessions older than that count as read.
	Since time.Time
}

func Open(path string) (*Store, error) {
	db, err := sql.Open("sqlite", "file:"+path+"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	s := &Store{db: db}
	if err := s.init(); err != nil {
		db.Close()
		return nil, err
	}
	return s, nil
}

func (s *Store) init() error {
	if _, err := s.db.Exec(schema); err != nil {
		return err
	}
	if _, err := s.db.Exec(`INSERT OR IGNORE INTO meta VALUES ('host_id', ?), ('since', ?)`,
		RandomID(), time.Now().UTC().Format(time.RFC3339)); err != nil {
		return err
	}
	var since string
	if err := s.db.QueryRow(`SELECT (SELECT value FROM meta WHERE key = 'host_id'), (SELECT value FROM meta WHERE key = 'since')`).
		Scan(&s.HostID, &since); err != nil {
		return err
	}
	var err error
	s.Since, err = time.Parse(time.RFC3339, since)
	return err
}

// HostTitle is what the user calls this host, or empty.
func (s *Store) HostTitle() (title string, err error) {
	err = s.db.QueryRow(`SELECT value FROM meta WHERE key = 'host_title'`).Scan(&title)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return title, err
}

func (s *Store) SetHostTitle(title string) error {
	_, err := s.db.Exec(`INSERT OR REPLACE INTO meta VALUES ('host_title', ?)`, title)
	return err
}

// Tabs is what SetTabs stored last, or empty.
func (s *Store) Tabs() (tabs string, err error) {
	err = s.db.QueryRow(`SELECT value FROM meta WHERE key = 'tabs'`).Scan(&tabs)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return tabs, err
}

func (s *Store) SetTabs(tabs string) error {
	_, err := s.db.Exec(`INSERT OR REPLACE INTO meta VALUES ('tabs', ?)`, tabs)
	return err
}

func (s *Store) Close() error { return s.db.Close() }

// RandomID is a short random identifier.
func RandomID() string {
	b := make([]byte, 8)
	rand.Read(b)
	return hex.EncodeToString(b)
}

// randomSecret is a 256-bit secret for a credential.
func randomSecret() string {
	b := make([]byte, 32)
	rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func hash(credential string) string {
	sum := sha256.Sum256([]byte(credential))
	return hex.EncodeToString(sum[:])
}

type Device struct {
	ID         string
	Name       string
	CreatedAt  int64
	LastSeenAt int64
}

// AddDevice pairs a device and returns its credential, which is not stored.
func (s *Store) AddDevice(name string) (Device, string, error) {
	now := time.Now().UnixMilli()
	device := Device{ID: RandomID(), Name: name, CreatedAt: now, LastSeenAt: now}
	credential := randomSecret()
	_, err := s.db.Exec(`INSERT INTO devices VALUES (?, ?, ?, ?, ?)`, device.ID, name, hash(credential), now, now)
	return device, credential, err
}

// Authenticate finds the device of a credential; ok is false for an unknown one.
func (s *Store) Authenticate(credential string) (device Device, ok bool, err error) {
	err = s.db.QueryRow(`UPDATE devices SET last_seen_at = ? WHERE hash = ? RETURNING id, name, created_at, last_seen_at`,
		time.Now().UnixMilli(), hash(credential)).
		Scan(&device.ID, &device.Name, &device.CreatedAt, &device.LastSeenAt)
	if errors.Is(err, sql.ErrNoRows) {
		return Device{}, false, nil
	}
	return device, err == nil, err
}

func (s *Store) Devices() ([]Device, error) {
	rows, err := s.db.Query(`SELECT id, name, created_at, last_seen_at FROM devices ORDER BY created_at`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var devices []Device
	for rows.Next() {
		var d Device
		if err := rows.Scan(&d.ID, &d.Name, &d.CreatedAt, &d.LastSeenAt); err != nil {
			return nil, err
		}
		devices = append(devices, d)
	}
	return devices, rows.Err()
}

func (s *Store) RemoveDevice(id string) error {
	_, err := s.db.Exec(`DELETE FROM devices WHERE id = ?`, id)
	return err
}

func (s *Store) Workspaces() ([]string, error) {
	rows, err := s.db.Query(`SELECT path FROM workspaces ORDER BY added_at`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var paths []string
	for rows.Next() {
		var path string
		if err := rows.Scan(&path); err != nil {
			return nil, err
		}
		paths = append(paths, path)
	}
	return paths, rows.Err()
}

func (s *Store) AddWorkspace(path string) error {
	_, err := s.db.Exec(`INSERT OR IGNORE INTO workspaces VALUES (?, ?)`, path, time.Now().UnixMilli())
	return err
}

func (s *Store) RemoveWorkspace(path string) error {
	_, err := s.db.Exec(`DELETE FROM workspaces WHERE path = ?`, path)
	return err
}

// Unread as Mark.ReadAt: unread whatever its age.
const Unread = -1

// Mark is what the user did with a session in pastai.
type Mark struct {
	// ReadAt is Unread after the user marked the session as unread.
	ReadAt   int64
	Archived bool
}

func (s *Store) Marks() (map[string]Mark, error) {
	rows, err := s.db.Query(`SELECT id, read_at, archived FROM sessions`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	marks := map[string]Mark{}
	for rows.Next() {
		var id string
		var m Mark
		if err := rows.Scan(&id, &m.ReadAt, &m.Archived); err != nil {
			return nil, err
		}
		marks[id] = m
	}
	return marks, rows.Err()
}

func (s *Store) SetRead(id string, at int64) error {
	_, err := s.db.Exec(`INSERT INTO sessions (id, read_at) VALUES (?, ?)
		ON CONFLICT (id) DO UPDATE SET read_at = excluded.read_at`, id, at)
	return err
}

func (s *Store) SetArchived(id string, archived bool) error {
	_, err := s.db.Exec(`INSERT INTO sessions (id, archived) VALUES (?, ?)
		ON CONFLICT (id) DO UPDATE SET archived = excluded.archived`, id, archived)
	return err
}

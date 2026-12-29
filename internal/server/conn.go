package server

import (
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/can1357/oh-my-pi/sdk/go/omp-rpc"
	"github.com/coder/websocket"

	"pastai/internal/protocol"
	"pastai/internal/store"
	"pastai/internal/terminal"
)

const (
	handshakeTimeout = 10 * time.Second
	writeTimeout     = 30 * time.Second
	pingInterval     = 25 * time.Second
	maxHandshake     = 4 << 10
	maxFrame         = 1 << 20
	// maxBacklog disconnects a client that stopped reading; it resumes from its cursor.
	maxBacklog = 16 << 20
	// maxUploads bounds the bytes a connection holds in unused uploads.
	maxUploads = 3 * protocol.MaxUpload
	// maxRequests bounds the requests of one connection running at once.
	maxRequests = 32

	closeRevoked websocket.StatusCode = 4001
)

type upload struct {
	size int
	mime string
	data []byte
	done bool
}

type download struct {
	id   uint32
	data []byte
}

// stream shows a terminal to a client.
type stream struct {
	id       uint32
	terminal *terminal.Terminal
	viewer   *terminal.Viewer
	// unshown is how many bytes were sent that the client did not acknowledge.
	unshown int
}

// conn is one client. Messages wait in urgent; the output of terminals, and after
// it blob bytes, are sent one chunk at a time only while urgent is empty, so
// neither delays an approval.
type conn struct {
	server *Server
	ws     *websocket.Conn
	device store.Device
	cancel context.CancelFunc

	mu      sync.Mutex
	urgent  [][]byte
	backlog int
	// streams take turns: the one that sent moves to the end.
	streams []*stream
	bulk    []download
	wake    chan struct{}

	uploads    map[uint32]*upload
	nextUpload uint32
}

func newConn(s *Server, ws *websocket.Conn) *conn {
	return &conn{server: s, ws: ws, wake: make(chan struct{}, 1), uploads: map[uint32]*upload{}}
}

func (c *conn) run(ctx context.Context) {
	ctx, c.cancel = context.WithCancel(ctx)
	defer c.cancel()
	defer c.ws.CloseNow()
	go c.write(ctx)

	c.ws.SetReadLimit(maxHandshake)
	if !c.handshake(ctx) {
		return
	}
	c.server.register(c)
	defer c.server.unregister(c)
	defer func() {
		// First, so that a request still running does not subscribe after Drop.
		c.cancel()
		c.detachAll()
		c.server.cfg.Terminals.Drop(c)
		c.server.cfg.Hub.Drop(c)
	}()
	// Revoked between the handshake and register?
	if devices, err := c.server.cfg.Store.Devices(); err != nil ||
		!slices.ContainsFunc(devices, func(d store.Device) bool { return d.ID == c.device.ID }) {
		c.close(closeRevoked, "device revoked")
		return
	}
	c.ws.SetReadLimit(maxFrame)
	go c.ping(ctx)

	slots := make(chan struct{}, maxRequests)
	for {
		kind, data, err := c.ws.Read(ctx)
		if err != nil {
			return
		}
		if kind == websocket.MessageBinary {
			c.binary(data)
			continue
		}
		var frame protocol.ClientFrame
		if json.Unmarshal(data, &frame) != nil {
			c.close(websocket.StatusPolicyViolation, "invalid frame")
			return
		}
		if inOrder[frame.Method] {
			c.serve(ctx, frame)
			continue
		}
		slots <- struct{}{}
		go func() {
			defer func() { <-slots }()
			c.serve(ctx, frame)
		}()
	}
}

// ping finds dead connections, which a phone leaves behind when it sleeps.
func (c *conn) ping(ctx context.Context) {
	ticker := time.NewTicker(pingInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			ctx, cancel := context.WithTimeout(ctx, pingInterval)
			err := c.ws.Ping(ctx)
			cancel()
			if err != nil {
				c.cancel()
				return
			}
		}
	}
}

func (c *conn) close(code websocket.StatusCode, reason string) {
	// Close waits for the peer; the caller may hold locks.
	go func() {
		_ = c.ws.Close(code, reason)
		c.cancel()
	}()
}

// handshake authenticates or pairs the first message; nothing else is read before.
func (c *conn) handshake(ctx context.Context) bool {
	readCtx, cancel := context.WithTimeout(ctx, handshakeTimeout)
	defer cancel()
	kind, data, err := c.ws.Read(readCtx)
	if err != nil || kind != websocket.MessageText {
		return false
	}
	var frame protocol.ClientFrame
	if json.Unmarshal(data, &frame) != nil {
		return false
	}
	refuse := func(code protocol.ErrorCode, message string) bool {
		out, _ := json.Marshal(protocol.ServerFrame{ID: frame.ID, Error: &protocol.Error{Code: code, Message: message}})
		writeCtx, cancel := context.WithTimeout(ctx, writeTimeout)
		defer cancel()
		_ = c.ws.Write(writeCtx, websocket.MessageText, out)
		_ = c.ws.Close(websocket.StatusPolicyViolation, string(code))
		return false
	}
	server := c.server
	hello := protocol.Hello{
		ProtocolVersion: protocol.Version, Capabilities: []string{}, DaemonVersion: server.cfg.Version,
		HostID: server.cfg.Store.HostID, HostName: server.hostName, HomeDir: server.homeDir,
	}
	if hello.HostTitle, err = server.cfg.Store.HostTitle(); err != nil {
		return refuse(protocol.ErrorCodeInternal, err.Error())
	}
	var version int
	switch frame.Method {
	case "auth":
		var p protocol.AuthParams
		_ = json.Unmarshal(frame.Params, &p)
		version = p.ProtocolVersion
		device, ok, err := server.cfg.Store.Authenticate(p.Credential)
		if err != nil {
			return refuse(protocol.ErrorCodeInternal, err.Error())
		}
		if !ok {
			return refuse(protocol.ErrorCodeUnauthorized, "This device is not paired or was revoked")
		}
		c.device = device
	case "pair":
		var p protocol.PairParams
		_ = json.Unmarshal(frame.Params, &p)
		version = p.ProtocolVersion
		if !server.tokenValid(p.Token) {
			return refuse(protocol.ErrorCodeUnauthorized, "Invalid pairing code. The daemon may have restarted; run pastai pair to see the current code")
		}
		if version != protocol.Version {
			break
		}
		name := shortName(p.DeviceName)
		if name == "" {
			name = "Unnamed device"
		}
		c.device, hello.Credential, err = server.cfg.Store.AddDevice(name)
		if err != nil {
			return refuse(protocol.ErrorCodeInternal, err.Error())
		}
		server.cfg.Log.Info("device paired", "device", c.device.ID, "name", name)
	default:
		return refuse(protocol.ErrorCodeUnauthorized, "Authenticate first")
	}
	if version != protocol.Version {
		return refuse(protocol.ErrorCodeVersion, "The page and the daemon use different protocol versions. Reload the page or upgrade the daemon")
	}
	hello.DeviceID = c.device.ID
	c.reply(frame.ID, hello)
	return true
}

func (c *conn) enqueue(data []byte) {
	c.mu.Lock()
	c.urgent = append(c.urgent, data)
	// One answer may be larger than the limit: it counts for the next frame.
	slow := c.backlog > maxBacklog
	c.backlog += len(data)
	c.mu.Unlock()
	if slow {
		c.cancel()
	}
	c.signal()
}

func (c *conn) signal() {
	select {
	case c.wake <- struct{}{}:
	default:
	}
}

// Send implements hub.Subscriber.
func (c *conn) Send(event string, data json.RawMessage) {
	frame := make([]byte, 0, len(data)+len(event)+24)
	frame = append(frame, `{"event":"`...)
	frame = append(frame, event...)
	frame = append(frame, `","data":`...)
	frame = append(frame, data...)
	c.enqueue(append(frame, '}'))
}

func (c *conn) reply(id int64, result any) {
	data, err := json.Marshal(protocol.ServerFrame{ID: id, Result: result})
	if err != nil {
		c.fail(id, err)
		return
	}
	c.enqueue(data)
}

func (c *conn) fail(id int64, err error) {
	failure := new(protocol.Error)
	if !errors.As(err, &failure) {
		c.server.cfg.Log.Error("request failed", "err", err)
		failure = &protocol.Error{Code: protocol.ErrorCodeInternal, Message: err.Error()}
	}
	data, _ := json.Marshal(protocol.ServerFrame{ID: id, Error: failure})
	c.enqueue(data)
}

// download answers a request with the size and type of data, whose bytes follow in binary frames.
func (c *conn) download(id int64, data []byte, mime string) {
	c.reply(id, protocol.BlobResult{Size: len(data), Mime: mime})
	c.mu.Lock()
	c.bulk = append(c.bulk, download{id: uint32(id), data: data})
	c.mu.Unlock()
	c.signal()
}

func (c *conn) write(ctx context.Context) {
	defer c.cancel()
	for {
		kind, data := websocket.MessageText, []byte(nil)
		c.mu.Lock()
		if len(c.urgent) > 0 {
			data = c.urgent[0]
			c.urgent[0] = nil
			c.urgent = c.urgent[1:]
			c.backlog -= len(data)
		} else if output := c.output(); output != nil {
			kind, data = websocket.MessageBinary, output
		} else if len(c.bulk) > 0 {
			next := &c.bulk[0]
			n := min(len(next.data), protocol.ChunkSize)
			kind = websocket.MessageBinary
			data = binary.BigEndian.AppendUint32(append(make([]byte, 0, n+5), protocol.BinaryDownload), next.id)
			data = append(data, next.data[:n]...)
			if next.data = next.data[n:]; len(next.data) == 0 {
				c.bulk = c.bulk[1:]
			}
		}
		c.mu.Unlock()
		if data == nil {
			select {
			case <-ctx.Done():
				return
			case <-c.wake:
			}
			continue
		}
		writeCtx, cancel := context.WithTimeout(ctx, writeTimeout)
		err := c.ws.Write(writeCtx, kind, data)
		cancel()
		if err != nil {
			return
		}
	}
}

func (c *conn) beginUpload(p protocol.UploadParams) (protocol.UploadResult, error) {
	if p.Size <= 0 || p.Size > protocol.MaxUpload || !strings.HasPrefix(p.Mime, "image/") {
		return protocol.UploadResult{}, &protocol.Error{Code: protocol.ErrorCodeBadRequest, Message: "Only images up to 20 MB are supported"}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	total := p.Size
	for _, u := range c.uploads {
		total += u.size
	}
	if total > maxUploads {
		return protocol.UploadResult{}, &protocol.Error{Code: protocol.ErrorCodeBadRequest, Message: "The attachments exceed the total size limit"}
	}
	c.nextUpload++
	c.uploads[c.nextUpload] = &upload{size: p.Size, mime: p.Mime}
	return protocol.UploadResult{UploadID: c.nextUpload}, nil
}

// binary handles a binary frame.
func (c *conn) binary(frame []byte) {
	if len(frame) < 5 {
		return
	}
	kind, id, data := frame[0], binary.BigEndian.Uint32(frame[1:]), frame[5:]
	c.mu.Lock()
	defer c.mu.Unlock()
	if kind == protocol.BinaryUpload {
		u := c.uploads[id]
		if u != nil && !u.done && len(u.data)+len(data) <= u.size {
			u.data = append(u.data, data...)
		}
		return
	}
	i := slices.IndexFunc(c.streams, func(s *stream) bool { return s.id == id })
	if i < 0 {
		return
	}
	switch s := c.streams[i]; kind {
	case protocol.BinaryTerminalInput:
		s.terminal.Write(data)
	case protocol.BinaryTerminalAnswer:
		s.viewer.Answer(data)
	case protocol.BinaryTerminalAck:
		if len(data) == 4 {
			s.unshown = max(0, s.unshown-int(binary.BigEndian.Uint32(data)))
			c.signal()
		}
	}
}

func (c *conn) finishUpload(id uint32) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	u := c.uploads[id]
	if u == nil || len(u.data) != u.size {
		delete(c.uploads, id)
		return &protocol.Error{Code: protocol.ErrorCodeBadRequest, Message: "The attachment upload is incomplete"}
	}
	if mime := http.DetectContentType(u.data); strings.HasPrefix(mime, "image/") {
		u.mime = mime
	}
	u.done = true
	return nil
}

func (c *conn) images(ids []uint32) ([]omprpc.ImageContent, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	var images []omprpc.ImageContent
	for _, id := range ids {
		u := c.uploads[id]
		if u == nil || !u.done {
			return nil, &protocol.Error{Code: protocol.ErrorCodeBadRequest, Message: "The attachment has expired, add it again"}
		}
		images = append(images, omprpc.ImageContent{Data: base64.StdEncoding.EncodeToString(u.data), MimeType: u.mime})
	}
	return images, nil
}

func (c *conn) dropUploads(ids []uint32) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, id := range ids {
		delete(c.uploads, id)
	}
}

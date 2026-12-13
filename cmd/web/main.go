// Command web serves the development workbench over a loopback WebSocket.
package main

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/SKevo18/tiny-vsc/internal/core"
	"github.com/SKevo18/tiny-vsc/internal/rpc"
	"github.com/coder/websocket"
)

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func run() error {
	manifest, err := os.ReadFile("package.json")
	if err != nil {
		return err
	}
	version, err := core.Version(manifest)
	if err != nil {
		return err
	}
	paths, err := core.StandardPaths()
	if err != nil {
		return err
	}
	addr := os.Getenv("TINY_VSC_WEB_ADDR")
	if addr == "" {
		addr = "127.0.0.1:7071"
	}
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	defer ln.Close()
	if !ln.Addr().(*net.TCPAddr).IP.IsLoopback() {
		return errors.New("editor bridge must use loopback")
	}
	origin := strings.TrimRight(os.Getenv("TINY_VSC_WEB_ORIGIN"), "/")
	if origin == "" {
		origin = "http://localhost:1420"
	}
	token := os.Getenv("TINY_VSC_WEB_TOKEN")
	if token == "" {
		token = rand.Text()
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	b := &bridge{ctx: ctx, clients: make(map[*client]struct{}), origin: origin, token: token, viewsToken: rand.Text()}
	b.engine, err = core.New(paths, version, b.emit)
	if err != nil {
		return err
	}
	defer b.engine.Close()
	server := &http.Server{Handler: b, ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 30 * time.Second}
	defer server.Close()
	stop := context.AfterFunc(ctx, func() { server.Close() })
	defer stop()
	fmt.Printf("Open %s/?bridge=http://%s&token=%s&views=%s\n", origin, ln.Addr(), url.QueryEscape(token), b.viewsToken)
	if err := server.Serve(ln); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

type bridge struct {
	ctx                       context.Context
	engine                    *core.Core
	origin, token, viewsToken string
	mu                        sync.Mutex
	clients                   map[*client]struct{}
}

func (b *bridge) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/socket" {
		if r.Header.Get("Origin") != b.origin || subtle.ConstantTimeCompare([]byte(r.URL.Query().Get("token")), []byte(b.token)) != 1 {
			http.Error(w, "wrong token or origin", http.StatusUnauthorized)
			return
		}
		// The exact dev origin above is intentionally not the socket's origin.
		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
		if err == nil {
			b.serve(conn)
		}
		return
	}
	// Don't use ServeMux here. Resource paths can contain encoded separators.
	prefix := "/webview/" + b.viewsToken
	if !strings.HasPrefix(r.URL.EscapedPath(), prefix+"/") {
		http.NotFound(w, r)
		return
	}
	r.URL.Path = "/webview" + strings.TrimPrefix(r.URL.Path, prefix)
	if r.URL.RawPath != "" {
		r.URL.RawPath = "/webview" + strings.TrimPrefix(r.URL.RawPath, prefix)
	}
	b.engine.Views.ServeHTTP(w, r)
}

type client struct {
	ctx    context.Context
	cancel context.CancelFunc
	out    chan []byte
}

func (b *bridge) emit(topic string, payload any) {
	data, err := json.Marshal(struct {
		Topic   string `json:"topic"`
		Payload any    `json:"payload"`
	}{topic, payload})
	if err != nil {
		log.Printf("encoding %s: %v", topic, err)
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	for c := range b.clients {
		select {
		case c.out <- data:
		default:
			// Never silently corrupt a terminal stream or stall the other windows.
			c.cancel()
		}
	}
}

type request struct {
	ID     uint64          `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
}

func (b *bridge) serve(conn *websocket.Conn) {
	defer conn.CloseNow()
	conn.SetReadLimit(128 << 20)
	ctx, cancel := context.WithCancel(b.ctx)
	defer cancel()
	c := &client{ctx: ctx, cancel: cancel, out: make(chan []byte, 1024)}
	b.mu.Lock()
	b.clients[c] = struct{}{}
	b.mu.Unlock()
	defer func() { b.mu.Lock(); delete(b.clients, c); b.mu.Unlock() }()
	go func() {
		defer cancel()
		for {
			select {
			case <-ctx.Done():
				return
			case data := <-c.out:
				if conn.Write(ctx, websocket.MessageText, data) != nil {
					return
				}
			}
		}
	}()
	for {
		kind, data, err := conn.Read(ctx)
		if err != nil {
			return
		}
		var req request
		if kind == websocket.MessageText && json.Unmarshal(data, &req) == nil {
			go c.call(b.engine, req)
		}
	}
}

func (c *client) call(engine *core.Core, req request) {
	result, err := engine.Call(c.ctx, req.Method, req.Params)
	data, err := json.Marshal(struct {
		ID  uint64     `json:"id"`
		OK  any        `json:"ok"`
		Err *rpc.Error `json:"err,omitempty"`
	}{req.ID, result, rpc.ErrorOf(err)})
	if err != nil {
		log.Printf("encoding %s: %v", req.Method, err)
		c.cancel()
		return
	}
	select {
	case <-c.ctx.Done():
	case c.out <- data:
	}
}

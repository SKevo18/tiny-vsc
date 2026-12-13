// Package channels transports raw JSON between editor windows and their language
// servers, debug adapters and Node extension hosts.
package channels

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"

	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

// Service owns the three independent channel ID spaces.
type Service struct {
	servers, adapters, hosts *pool
}

// New creates a channel service. The frontend supplies all working and script paths.
func New(_ rpc.Paths, emit rpc.Emit) *Service {
	return &Service{
		servers:  newPool("lsp", "language server", emit),
		adapters: newPool("dap", "debug adapter", emit),
		hosts:    newPool("exthost", "extension host", emit),
	}
}

// Close stops every transport, including adapters still connecting, and reaps the children.
func (s *Service) Close() {
	pools := [...]*pool{s.servers, s.adapters, s.hosts}
	for _, g := range pools {
		g.mu.Lock()
		g.closed = true
		for _, p := range g.peers {
			p.stopLocked()
		}
		g.mu.Unlock()
	}
	for _, g := range pools {
		g.running.Wait()
	}
}

type pool struct {
	topic, label string
	emit         rpc.Emit
	mu           sync.Mutex
	closed       bool
	next         uint32
	peers        map[uint32]*peer
	running      sync.WaitGroup
}

func newPool(topic, label string, emit rpc.Emit) *pool {
	return &pool{topic: topic, label: label, emit: emit, peers: make(map[uint32]*peer)}
}

type peer struct {
	pool    *pool
	id      uint32
	session *string
	cancel  context.CancelFunc
	child   *child
	pumps   sync.WaitGroup

	// The pool lock also protects the outgoing FIFO. Only the writer touches
	// the transport, so a slow server never stalls an RPC or another peer.
	ready       *sync.Cond
	queue       []string
	writeClosed bool
}

func (g *pool) open(session *string) (context.Context, *peer, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.closed {
		return nil, nil, rpc.Fail("notRunning", "channel service is closed")
	}
	// The peer must outlive the start RPC.
	ctx, cancel := context.WithCancel(context.Background())
	g.next++
	p := &peer{pool: g, id: g.next, session: session, cancel: cancel, ready: sync.NewCond(&g.mu)}
	g.peers[p.id] = p
	g.running.Add(1)
	return ctx, p, nil
}

func (p *peer) stopLocked() {
	delete(p.pool.peers, p.id)
	p.cancel()
	p.writeClosed = true
	p.queue = nil
	p.ready.Signal()
}

func (g *pool) dispatch(name string, raw json.RawMessage) (any, error) {
	switch name {
	case "send", "stop":
		var req struct {
			ID   *uint32
			JSON *string
		}
		if err := rpc.Decode(raw, &req); err != nil {
			return nil, err
		}
		if req.ID == nil || name == "send" && req.JSON == nil {
			return nil, rpc.Fail("invalidParams", "expected a channel id and, for send, a json string")
		}
		g.mu.Lock()
		defer g.mu.Unlock()
		p := g.peers[*req.ID]
		if name == "stop" {
			if p != nil {
				p.stopLocked()
			}
			return nil, nil
		}
		if p == nil {
			return nil, rpc.Fail("notRunning", fmt.Sprintf("%s %d is not running", g.label, *req.ID))
		}
		if p.writeClosed {
			return nil, rpc.Fail("notRunning", g.label+" stopped")
		}
		p.queue = append(p.queue, *req.JSON)
		p.ready.Signal()
		return nil, nil
	case "stopSession":
		if g.topic == "dap" {
			return nil, rpc.Unknown(name)
		}
		var req struct{ Session *string }
		if err := rpc.Decode(raw, &req); err != nil {
			return nil, err
		}
		if req.Session == nil {
			return nil, rpc.Fail("invalidParams", "expected a session")
		}
		g.mu.Lock()
		defer g.mu.Unlock()
		stopped := 0
		for _, p := range g.peers {
			if p.session != nil && *p.session == *req.Session {
				p.stopLocked()
				stopped++
			}
		}
		return stopped, nil
	default:
		return nil, rpc.Unknown(name)
	}
}

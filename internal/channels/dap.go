package channels

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"strconv"
	"time"

	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

// DAP handles debug adapters on stdio, TCP, Unix sockets and Windows named pipes.
func (s *Service) DAP(ctx context.Context, name string, raw json.RawMessage) (any, error) {
	switch name {
	case "start":
		var req spawnParams
		if err := rpc.Decode(raw, &req); err != nil {
			return nil, err
		}
		return s.adapters.start(req, nil)
	case "freePort":
		listener, err := net.Listen("tcp4", "127.0.0.1:0")
		if err != nil {
			return nil, err
		}
		defer listener.Close()
		return listener.Addr().(*net.TCPAddr).Port, nil
	case "connect":
		var req struct {
			Host  string
			Port  *uint16
			Spawn *spawnParams
		}
		req.Host = "127.0.0.1"
		if err := rpc.Decode(raw, &req); err != nil {
			return nil, err
		}
		if req.Port == nil {
			return nil, rpc.Fail("invalidParams", "expected a port")
		}
		address := net.JoinHostPort(req.Host, strconv.Itoa(int(*req.Port)))
		return s.adapters.connect(ctx, address, req.Spawn, false)
	case "connectPipe":
		var req struct{ Path string }
		if err := rpc.Decode(raw, &req); err != nil {
			return nil, err
		}
		if req.Path == "" {
			return nil, rpc.Fail("invalidParams", "expected a pipe path")
		}
		return s.adapters.connect(ctx, req.Path, nil, true)
	default:
		return s.adapters.dispatch(name, raw)
	}
}

func (g *pool) connect(request context.Context, address string, spawn *spawnParams, pipe bool) (any, error) {
	ctx, p, err := g.open(nil)
	if err != nil {
		return nil, err
	}
	// Only dialing belongs to this RPC. A successful connection keeps running.
	unlink := context.AfterFunc(request, p.cancel)
	defer unlink()
	if spawn != nil {
		if err := p.spawn(ctx, *spawn, false); err != nil {
			p.finish(ctx, false)
			return nil, err
		}
	}
	var socket io.ReadWriteCloser
	if pipe {
		socket, err = dialPipe(ctx, address)
		if err != nil {
			err = rpc.Fail("failed", fmt.Sprintf("cannot connect to debug adapter at %s: %v", address, err))
		}
	} else {
		socket, err = p.dialTCP(ctx, address)
	}
	if err != nil {
		p.cancel()
		p.finish(ctx, false)
		return nil, err
	}
	return p.serve(ctx, socket), nil
}

func (p *peer) dialTCP(ctx context.Context, address string) (net.Conn, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	var exited <-chan struct{}
	if p.child != nil {
		exited = p.child.done
	}
	var dialer net.Dialer
	for {
		// TCP sockets use TCP_NODELAY by default in Go.
		conn, err := dialer.DialContext(ctx, "tcp", address)
		if err == nil {
			return conn, nil
		}
		select {
		case <-exited:
			return nil, rpc.Fail("failed", fmt.Sprintf("debug adapter exited with %v before accepting a connection", p.child.cmd.ProcessState))
		case <-ctx.Done():
			if ctx.Err() == context.Canceled {
				return nil, ctx.Err()
			}
			return nil, rpc.Fail("timeout", fmt.Sprintf("cannot connect to debug adapter at %s: %v", address, err))
		case <-time.After(100 * time.Millisecond):
		}
	}
}

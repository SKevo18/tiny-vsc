package channels

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"

	"github.com/SKevo18/tiny-vsc/internal/process"
	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

// LSP handles language server requests.
func (s *Service) LSP(_ context.Context, name string, raw json.RawMessage) (any, error) {
	switch name {
	case "start":
		var req struct {
			spawnParams
			Session *string
		}
		if err := rpc.Decode(raw, &req); err != nil {
			return nil, err
		}
		return s.servers.start(req.spawnParams, req.Session)
	case "which":
		var req struct{ Command *string }
		if err := rpc.Decode(raw, &req); err != nil {
			return nil, err
		}
		if req.Command == nil {
			return nil, rpc.Fail("invalidParams", "expected a command")
		}
		return which(*req.Command), nil
	default:
		return s.servers.dispatch(name, raw)
	}
}

// ExtHost handles Node extension hosts and binary workspace edits.
func (s *Service) ExtHost(_ context.Context, name string, raw json.RawMessage) (any, error) {
	switch name {
	case "start":
		var req struct {
			Script, Cwd   string
			Env           map[string]string
			Session, Node *string
		}
		if err := rpc.Decode(raw, &req); err != nil {
			return nil, err
		}
		if req.Script == "" {
			return nil, rpc.Fail("invalidParams", "expected an extension host script")
		}
		node := "node"
		if req.Node != nil {
			node = *req.Node
		}
		params := spawnParams{Command: node, Args: []string{req.Script}, Cwd: req.Cwd, Env: req.Env}
		return s.hosts.start(params, req.Session)
	case "which":
		return which("node"), nil
	case "writeBinary":
		var req struct {
			Path   string
			Base64 *string
		}
		if err := rpc.Decode(raw, &req); err != nil {
			return nil, err
		}
		if req.Path == "" || req.Base64 == nil {
			return nil, rpc.Fail("invalidParams", "expected path and base64")
		}
		return nil, writeBinary(req.Path, *req.Base64)
	default:
		return s.hosts.dispatch(name, raw)
	}
}

func which(command string) any {
	if path := process.Which(command); path != "" {
		return path
	}
	return nil
}

func writeBinary(path, data string) error {
	// Go's strict decoder still skips newlines, unlike the host protocol.
	if strings.ContainsAny(data, "\r\n") {
		return rpc.Fail("invalidParams", "invalid base64: unexpected newline")
	}
	blob, err := base64.StdEncoding.Strict().DecodeString(data)
	if err != nil {
		return rpc.Fail("invalidParams", "invalid base64: "+err.Error())
	}
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		return err
	}
	return os.WriteFile(path, blob, 0666)
}

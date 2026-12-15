// Package files provides editor file operations, local history and persistent UI state.
package files

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"sync"
	"unicode/utf8"

	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

// Service shares state and history across the editor's windows.
type Service struct {
	paths     rpc.Paths
	stateMu   sync.RWMutex
	state     map[string]json.RawMessage
	historyMu sync.Mutex
}

// New loads the existing state, starting empty when none is readable.
func New(paths rpc.Paths) *Service {
	s := &Service{paths: paths}
	data, err := os.ReadFile(s.statePath())
	if err != nil || json.Unmarshal(data, &s.state) != nil || s.state == nil {
		s.state = make(map[string]json.RawMessage)
	}
	return s
}

func (s *Service) statePath() string { return filepath.Join(s.paths.DataDir, "state.json") }

// State returns a snapshot of a stored JSON value, or nil if it is absent.
func (s *Service) State(key string) json.RawMessage {
	s.stateMu.RLock()
	defer s.stateMu.RUnlock()
	return bytes.Clone(s.state[key])
}

// Flush persists the latest state before shutdown.
func (s *Service) Flush() error {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	return s.flushLocked()
}

// Serialize mutations and writes together so concurrent requests cannot commit stale snapshots.
func (s *Service) flushLocked() error {
	data, err := json.MarshalIndent(s.state, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(s.paths.DataDir, 0o700); err != nil {
		return err
	}
	return writeAtomic(s.statePath(), data)
}

func writeAtomic(path string, data []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".tiny-vsc-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

func readUTF8(path string) (string, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	if !utf8.Valid(data) {
		return "", rpc.Fail("invalidData", path+" is not valid UTF-8")
	}
	return string(data), nil
}

// Windows can open folders concurrently. Merge against the latest list under the same lock as the write.
func (s *Service) recordWorkspace(root string) error {
	const limit = 30
	s.stateMu.Lock()
	defer s.stateMu.Unlock()

	var previous []string
	if raw := s.state["recentWorkspaces"]; raw != nil {
		if err := json.Unmarshal(raw, &previous); err != nil {
			return err
		}
	}
	recent := make([]string, 1, min(len(previous)+1, limit))
	recent[0] = root
	for _, path := range previous {
		if path != root {
			recent = append(recent, path)
			if len(recent) == limit {
				break
			}
		}
	}
	// Both values contain only strings, which always marshal.
	s.state["lastWorkspace"], _ = json.Marshal(root)
	s.state["recentWorkspaces"], _ = json.Marshal(recent)
	return s.flushLocked()
}

var configName = regexp.MustCompile(`^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$`)

// Store handles state and user configuration requests.
func (s *Service) Store(_ context.Context, name string, p json.RawMessage) (any, error) {
	switch name {
	case "recordWorkspace":
		var req struct {
			Root string `json:"root"`
		}
		if err := rpc.Decode(p, &req); err != nil {
			return nil, err
		}
		if req.Root == "" {
			return nil, rpc.Fail("invalidParams", "missing root")
		}
		return nil, s.recordWorkspace(req.Root)
	case "get", "set", "delete":
		var req struct {
			Key   *string         `json:"key"`
			Value json.RawMessage `json:"value"`
		}
		if err := rpc.Decode(p, &req); err != nil {
			return nil, err
		}
		if req.Key == nil || name == "set" && req.Value == nil {
			return nil, rpc.Fail("invalidParams", "missing key or value")
		}
		if name == "get" {
			return s.State(*req.Key), nil
		}
		s.stateMu.Lock()
		defer s.stateMu.Unlock()
		if name == "set" {
			s.state[*req.Key] = req.Value
		} else {
			delete(s.state, *req.Key)
		}
		return nil, s.flushLocked()
	case "configPath", "readConfig", "writeConfig":
		var req struct {
			Name    string  `json:"name"`
			Content *string `json:"content"`
		}
		if err := rpc.Decode(p, &req); err != nil {
			return nil, err
		}
		if !configName.MatchString(req.Name) || !filepath.IsLocal(req.Name) {
			return nil, rpc.Fail("invalidParams", "invalid config name "+req.Name)
		}
		path := filepath.Join(s.paths.ConfigDir, req.Name)
		if name == "readConfig" {
			content, err := readUTF8(path)
			if errors.Is(err, os.ErrNotExist) {
				return map[string]any{"path": path, "content": nil}, nil
			}
			if err != nil {
				return nil, err
			}
			return map[string]string{"path": path, "content": content}, nil
		}
		if name == "writeConfig" {
			if req.Content == nil {
				return nil, rpc.Fail("invalidParams", "missing content")
			}
			if err := os.MkdirAll(s.paths.ConfigDir, 0o700); err != nil {
				return nil, err
			}
			if err := os.WriteFile(path, []byte(*req.Content), 0o600); err != nil {
				return nil, err
			}
		}
		return map[string]string{"path": path}, nil
	default:
		return nil, rpc.Unknown(name)
	}
}

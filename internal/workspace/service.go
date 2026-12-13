// Package workspace watches folders and documents, indexes paths and streams text search results.
package workspace

import (
	"context"
	"encoding/json"
	"fmt"
	"path/filepath"
	"runtime"
	"strings"
	"sync"

	"github.com/fsnotify/fsnotify"

	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

// Service shares folder and file watches between editor windows.
type Service struct {
	emit        rpc.Emit
	mu          sync.Mutex
	closed      bool
	work        sync.WaitGroup
	roots       map[string]*index
	files       map[string]*watchedFile
	dirs        map[string]*directory
	fileWatcher *fsnotify.Watcher
	stopFiles   context.CancelFunc
	searches    map[uint64]*searchRun
}

// New creates a service. Watches and index builds start on demand.
func New(emit rpc.Emit) *Service {
	return &Service{emit: emit, roots: make(map[string]*index), files: make(map[string]*watchedFile), dirs: make(map[string]*directory), searches: make(map[uint64]*searchRun)}
}

// Close stops the background workers before the event transport disappears.
func (s *Service) Close() {
	s.mu.Lock()
	s.closed = true
	for _, e := range s.roots {
		e.close()
	}
	for _, d := range s.dirs {
		d.stop()
	}
	if s.stopFiles != nil {
		s.stopFiles()
	}
	for _, run := range s.searches {
		run.cancel()
	}
	clear(s.roots)
	clear(s.files)
	clear(s.dirs)
	s.mu.Unlock()
	s.work.Wait()
}

func canonical(path string) (string, error) {
	real, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "", err
	}
	real, err = filepath.Abs(real)
	if runtime.GOOS == "windows" && !strings.HasPrefix(real, `\\?\UNC\`) {
		real = strings.TrimPrefix(real, `\\?\`)
	}
	return real, err
}

func (s *Service) entry(root string) *index {
	e := s.roots[root]
	if e == nil {
		e = &index{root: root, files: []string{}}
		s.roots[root] = e
	}
	return e
}

// Workspace handles folder lifecycle and standalone document watches.
func (s *Service) Workspace(_ context.Context, name string, p json.RawMessage) (any, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, context.Canceled
	}
	switch name {
	case "open", "close":
		var req struct {
			Root  string        `json:"root"`
			Index *indexOptions `json:"index"`
		}
		if err := rpc.Decode(p, &req); err != nil {
			return nil, err
		}
		if req.Root == "" {
			return nil, rpc.Fail("invalidParams", "missing root")
		}
		if name == "close" {
			e := s.roots[req.Root]
			if e != nil && e.refs > 0 {
				e.refs--
				if e.refs == 0 {
					e.close()
					delete(s.roots, req.Root)
				}
			}
			return nil, nil
		}
		root, err := canonical(req.Root)
		if err != nil {
			return nil, err
		}
		e := s.entry(root)
		if e.refs == 0 {
			e.stopWatch, err = s.watch(root, true, func(b batch) { s.changed(e, b) })
			if err != nil {
				return nil, rpc.Fail("failed", fmt.Sprintf("cannot watch %s: %v", root, err))
			}
		}
		e.refs++
		s.build(e, req.Index)
		return map[string]string{"root": root}, nil
	case "watchFile", "unwatchFile":
		var req struct {
			Path string `json:"path"`
		}
		if err := rpc.Decode(p, &req); err != nil {
			return nil, err
		}
		if req.Path == "" {
			return nil, rpc.Fail("invalidParams", "missing path")
		}
		if name == "watchFile" {
			return nil, s.watchFile(req.Path)
		}
		s.unwatchFile(req.Path)
		return nil, nil
	default:
		return nil, rpc.Unknown(name)
	}
}

// Index exposes immutable snapshots so a quick-open query never holds up a rebuild.
func (s *Service) Index(ctx context.Context, name string, p json.RawMessage) (any, error) {
	switch name {
	case "build", "list", "status", "find":
	default:
		return nil, rpc.Unknown(name)
	}
	var req struct {
		Root    string        `json:"root"`
		Options *indexOptions `json:"options"`
		Query   *string       `json:"query"`
		Limit   int           `json:"limit"`
	}
	req.Limit = 100
	if err := rpc.Decode(p, &req); err != nil {
		return nil, err
	}
	if req.Root == "" {
		return nil, rpc.Fail("invalidParams", "missing root")
	}
	if name == "find" && (req.Query == nil || req.Limit < 0) {
		return nil, rpc.Fail("invalidParams", "expected query and non-negative limit for index.find")
	}
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil, context.Canceled
	}
	e := s.entry(req.Root)
	if name == "build" {
		s.build(e, req.Options)
	}
	paths, ready := e.files, e.ready
	s.mu.Unlock()
	switch name {
	case "find":
		return find(ctx, paths, *req.Query, req.Limit), ctx.Err()
	case "list":
		return paths, nil
	case "status":
		return map[string]any{"ready": ready, "count": len(paths)}, nil
	default:
		return nil, nil
	}
}

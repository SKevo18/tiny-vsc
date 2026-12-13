package workspace

import (
	"context"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

const maxChanges = 2000

type change struct {
	Path string `json:"path"`
	Kind string `json:"kind"`
}

type batch struct {
	changes                []change
	seen                   map[string]int
	git, overflow, rebuild bool
}

func relevantGitChange(inner string) bool {
	if strings.HasSuffix(inner, ".lock") || strings.HasPrefix(inner, "objects") || strings.HasPrefix(inner, "logs") {
		return false
	}
	return inner == "HEAD" || inner == "index" || inner == "packed-refs" || strings.HasSuffix(inner, "_HEAD") ||
		strings.HasPrefix(inner, "refs") || strings.HasPrefix(inner, "rebase-merge") || strings.HasPrefix(inner, "rebase-apply")
}

func (b *batch) add(c change, workspace bool) {
	if c.Path == "" {
		b.overflow = true
		return
	}
	if workspace {
		path := filepath.ToSlash(c.Path)
		if _, inner, ok := strings.Cut(path, "/.git/"); ok {
			b.git = b.git || relevantGitChange(inner)
			b.rebuild = b.rebuild || inner == "info/exclude"
			return
		}
		if strings.HasSuffix(path, "/.git") {
			return
		}
		if name := filepath.Base(c.Path); name == ".gitignore" || name == ".ignore" {
			b.rebuild = true
		}
	}
	if i, ok := b.seen[c.Path]; ok {
		// FSEvents can report a write just after a rename. Keep the
		// structural event so the explorer refreshes the parent folder.
		if c.Kind != "modify" {
			b.changes[i].Kind = c.Kind
		}
		return
	}
	if len(b.changes) == maxChanges {
		return
	}
	if b.seen == nil {
		b.seen = make(map[string]int)
	}
	b.seen[c.Path] = len(b.changes)
	b.changes = append(b.changes, c)
	if len(b.changes) == maxChanges {
		b.overflow = true
	}
}

type notify func(path, kind string)

// A fixed window coalesces repeated writes without starving the UI during
// a long build. An empty path signals dropped events and forces a rescan.
func (s *Service) debounce(ctx context.Context, workspace bool, send func(batch)) notify {
	in := make(chan change, 128)
	s.work.Go(func() {
		var b batch
		var tick <-chan time.Time
		for {
			select {
			case <-ctx.Done():
				return
			case c := <-in:
				b.add(c, workspace)
				if tick == nil {
					tick = time.After(150 * time.Millisecond)
				}
			case <-tick:
				if ctx.Err() == nil {
					send(b)
				}
				b, tick = batch{}, nil
			}
		}
	})
	return func(path, kind string) {
		select {
		case in <- change{path, kind}:
		case <-ctx.Done():
		}
	}
}

func (s *Service) changed(e *index, b batch) {
	if len(b.changes) > 0 || b.overflow {
		if b.changes == nil {
			b.changes = []change{}
		}
		s.emit("fs.changed", map[string]any{"root": e.root, "changes": b.changes, "overflow": b.overflow})
	}
	if b.git || b.overflow {
		s.emit("git.changed", map[string]string{"root": e.root})
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.roots[e.root] != e {
		return
	}
	if b.rebuild || b.overflow {
		s.build(e, nil)
		return
	}
	for _, c := range b.changes {
		if c.Kind == "modify" {
			continue
		}
		rel, err := filepath.Rel(e.root, c.Path)
		if err != nil || !filepath.IsLocal(rel) {
			continue
		}
		if rel == "." {
			s.build(e, nil)
			return
		}
		if e.pending == nil {
			e.pending = make(map[string]bool)
		}
		e.pending[filepath.ToSlash(rel)] = true
		if len(e.pending) >= maxChanges {
			break
		}
	}
	if len(e.pending) > 0 && e.stopBuild == nil {
		s.update(e)
	}
}

type directory struct {
	refs int
	stop context.CancelFunc
}

type watchedFile struct {
	real string
	refs int
}

func (s *Service) watchFile(path string) error {
	if f := s.files[path]; f != nil {
		f.refs++
		return nil
	}
	real, err := canonical(path)
	if err != nil {
		// Watching the parent also catches a missing file coming back.
		dir, err := canonical(filepath.Dir(path))
		if err != nil {
			return err
		}
		real = filepath.Join(dir, filepath.Base(path))
	}
	dir := filepath.Dir(real)
	if dir == real {
		return rpc.Fail("failed", "cannot watch "+path)
	}
	d := s.dirs[dir]
	if d == nil {
		stop, err := s.watch(dir, false, s.fileChanged)
		if err != nil {
			return rpc.Fail("failed", fmt.Sprintf("cannot watch %s: %v", dir, err))
		}
		d = &directory{stop: stop}
		s.dirs[dir] = d
	}
	d.refs++
	s.files[path] = &watchedFile{real: real, refs: 1}
	return nil
}

func (s *Service) unwatchFile(path string) {
	f := s.files[path]
	if f == nil {
		return
	}
	f.refs--
	if f.refs > 0 {
		return
	}
	delete(s.files, path)
	dir := filepath.Dir(f.real)
	d := s.dirs[dir]
	d.refs--
	if d.refs == 0 {
		d.stop()
		delete(s.dirs, dir)
	}
}

func (s *Service) fileChanged(b batch) {
	var paths []string
	s.mu.Lock()
	for path, file := range s.files {
		if _, ok := b.seen[file.real]; ok || b.overflow {
			paths = append(paths, path)
		}
	}
	s.mu.Unlock()
	if len(paths) > 0 {
		slices.Sort(paths)
		s.emit("fs.fileChanged", map[string][]string{"paths": paths})
	}
}

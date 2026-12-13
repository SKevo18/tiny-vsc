//go:build !darwin || !cgo

package workspace

import (
	"context"
	"errors"
	"log/slog"

	"github.com/fsnotify/fsnotify"
)

func (s *Service) watch(dir string, recursive bool, send func(batch)) (context.CancelFunc, error) {
	if recursive {
		return s.watchTree(dir, send)
	}
	// Use one inotify instance for all document directories. There can be
	// many more open documents than the per-user inotify instance limit.
	if s.fileWatcher == nil {
		w, err := fsnotify.NewWatcher()
		if err != nil {
			return nil, err
		}
		ctx, cancel := context.WithCancel(context.Background())
		s.fileWatcher, s.stopFiles = w, cancel
		notify := s.debounce(ctx, false, send)
		s.work.Go(func() { readEvents(ctx, w, notify) })
	}
	if err := s.fileWatcher.Add(dir); err != nil {
		return nil, err
	}
	return func() {
		// Deletion of a directory may already have ended its watch.
		if err := s.fileWatcher.Remove(dir); err != nil && !errors.Is(err, fsnotify.ErrNonExistentWatch) {
			slog.Debug("cannot unwatch directory", "path", dir, "error", err)
		}
	}, nil
}

func readEvents(ctx context.Context, w *fsnotify.Watcher, notify notify) {
	defer w.Close()
	for {
		select {
		case <-ctx.Done():
			return
		case err, ok := <-w.Errors:
			if !ok {
				return
			}
			if errors.Is(err, fsnotify.ErrEventOverflow) {
				notify("", "")
			} else {
				slog.Warn("file watch error", "error", err)
			}
		case event, ok := <-w.Events:
			if !ok {
				return
			}
			switch {
			case event.Has(fsnotify.Rename):
				notify(event.Name, "rename")
			case event.Has(fsnotify.Remove):
				notify(event.Name, "remove")
			case event.Has(fsnotify.Create):
				notify(event.Name, "create")
			case event.Has(fsnotify.Write):
				notify(event.Name, "modify")
			}
		}
	}
}

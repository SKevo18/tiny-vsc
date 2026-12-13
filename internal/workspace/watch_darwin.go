//go:build darwin && cgo

package workspace

import (
	"context"
	"path/filepath"
	"time"

	"github.com/fsnotify/fsevents"
)

// FSEvents watches the entire tree without opening a descriptor per file.
func (s *Service) watch(dir string, recursive bool, send func(batch)) (context.CancelFunc, error) {
	stream := &fsevents.EventStream{
		Paths: []string{dir}, Flags: fsevents.FileEvents | fsevents.WatchRoot | fsevents.NoDefer,
		Latency: 30 * time.Millisecond, Events: make(chan []fsevents.Event, 32),
	}
	if err := stream.Start(); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(context.Background())
	notify := s.debounce(ctx, recursive, send)
	s.work.Go(func() {
		defer stream.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case events := <-stream.Events:
				for _, ev := range events {
					if ev.Flags&(fsevents.MustScanSubDirs|fsevents.RootChanged) != 0 {
						notify("", "")
						continue
					}
					if !recursive && filepath.Dir(ev.Path) != dir {
						continue
					}
					switch {
					case ev.Flags&fsevents.ItemRenamed != 0:
						notify(ev.Path, "rename")
					case ev.Flags&fsevents.ItemRemoved != 0:
						notify(ev.Path, "remove")
					case ev.Flags&fsevents.ItemCreated != 0:
						notify(ev.Path, "create")
					case ev.Flags&fsevents.ItemModified != 0:
						notify(ev.Path, "modify")
					}
				}
			}
		}
	})
	return cancel, nil
}

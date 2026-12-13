//go:build !windows && (!darwin || !cgo)

package workspace

import (
	"context"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"strings"

	"github.com/fsnotify/fsnotify"
)

func (s *Service) watchTree(root string, send func(batch)) (context.CancelFunc, error) {
	w, err := fsnotify.NewBufferedWatcher(maxChanges)
	if err != nil {
		return nil, err
	}
	if err := w.Add(root); err != nil {
		w.Close()
		return nil, err
	}
	ctx, cancel := context.WithCancel(context.Background())
	emit := s.debounce(ctx, true, send)
	s.work.Go(func() {
		dirs := map[string]bool{root: true}
		addTree := func(path string) {
			err := filepath.WalkDir(path, func(dir string, d fs.DirEntry, err error) error {
				if ctx.Err() != nil {
					return fs.SkipAll
				}
				if err != nil || !d.IsDir() {
					return nil
				}
				// Object packs and reflogs don't affect any git.changed listener.
				if (d.Name() == "objects" || d.Name() == "logs") && filepath.Base(filepath.Dir(dir)) == ".git" {
					return fs.SkipDir
				}
				if !dirs[dir] {
					if err := w.Add(dir); err != nil {
						if !os.IsNotExist(err) {
							slog.Warn("cannot watch directory", "path", dir, "error", err)
						}
						return fs.SkipDir
					}
					dirs[dir] = true
				}
				return nil
			})
			if err != nil {
				slog.Warn("watch traversal failed", "root", path, "error", err)
			}
		}
		addTree(root)
		readEvents(ctx, w, func(path, kind string) {
			switch kind {
			case "create":
				if info, err := os.Lstat(path); err == nil && info.IsDir() {
					addTree(path)
				}
			case "remove", "rename":
				if dirs[path] {
					// Inotify watches follow inodes. Drop descendants too or a
					// moved directory would still report events under its old name.
					prefix := path + string(filepath.Separator)
					for dir := range dirs {
						if dir == path || strings.HasPrefix(dir, prefix) {
							w.Remove(dir) // The OS may already have removed the watch.
							delete(dirs, dir)
						}
					}
				}
			case "":
				addTree(root)
			}
			emit(path, kind)
		})
	})
	return cancel, nil
}

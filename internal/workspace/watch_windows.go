package workspace

import (
	"context"
	"errors"
	"log/slog"
	"path/filepath"
	"sync"
	"unsafe"

	"golang.org/x/sys/windows"
)

// A single recursive ReadDirectoryChangesW request avoids allocating a handle
// and a 64 KiB kernel buffer per folder in a large workspace.
func (s *Service) watchTree(root string, send func(batch)) (context.CancelFunc, error) {
	name, err := windows.UTF16PtrFromString(root)
	if err != nil {
		return nil, err
	}
	h, err := windows.CreateFile(name, windows.FILE_LIST_DIRECTORY, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
		nil, windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OVERLAPPED, 0)
	if err != nil {
		return nil, err
	}
	const mask = windows.FILE_NOTIFY_CHANGE_DIR_NAME | windows.FILE_NOTIFY_CHANGE_FILE_NAME | windows.FILE_NOTIFY_CHANGE_LAST_WRITE | windows.FILE_NOTIFY_CHANGE_SIZE
	var mu sync.Mutex
	var buf [64 * 1024]byte
	var op windows.Overlapped
	read := func() error {
		op = windows.Overlapped{}
		return windows.ReadDirectoryChanges(h, &buf[0], uint32(len(buf)), true, mask, nil, &op, 0)
	}
	if err := read(); err != nil {
		windows.CloseHandle(h)
		return nil, err
	}
	ctx, cancel := context.WithCancel(context.Background())
	notify := s.debounce(ctx, true, send)
	s.work.Go(func() {
		defer func() {
			mu.Lock()
			windows.CloseHandle(h)
			h = windows.InvalidHandle
			mu.Unlock()
		}()
		for {
			var n uint32
			err := windows.GetOverlappedResult(h, &op, &n, true)
			if ctx.Err() != nil {
				return
			}
			switch {
			case errors.Is(err, windows.ERROR_NOTIFY_ENUM_DIR), err == nil && n == 0:
				notify("", "")
			case err != nil:
				slog.Warn("directory watch failed", "root", root, "error", err)
				return
			default:
				for offset := uint32(0); offset < n; {
					entry := (*windows.FileNotifyInformation)(unsafe.Pointer(&buf[offset]))
					path := filepath.Join(root, windows.UTF16ToString(unsafe.Slice(&entry.FileName, entry.FileNameLength/2)))
					switch entry.Action {
					case windows.FILE_ACTION_ADDED:
						notify(path, "create")
					case windows.FILE_ACTION_REMOVED:
						notify(path, "remove")
					case windows.FILE_ACTION_RENAMED_OLD_NAME, windows.FILE_ACTION_RENAMED_NEW_NAME:
						notify(path, "rename")
					case windows.FILE_ACTION_MODIFIED:
						notify(path, "modify")
					}
					if entry.NextEntryOffset == 0 {
						break
					}
					offset += entry.NextEntryOffset
				}
			}
			mu.Lock()
			if ctx.Err() != nil {
				mu.Unlock()
				return
			}
			err = read()
			mu.Unlock()
			if err != nil {
				slog.Warn("cannot resume directory watch", "root", root, "error", err)
				return
			}
		}
	})
	return func() {
		cancel()
		mu.Lock()
		if h != windows.InvalidHandle {
			windows.CancelIoEx(h, &op)
		}
		mu.Unlock()
	}, nil
}

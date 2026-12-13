package files

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"golang.org/x/sys/unix"

	"github.com/SKevo18/tiny-vsc/internal/process"
)

func renameNew(from, to string) error {
	if err := unix.Renameat2(unix.AT_FDCWD, from, unix.AT_FDCWD, to, unix.RENAME_NOREPLACE); err != nil {
		return &os.PathError{Op: "rename", Path: to, Err: err}
	}
	return nil
}

func reveal(ctx context.Context, path string) error {
	if info, err := os.Stat(path); err != nil || !info.IsDir() {
		path = filepath.Dir(path)
	}
	return openExternal(ctx, path)
}

func openExternal(ctx context.Context, target string) error {
	if strings.HasPrefix(target, "-") {
		target = "./" + target
	}
	return launch(ctx, "xdg-open", target)
}

func trash(ctx context.Context, path string) error {
	// GIO also handles removable drives and per-mount trash directories.
	if process.Which("gio") != "" {
		return process.Command(ctx, "gio", "trash", "--", path).Run()
	}
	// Minimal desktops may have no GIO. Write a freedesktop.org home Trash entry.
	home := os.Getenv("XDG_DATA_HOME")
	if !filepath.IsAbs(home) {
		user, err := os.UserHomeDir()
		if err != nil {
			return err
		}
		home = filepath.Join(user, ".local", "share")
	}
	files := filepath.Join(home, "Trash", "files")
	info := filepath.Join(home, "Trash", "info")
	for _, dir := range []string{files, info} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return err
		}
	}
	name := filepath.Base(path)
	if len(name) > 240 {
		name = rand.Text()
	}
	for {
		meta := filepath.Join(info, name+".trashinfo")
		f, err := os.OpenFile(meta, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if errors.Is(err, os.ErrExist) {
			name = rand.Text()
			continue
		}
		if err != nil {
			return err
		}
		u := url.URL{Path: path}
		_, err = fmt.Fprintf(f, "[Trash Info]\nPath=%s\nDeletionDate=%s\n", u.EscapedPath(), time.Now().Format("2006-01-02T15:04:05"))
		if closeErr := f.Close(); err == nil {
			err = closeErr
		}
		if err == nil {
			err = renameNew(path, filepath.Join(files, name))
		}
		if err != nil {
			os.Remove(meta)
			if errors.Is(err, os.ErrExist) {
				name = rand.Text()
				continue
			}
		}
		return err
	}
}

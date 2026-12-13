package files

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

// entryPath never resolves the final symlink. Refuse roots and parent traversals
// rather than accidentally deleting a different directory after lexical cleaning.
func entryPath(path string) (string, error) {
	base := filepath.Base(path)
	if base == "." || base == ".." || !filepath.IsLocal(base) || strings.ContainsRune(path, 0) {
		return "", rpc.Fail("invalidParams", "invalid file path")
	}
	if strings.Contains("/"+filepath.ToSlash(path)+"/", "/../") {
		return "", rpc.Fail("invalidParams", "parent traversal in file path")
	}
	return filepath.Abs(path)
}

func deletePath(ctx context.Context, path string, useTrash bool) error {
	path, err := entryPath(path)
	if err != nil {
		return err
	}
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if useTrash {
		// A failed trash operation must never turn into a permanent deletion.
		return trash(ctx, path)
	}
	if info.IsDir() {
		return os.RemoveAll(path)
	}
	return os.Remove(path)
}

// contains checks both the spelling and the actual parent chain. A symlink or
// differently cased path can otherwise hide a destination inside its source.
func contains(dir string, info os.FileInfo, child string) (bool, error) {
	if rel, err := filepath.Rel(dir, child); err == nil && filepath.IsLocal(rel) {
		return true, nil
	}
	if !info.IsDir() {
		return false, nil
	}
	parent := filepath.Dir(child)
	for {
		real, err := filepath.EvalSymlinks(parent)
		if err == nil {
			parent = real
			break
		}
		if !errors.Is(err, os.ErrNotExist) || filepath.Dir(parent) == parent {
			return false, err
		}
		parent = filepath.Dir(parent)
	}
	for {
		candidate, err := os.Stat(parent)
		if err != nil {
			return false, err
		}
		if os.SameFile(info, candidate) {
			return true, nil
		}
		if filepath.Dir(parent) == parent {
			return false, nil
		}
		parent = filepath.Dir(parent)
	}
}

func transfer(ctx context.Context, from, to string, copying, overwrite bool) error {
	from, err := entryPath(from)
	if err != nil {
		return err
	}
	to, err = entryPath(to)
	if err != nil {
		return err
	}
	if from == to && !copying {
		return nil
	}
	source, err := os.Lstat(from)
	if err != nil {
		return err
	}
	target, err := os.Lstat(to)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if target != nil && os.SameFile(source, target) && !copying && strings.EqualFold(from, to) {
		return os.Rename(from, to)
	}
	if inside, err := contains(from, source, to); err != nil {
		return err
	} else if inside {
		return rpc.Fail("failed", "cannot copy or move a folder into itself")
	}
	if target != nil {
		if !overwrite || os.SameFile(source, target) {
			return rpc.Fail("exists", to+" already exists")
		}
		if inside, err := contains(to, target, from); err != nil {
			return err
		} else if inside {
			return rpc.Fail("failed", "cannot replace a folder with its own content")
		}
	}
	parent := filepath.Dir(to)
	if err := os.MkdirAll(parent, 0o777); err != nil {
		return err
	}
	if !copying && target == nil {
		return renameNew(from, to)
	}
	if !copying && !source.IsDir() && !target.IsDir() {
		return os.Rename(from, to)
	}

	// Stage copies beside the target so failed reads never leave half a tree
	// behind or destroy an existing destination.
	stage, err := os.MkdirTemp(parent, ".tiny-vsc-*")
	if err != nil {
		return err
	}
	defer os.Remove(stage)
	if copying {
		fresh := filepath.Join(stage, "new")
		defer os.RemoveAll(fresh)
		if err := copyTree(ctx, from, fresh); err != nil {
			return err
		}
		from = fresh
	}
	if target == nil {
		return renameNew(from, to)
	}
	if !source.IsDir() && !target.IsDir() {
		return os.Rename(from, to)
	}
	// Rename cannot atomically replace an existing nonempty directory. Keep
	// the old tree recoverable even if a concurrent change prevents rollback.
	backup := filepath.Join(stage, "old")
	if err := os.Rename(to, backup); err != nil {
		return err
	}
	if err := renameNew(from, to); err != nil {
		return errors.Join(err, renameNew(backup, to))
	}
	return os.RemoveAll(backup)
}

func copyTree(ctx context.Context, from, to string) error {
	return filepath.WalkDir(from, func(path string, entry os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		rel, err := filepath.Rel(from, path)
		if err != nil {
			return err
		}
		dest := filepath.Join(to, rel)
		if entry.IsDir() {
			return os.Mkdir(dest, 0o777)
		}
		// Copy file links as their contents, but never recurse through a directory link.
		meta, err := os.Stat(path)
		if err != nil {
			return err
		}
		if !meta.Mode().IsRegular() {
			return rpc.Fail("io", path+" is not a regular file")
		}
		input, err := os.Open(path)
		if err != nil {
			return err
		}
		defer input.Close()
		output, err := os.OpenFile(dest, os.O_CREATE|os.O_EXCL|os.O_WRONLY, meta.Mode().Perm())
		if err != nil {
			return err
		}
		_, err = io.Copy(output, input)
		return errors.Join(err, output.Close())
	})
}

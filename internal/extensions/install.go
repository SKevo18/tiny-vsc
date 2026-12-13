package extensions

import (
	"archive/zip"
	"context"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

// Bound both downloads and expansion, including packages containing bundled language servers.
const (
	maxVSIX     = 1 << 30
	maxUnpacked = 2 << 30
	maxEntries  = 100_000
)

func (s *Service) installVSIX(ctx context.Context, file *os.File, expectedID string) (installed, error) {
	info, err := file.Stat()
	if err != nil {
		return installed{}, err
	}
	if !info.Mode().IsRegular() || info.Size() > maxVSIX {
		return installed{}, rpc.Fail("invalidData", "expected a .vsix file of at most 1 GiB")
	}
	archive, err := zip.NewReader(file, info.Size())
	// In strict ZIP mode, Go also flags paths outside extension/. Filter each entry below.
	if err != nil && !errors.Is(err, zip.ErrInsecurePath) {
		return installed{}, rpc.Fail("invalidData", "not a .vsix file: "+err.Error())
	}
	if len(archive.File) > maxEntries {
		return installed{}, rpc.Fail("invalidData", "too many entries in .vsix file")
	}
	return s.stage(ctx, expectedID, func(dest *os.Root) error {
		remaining := uint64(maxUnpacked)
		for _, entry := range archive.File {
			if err := ctx.Err(); err != nil {
				return err
			}
			relative, ok := strings.CutPrefix(entry.Name, "extension/")
			if !ok || strings.ContainsAny(relative, "\\:\x00") {
				continue
			}
			name, err := filepath.Localize(strings.TrimSuffix(relative, "/"))
			if err != nil || name == "." {
				continue
			}
			mode := entry.Mode()
			if mode.IsDir() {
				if err := dest.MkdirAll(name, 0755); err != nil {
					return err
				}
				continue
			}
			if !mode.IsRegular() {
				continue
			}
			if entry.UncompressedSize64 > remaining {
				return rpc.Fail("invalidData", "unpacked extension exceeds 2 GiB")
			}
			remaining -= entry.UncompressedSize64
			if err := dest.MkdirAll(filepath.Dir(name), 0755); err != nil {
				return err
			}
			in, err := entry.Open()
			if err != nil {
				return rpc.Fail("invalidData", err.Error())
			}
			// archive/zip verifies the actual expanded size and checksum while reading.
			perm := fs.FileMode(0644)
			if mode.Perm()&0111 != 0 {
				perm = mode.Perm()
			}
			err = copyFile(dest, name, in, perm)
			in.Close()
			if err != nil {
				if _, ok := errors.AsType[*os.PathError](err); ok {
					return err
				}
				return rpc.Fail("invalidData", err.Error())
			}
		}
		return nil
	})
}

func copyFile(dest *os.Root, name string, in io.Reader, mode fs.FileMode) error {
	out, err := dest.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode)
	if err != nil {
		return err
	}
	_, err = io.Copy(out, in)
	if closeErr := out.Close(); err == nil {
		err = closeErr
	}
	return err
}

func (s *Service) installFolder(ctx context.Context, path string) (installed, error) {
	if info, err := os.Stat(filepath.Join(path, "package.json")); err != nil || !info.Mode().IsRegular() {
		return installed{}, rpc.Fail("invalidData", path+" has no package.json")
	}
	source, err := os.OpenRoot(path)
	if err != nil {
		return installed{}, err
	}
	defer source.Close()
	return s.stage(ctx, "", func(dest *os.Root) error {
		return fs.WalkDir(source.FS(), ".", func(path string, entry fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if err := ctx.Err(); err != nil {
				return err
			}
			// A source tree may itself contain the State directory. Never descend into staging.
			if entry.Name() == ".git" || strings.HasPrefix(entry.Name(), ".installing-") {
				if entry.IsDir() {
					return fs.SkipDir
				}
				return nil
			}
			name, err := filepath.Localize(path)
			if err != nil {
				return err
			}
			if entry.IsDir() {
				return dest.MkdirAll(name, 0755)
			}
			info, err := source.Stat(name)
			if err != nil && entry.Type()&os.ModeSymlink != 0 {
				return nil
			}
			if err != nil {
				return err
			}
			if !info.Mode().IsRegular() {
				return nil
			}
			in, err := source.Open(name)
			if err != nil {
				return err
			}
			defer in.Close()
			return copyFile(dest, name, in, info.Mode().Perm())
		})
	})
}

// Populate a private directory on the destination volume before touching any existing version.
func (s *Service) stage(ctx context.Context, expectedID string, populate func(*os.Root) error) (installed, error) {
	if err := os.MkdirAll(s.dir, 0755); err != nil {
		return installed{}, err
	}
	staging, err := os.MkdirTemp(s.dir, ".installing-")
	if err != nil {
		return installed{}, err
	}
	defer os.RemoveAll(staging)
	dest, err := os.OpenRoot(staging)
	if err != nil {
		return installed{}, err
	}
	err = populate(dest)
	dest.Close()
	if err != nil {
		return installed{}, err
	}
	e, err := readManifest(staging)
	if err != nil {
		return installed{}, err
	}
	if expectedID != "" && !strings.EqualFold(e.ID, expectedID) {
		return installed{}, rpc.Fail("invalidData", "downloaded extension does not match "+expectedID)
	}
	e.localize()
	target := e.ID + "-" + e.version()
	if !filepath.IsLocal(target) || len(target) > 255 {
		return installed{}, rpc.Fail("invalidData", "invalid extension directory name")
	}
	e.Path = filepath.Join(s.dir, target)
	if err := ctx.Err(); err != nil {
		return installed{}, err
	}
	if err := s.replace(staging, e); err != nil {
		return installed{}, err
	}
	return e, nil
}

func (s *Service) versions(id string) ([]string, error) {
	entries, err := os.ReadDir(s.dir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var paths []string
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".") || !entry.IsDir() && entry.Type()&os.ModeSymlink == 0 {
			continue
		}
		path := filepath.Join(s.dir, entry.Name())
		if e, err := readManifest(path); err == nil && strings.EqualFold(e.ID, id) {
			paths = append(paths, path)
		}
	}
	return paths, nil
}

// Lists must see either the old or the new install. If a rename fails (e.g. a locked DLL on
// Windows), restore what was moved and never delete a backup we could not restore.
func (s *Service) replace(staging string, e installed) error {
	s.installs.Lock()
	defer s.installs.Unlock()
	old, err := s.versions(e.ID)
	if err != nil {
		return err
	}
	if len(old) == 0 {
		return os.Rename(staging, e.Path)
	}
	backup, err := os.MkdirTemp(s.dir, ".replacing-")
	if err != nil {
		return err
	}
	backupPath := func(path string) string { return filepath.Join(backup, filepath.Base(path)) }
	var moved int
	for _, path := range old {
		if err = os.Rename(path, backupPath(path)); err != nil {
			break
		}
		moved++
	}
	if err == nil {
		err = os.Rename(staging, e.Path)
	}
	if err != nil {
		for _, path := range old[:moved] {
			err = errors.Join(err, os.Rename(backupPath(path), path))
		}
		// Remove only an empty backup after rollback.
		os.Remove(backup)
		return err
	}
	// A cleanup error must not report the active extension as uninstalled.
	os.RemoveAll(backup)
	return nil
}

func (s *Service) uninstall(id string) (int, error) {
	paths, err := s.versions(id)
	if err != nil {
		return 0, err
	}
	for i, path := range paths {
		if err := os.RemoveAll(path); err != nil {
			return i, err
		}
	}
	return len(paths), nil
}

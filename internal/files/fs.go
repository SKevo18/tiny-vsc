package files

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

const maxFileSize = 64 << 20

type attributes struct {
	Kind          string `json:"kind"`
	Symlink       bool   `json:"symlink"`
	SymlinkTarget string `json:"symlinkTarget,omitempty"`
	Links         uint64 `json:"links,omitempty"`
	Readonly      bool   `json:"readonly"`
}

type dirEntry struct {
	Name string `json:"name"`
	attributes
}

type fileStat struct {
	attributes
	Size  int64   `json:"size"`
	Mtime float64 `json:"mtime"`
}

type fileContent struct {
	Content  string  `json:"content"`
	Encoding string  `json:"encoding"`
	BOM      bool    `json:"bom"`
	Binary   bool    `json:"binary"`
	Size     int64   `json:"size"`
	Mtime    float64 `json:"mtime"`
	Readonly bool    `json:"readonly"`
}

// FS handles file, explorer and operating-system requests.
func (s *Service) FS(ctx context.Context, name string, p json.RawMessage) (any, error) {
	req := struct {
		Path      string  `json:"path"`
		Content   *string `json:"content"`
		Encoding  string  `json:"encoding"`
		BOM       bool    `json:"bom"`
		From      string  `json:"from"`
		To        string  `json:"to"`
		Overwrite bool    `json:"overwrite"`
		UseTrash  bool    `json:"useTrash"`
		Target    string  `json:"target"`
	}{UseTrash: true}
	if err := rpc.Decode(p, &req); err != nil {
		return nil, err
	}
	path := req.Path
	switch name {
	case "rename", "copy":
		return nil, transfer(ctx, req.From, req.To, name == "copy", req.Overwrite)
	case "openExternal":
		if req.Target == "" || strings.ContainsRune(req.Target, 0) {
			return nil, rpc.Fail("invalidParams", "invalid target")
		}
		return nil, openExternal(ctx, req.Target)
	case "readDir", "stat", "readFile", "readBinary", "writeFile", "appendFile", "createFile", "createDir", "delete", "reveal":
		if path == "" || strings.ContainsRune(path, 0) {
			return nil, rpc.Fail("invalidParams", "invalid path")
		}
	}
	switch name {
	case "readDir":
		return readDir(ctx, path)
	case "stat":
		return stat(path), nil
	case "readFile", "readBinary":
		return readFile(path, name == "readBinary")
	case "createDir":
		return nil, os.MkdirAll(path, 0o777)
	case "createFile", "writeFile", "appendFile":
		if name != "createFile" && req.Content == nil {
			return nil, rpc.Fail("invalidParams", "missing content")
		}
		if err := os.MkdirAll(filepath.Dir(path), 0o777); err != nil {
			return nil, err
		}
		if name == "writeFile" {
			if err := os.WriteFile(path, Encode(*req.Content, req.Encoding, req.BOM), 0o666); err != nil {
				return nil, err
			}
			return stat(path), nil
		}
		mode := os.O_EXCL
		if name == "appendFile" {
			mode = os.O_APPEND
		}
		f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|mode, 0o666)
		if err != nil {
			return nil, err
		}
		if name == "appendFile" {
			_, err = f.WriteString(*req.Content)
		}
		if closeErr := f.Close(); err == nil {
			err = closeErr
		}
		return nil, err
	case "delete":
		return nil, deletePath(ctx, path, req.UseTrash)
	case "reveal":
		return nil, reveal(ctx, path)
	default:
		return nil, rpc.Unknown(name)
	}
}

func mtime(meta os.FileInfo) float64 {
	t := meta.ModTime()
	return max(0, float64(t.Unix())*1000+float64(t.Nanosecond())/1e6)
}

func readonly(meta os.FileInfo) bool { return meta.Mode().Perm()&0o222 == 0 }

// describe follows a link for kind and permissions, retaining the literal link text even if broken.
func describe(path string, meta os.FileInfo) (attributes, os.FileInfo) {
	a := attributes{Kind: "other", Symlink: meta.Mode()&os.ModeSymlink != 0}
	if a.Symlink {
		a.SymlinkTarget, _ = os.Readlink(path)
		if target, err := os.Stat(path); err == nil {
			meta = target
		}
	} else if meta.Mode().IsRegular() {
		a.Links = hardLinks(meta)
	}
	switch {
	case meta.IsDir():
		a.Kind = "dir"
	case meta.Mode().IsRegular():
		a.Kind = "file"
	}
	a.Readonly = readonly(meta)
	return a, meta
}

func stat(path string) *fileStat {
	info, err := os.Lstat(path)
	if err != nil {
		return nil
	}
	a, meta := describe(path, info)
	return &fileStat{attributes: a, Size: meta.Size(), Mtime: mtime(meta)}
}

func readDir(ctx context.Context, path string) ([]dirEntry, error) {
	dir, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	items, err := dir.ReadDir(-1)
	if err != nil {
		return nil, err
	}
	entries := make([]dirEntry, 0, len(items))
	for _, item := range items {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		meta, err := item.Info()
		if err != nil {
			continue // The entry may have disappeared while listing its parent.
		}
		var link string
		if meta.Mode()&os.ModeSymlink != 0 {
			link = filepath.Join(path, item.Name())
		}
		a, _ := describe(link, meta)
		entries = append(entries, dirEntry{Name: item.Name(), attributes: a})
	}
	return entries, nil
}

func readFile(path string, raw bool) (any, error) {
	meta, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if meta.IsDir() && !raw {
		return nil, rpc.Fail("isDirectory", path+" is a directory")
	}
	if !meta.Mode().IsRegular() {
		return nil, rpc.Fail("io", path+" is not a regular file")
	}
	if meta.Size() > maxFileSize {
		return nil, rpc.Fail("tooLarge", path+" is larger than 64 MiB")
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	// Bound the actual read too, since the file can grow after Stat.
	var data bytes.Buffer
	data.Grow(int(meta.Size()) + bytes.MinRead)
	if _, err := data.ReadFrom(io.LimitReader(f, maxFileSize+1)); err != nil {
		return nil, err
	}
	if data.Len() > maxFileSize {
		return nil, rpc.Fail("tooLarge", path+" is larger than 64 MiB")
	}
	if raw {
		return base64.StdEncoding.EncodeToString(data.Bytes()), nil
	}
	result := fileContent{Size: int64(data.Len()), Mtime: mtime(meta), Readonly: readonly(meta)}
	result.Content, result.Encoding, result.BOM, result.Binary = Decode(data.Bytes())
	return result, nil
}

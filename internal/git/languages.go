package git

import (
	"bytes"
	"cmp"
	"context"
	"io"
	"maps"
	"os"
	"path"
	"runtime"
	"slices"
	"strings"
	"sync"
)

type language struct {
	Ext   string `json:"ext"`
	Files int    `json:"files"`
	Lines uint64 `json:"lines"`
	Bytes uint64 `json:"bytes"`
}

func extensionOf(rel string) string {
	name := path.Base(rel)
	if dot := strings.LastIndexByte(name, '.'); dot > 0 {
		return strings.ToLower(name[dot+1:])
	}
	return name
}

func languages(ctx context.Context, repo string) ([]language, error) {
	listing, err := run(ctx, repo, []string{"ls-files", "-z"}, nil)
	if err != nil {
		return nil, err
	}
	if listing == "" {
		return []language{}, nil
	}
	root, err := os.OpenRoot(repo)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	paths := strings.Split(strings.TrimSuffix(listing, "\x00"), "\x00")
	workers := min(runtime.GOMAXPROCS(0), len(paths))
	byExt := make(map[string]language)
	var mu sync.Mutex
	var wg sync.WaitGroup
	for i := range workers {
		wg.Go(func() {
			var buf []byte
			local := make(map[string]language)
			for j := i; j < len(paths) && ctx.Err() == nil; j += workers {
				rel := paths[j]
				info, err := root.Stat(rel)
				if err != nil || !info.Mode().IsRegular() || info.Size() > 2<<20 {
					continue
				}
				f, err := root.Open(rel)
				if err != nil {
					continue
				}
				size := int(info.Size())
				buf = slices.Grow(buf[:0], size)[:size]
				_, err = io.ReadFull(f, buf)
				f.Close()
				if err != nil || bytes.IndexByte(buf[:min(size, 8192)], 0) >= 0 {
					continue
				}
				lines := bytes.Count(buf, []byte{'\n'})
				if size != 0 && buf[size-1] != '\n' {
					lines++
				}
				ext := extensionOf(rel)
				l := local[ext]
				l.Files++
				l.Lines += uint64(lines)
				l.Bytes += uint64(size)
				local[ext] = l
			}
			mu.Lock()
			for ext, l := range local {
				total := byExt[ext]
				total.Ext = ext
				total.Files += l.Files
				total.Lines += l.Lines
				total.Bytes += l.Bytes
				byExt[ext] = total
			}
			mu.Unlock()
		})
	}
	wg.Wait()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	out := slices.AppendSeq(make([]language, 0, len(byExt)), maps.Values(byExt))
	slices.SortFunc(out, func(a, b language) int {
		return cmp.Or(cmp.Compare(b.Lines, a.Lines), strings.Compare(a.Ext, b.Ext))
	})
	return out, nil
}

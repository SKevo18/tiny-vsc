package files

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"time"

	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

const (
	maxVersions = 64
	maxSnapshot = 4 << 20
)

type historyEntry struct {
	ID     string `json:"id"`
	Time   int64  `json:"time"`
	Size   int    `json:"size"`
	Source string `json:"source"`
	Hash   string `json:"hash"`
}

type historyIndex struct {
	Path    string         `json:"path"`
	Entries []historyEntry `json:"entries"`
}

var historyID = regexp.MustCompile(`^[a-zA-Z0-9-]+$`)

// History records and retrieves distinct saved versions of a document, oldest first.
func (s *Service) History(_ context.Context, name string, p json.RawMessage) (any, error) {
	if name != "list" && name != "add" && name != "read" {
		return nil, rpc.Unknown(name)
	}
	req := struct {
		Path    *string `json:"path"`
		ID      string  `json:"id"`
		Content *string `json:"content"`
		Source  string  `json:"source"`
	}{Source: "save"}
	if err := rpc.Decode(p, &req); err != nil {
		return nil, err
	}
	if req.Path == nil {
		return nil, rpc.Fail("invalidParams", "missing path")
	}
	sum := sha256.Sum256([]byte(*req.Path))
	dir := filepath.Join(s.paths.DataDir, "history", hex.EncodeToString(sum[:12]))
	switch name {
	case "add":
		if req.Content == nil {
			return nil, rpc.Fail("invalidParams", "missing content")
		}
		if len(*req.Content) > maxSnapshot {
			return nil, nil
		}
		// Keep concurrent saves from replacing each other's index updates.
		s.historyMu.Lock()
		defer s.historyMu.Unlock()
		return addVersion(dir, *req.Path, *req.Content, req.Source)
	case "list":
		return loadIndex(dir).Entries, nil
	}
	if !historyID.MatchString(req.ID) {
		return nil, rpc.Fail("invalidParams", "invalid history id")
	}
	return readUTF8(filepath.Join(dir, req.ID+".txt"))
}

func loadIndex(dir string) historyIndex {
	var index historyIndex
	data, err := os.ReadFile(filepath.Join(dir, "index.json"))
	if err != nil || json.Unmarshal(data, &index) != nil || index.Entries == nil {
		return historyIndex{Entries: []historyEntry{}}
	}
	return index
}

func addVersion(dir, path, content, source string) (any, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	index := loadIndex(dir)
	data := []byte(content)
	sum := sha256.Sum256(data)
	hash := hex.EncodeToString(sum[:])
	now := time.Now().UnixMilli()
	if n := len(index.Entries); n > 0 {
		last := index.Entries[n-1]
		if last.Hash == hash {
			return nil, nil
		}
		// A rapid save and undo must not reuse the first snapshot's ID.
		now = max(now, last.Time+1)
	}
	entry := historyEntry{
		ID: fmt.Sprintf("%d-%s", now, hash[:8]), Time: now,
		Size: len(data), Source: source, Hash: hash,
	}
	index.Path = path
	index.Entries = append(index.Entries, entry)
	prune := max(0, len(index.Entries)-maxVersions)
	old := index.Entries[:prune]
	index.Entries = index.Entries[prune:]
	encoded, err := json.Marshal(index)
	if err != nil {
		return nil, err
	}
	snapshot := filepath.Join(dir, entry.ID+".txt")
	if err := writeAtomic(snapshot, data); err != nil {
		return nil, err
	}
	if err := writeAtomic(filepath.Join(dir, "index.json"), encoded); err != nil {
		return nil, errors.Join(err, os.Remove(snapshot))
	}
	for _, v := range old {
		if historyID.MatchString(v.ID) {
			if err := os.Remove(filepath.Join(dir, v.ID+".txt")); err != nil && !errors.Is(err, os.ErrNotExist) {
				slog.Debug("cannot prune local history", "error", err)
			}
		}
	}
	return entry, nil
}

// Package extensions manages installed VS Code extensions, Open VSX and webview resources.
package extensions

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

// Service shares installations, the marketplace cache and registered webviews across windows.
type Service struct {
	dir       string
	installs  sync.RWMutex
	client    *http.Client
	version   string
	controlMu sync.Mutex
	control   controlList
	fetched   time.Time
	viewsMu   sync.RWMutex
	views     map[string]webview
}

// New uses the editor's State/extensions directory, independently of VS Code's installations.
func New(paths rpc.Paths, version string) *Service {
	return &Service{dir: filepath.Join(paths.DataDir, "extensions"), client: registryClient, version: version, views: make(map[string]webview)}
}

// Extensions handles the extensions.* RPCs. The frontend activates the returned manifest immediately.
func (s *Service) Extensions(ctx context.Context, name string, p json.RawMessage) (any, error) {
	switch name {
	case "list":
		s.installs.RLock()
		defer s.installs.RUnlock()
		return listDir(s.dir, nil), nil
	case "vscodeInstalled":
		home, err := os.UserHomeDir()
		if err != nil {
			return []installed{}, nil
		}
		dir := filepath.Join(home, ".vscode", "extensions")
		return listDir(dir, readObject(filepath.Join(dir, ".obsolete"))), nil
	case "installVsix", "installFromFolder":
		var params struct {
			Path string `json:"path"`
		}
		if err := rpc.Decode(p, &params); err != nil {
			return nil, err
		}
		if params.Path == "" {
			return nil, rpc.Fail("invalidParams", "path is required")
		}
		if name == "installFromFolder" {
			return s.installFolder(ctx, params.Path)
		}
		file, err := os.Open(params.Path)
		if err != nil {
			return nil, err
		}
		defer file.Close()
		return s.installVSIX(ctx, file, "")
	case "uninstall":
		var params struct {
			ID string `json:"id"`
		}
		if err := rpc.Decode(p, &params); err != nil {
			return nil, err
		}
		if params.ID == "" {
			return nil, rpc.Fail("invalidParams", "id is required")
		}
		s.installs.Lock()
		defer s.installs.Unlock()
		return s.uninstall(params.ID)
	case "openVsxSearch":
		params := searchParams{Size: 30}
		if err := rpc.Decode(p, &params); err != nil {
			return nil, err
		}
		return s.getJSON(ctx, params.url())
	case "openVsxDetails", "openVsxInstall":
		var params registryParams
		if err := rpc.Decode(p, &params); err != nil {
			return nil, err
		}
		address, err := params.url()
		if err != nil {
			return nil, err
		}
		metadata, err := s.getJSON(ctx, address)
		if err != nil {
			return nil, err
		}
		if name == "openVsxInstall" {
			return s.download(ctx, params.Namespace+"."+params.Name, metadata)
		}
		return s.details(ctx, metadata), nil
	case "openVsxLatest":
		var params struct {
			IDs []string `json:"ids"`
		}
		if err := rpc.Decode(p, &params); err != nil {
			return nil, err
		}
		if params.IDs == nil {
			return nil, rpc.Fail("invalidParams", "ids are required")
		}
		return s.latest(ctx, params.IDs)
	case "controlList":
		return s.controlList(ctx)
	default:
		return nil, rpc.Unknown(name)
	}
}

type installed struct {
	ID       string         `json:"id"`
	Path     string         `json:"path"`
	Manifest map[string]any `json:"manifest"`
}

const maxManifest = 16 << 20

func readObject(path string) map[string]any {
	f, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxManifest+1))
	if err != nil || len(data) > maxManifest {
		return nil
	}
	var object map[string]any
	if json.Unmarshal(bytes.TrimLeft(data, "\ufeff"), &object) != nil {
		return nil
	}
	return object
}

// Only whole strings of the form %key% are localized. VS Code also accepts annotated messages.
func resolve(value any, nls map[string]any) any {
	switch v := value.(type) {
	case string:
		if len(v) >= 2 && v[0] == '%' && v[len(v)-1] == '%' {
			message := nls[v[1:len(v)-1]]
			if entry, ok := message.(map[string]any); ok {
				message = entry["message"]
			}
			if text, ok := message.(string); ok {
				return text
			}
		}
	case []any:
		for i, item := range v {
			v[i] = resolve(item, nls)
		}
	case map[string]any:
		for k, item := range v {
			v[k] = resolve(item, nls)
		}
	}
	return value
}

// These components are also used in directory names and registry URLs, never as paths.
func validPart(part string) bool {
	if part == "" || part[0] == '.' || strings.HasSuffix(part, ".") {
		return false
	}
	for _, c := range part {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '_' || c == '.') {
			return false
		}
	}
	return true
}

func readManifest(dir string) (installed, error) {
	manifest := readObject(filepath.Join(dir, "package.json"))
	if manifest == nil {
		return installed{}, rpc.Fail("invalidData", "the extension has no valid package.json")
	}
	name, _ := manifest["name"].(string)
	if name == "" {
		return installed{}, rpc.Fail("invalidData", "package.json needs a name")
	}
	if _, present := manifest["publisher"]; !present {
		manifest["publisher"] = "undefined_publisher"
	}
	if _, present := manifest["version"]; !present {
		manifest["version"] = "0.0.0"
	}
	publisher, _ := manifest["publisher"].(string)
	version, _ := manifest["version"].(string)
	if !validPart(name) || !validPart(publisher) || !validPart(strings.ReplaceAll(version, "+", "-")) {
		return installed{}, rpc.Fail("invalidData", "invalid extension name, publisher or version in package.json")
	}
	return installed{ID: strings.ToLower(publisher + "." + name), Path: dir, Manifest: manifest}, nil
}

func (e installed) localize() {
	if nls := readObject(filepath.Join(e.Path, "package.nls.json")); nls != nil {
		resolve(e.Manifest, nls)
	}
}

func (e installed) version() string { return e.Manifest["version"].(string) }

// Compare each numeric part before falling back to its spelling (1.10.0 follows 1.9.2).
func compareVersions(a, b string) int {
	for {
		ai, bi := strings.IndexAny(a, ".-+"), strings.IndexAny(b, ".-+")
		ap, bp := a, b
		if ai >= 0 {
			ap = a[:ai]
		}
		if bi >= 0 {
			bp = b[:bi]
		}
		an, err := strconv.ParseUint(ap, 10, 64)
		if err != nil {
			an = 0
		}
		bn, err := strconv.ParseUint(bp, 10, 64)
		if err != nil {
			bn = 0
		}
		if n := cmp.Compare(an, bn); n != 0 {
			return n
		}
		if n := strings.Compare(ap, bp); n != 0 {
			return n
		}
		if ai < 0 || bi < 0 {
			return cmp.Compare(ai, bi)
		}
		a, b = a[ai+1:], b[bi+1:]
	}
}

func listDir(dir string, obsolete map[string]any) []installed {
	entries, _ := os.ReadDir(dir)
	found := make([]installed, 0, len(entries))
	indices := make(map[string]int, len(entries))
	for _, entry := range entries {
		name := entry.Name()
		if strings.HasPrefix(name, ".") || obsolete[name] == true || !entry.IsDir() && entry.Type()&os.ModeSymlink == 0 {
			continue
		}
		e, err := readManifest(filepath.Join(dir, name))
		if err != nil {
			continue
		}
		if i, ok := indices[e.ID]; ok {
			if compareVersions(e.version(), found[i].version()) > 0 {
				found[i] = e
			}
		} else {
			indices[e.ID] = len(found)
			found = append(found, e)
		}
	}
	slices.SortFunc(found, func(a, b installed) int { return strings.Compare(a.ID, b.ID) })
	for _, e := range found {
		e.localize()
	}
	return found
}

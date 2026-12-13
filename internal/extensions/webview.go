package extensions

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"unicode/utf8"

	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

type webview struct {
	html  string
	roots []resourceRoot
}

type resourceRoot struct {
	path string
	info os.FileInfo
}

// Webview updates HTML and localResourceRoots independently or forgets a disposed iframe.
func (s *Service) Webview(_ context.Context, name string, p json.RawMessage) (any, error) {
	if name != "update" && name != "forget" {
		return nil, rpc.Unknown(name)
	}
	var params struct {
		ID    string   `json:"id"`
		HTML  *string  `json:"html"`
		Roots []string `json:"roots"`
	}
	if err := rpc.Decode(p, &params); err != nil {
		return nil, err
	}
	if params.ID == "" || strings.ContainsAny(params.ID, "/\\\x00") {
		return nil, rpc.Fail("invalidParams", "invalid webview id")
	}
	if name == "forget" {
		s.viewsMu.Lock()
		delete(s.views, params.ID)
		s.viewsMu.Unlock()
		return nil, nil
	}
	var roots []resourceRoot
	for _, path := range params.Roots {
		if path == "" {
			continue
		}
		canonical, err := filepath.EvalSymlinks(path)
		if err != nil {
			continue
		}
		canonical, err = filepath.Abs(canonical)
		if err != nil {
			continue
		}
		// Store the directory's identity, not a long-lived handle that locks it on Windows.
		dir, err := os.Open(canonical)
		if err != nil {
			continue
		}
		info, err := dir.Stat()
		dir.Close()
		if err == nil && info.IsDir() {
			roots = append(roots, resourceRoot{canonical, info})
		}
	}
	s.viewsMu.Lock()
	entry := s.views[params.ID]
	if params.HTML != nil {
		entry.html = *params.HTML
	}
	if params.Roots != nil {
		entry.roots = roots
	}
	s.views[params.ID] = entry
	s.viewsMu.Unlock()
	return nil, nil
}

// ServeHTTP serves /webview/<id>/ and /webview/<id>/<absolute path> after bridge authentication.
func (s *Service) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("Cache-Control", "no-cache")
	h.Set("Access-Control-Allow-Origin", "*")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Type", "text/plain; charset=utf-8")
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		h.Set("Allow", "GET, HEAD")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	// net/http has already percent-decoded Path exactly once. A literal %2F in a filename
	// must not be interpreted as another separator.
	path, ok := strings.CutPrefix(r.URL.Path, "/webview/")
	if !ok || !utf8.ValidString(path) || strings.ContainsRune(path, 0) {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	id, rest, _ := strings.Cut(path, "/")
	s.viewsMu.RLock()
	entry, found := s.views[id]
	s.viewsMu.RUnlock()
	if !found {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	if rest == "" {
		h.Set("Content-Type", "text/html; charset=utf-8")
		if r.Method != http.MethodHead {
			io.WriteString(w, entry.html)
		}
		return
	}
	file, canonical, status := openResource(entry.roots, rest)
	if file == nil {
		w.WriteHeader(status)
		return
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	h.Set("Content-Type", resourceMIME(canonical))
	http.ServeContent(w, r, info.Name(), info.ModTime(), file)
}

func openResource(roots []resourceRoot, path string) (*os.File, string, int) {
	if runtime.GOOS == "windows" {
		// The URI of a drive path starts with C:/ or c%3A/. Never resolve a device or UNC
		// name supplied by an iframe, or an alternate data stream on a permitted file.
		path = filepath.FromSlash(strings.TrimLeft(path, "/"))
		if !filepath.IsAbs(path) || len(filepath.VolumeName(path)) != 2 || strings.Contains(path[2:], ":") {
			return nil, "", http.StatusForbidden
		}
	} else {
		path = "/" + path
	}
	canonical, err := filepath.EvalSymlinks(path)
	if err != nil {
		return nil, "", http.StatusNotFound
	}
	for _, root := range roots {
		relative, err := filepath.Rel(root.path, canonical)
		if err != nil || !filepath.IsLocal(relative) {
			continue
		}
		// Check the opened directory against the registered identity. Root.Open also prevents
		// a symlink swap between canonicalization and opening the file from escaping the root.
		dir, err := os.OpenRoot(root.path)
		if err != nil {
			return nil, "", http.StatusNotFound
		}
		defer dir.Close()
		info, err := dir.Stat(".")
		if err != nil || !os.SameFile(info, root.info) {
			return nil, "", http.StatusForbidden
		}
		info, err = dir.Stat(relative)
		if err != nil || !info.Mode().IsRegular() {
			return nil, "", http.StatusNotFound
		}
		file, err := dir.Open(relative)
		if err != nil {
			return nil, "", http.StatusNotFound
		}
		return file, canonical, http.StatusOK
	}
	return nil, "", http.StatusForbidden
}

// Keep these types independent of the OS registry, especially for JavaScript modules and fonts.
var resourceTypes = map[string]string{
	".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".cjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8", ".json": "application/json", ".map": "application/json",
	".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
	".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif", ".ico": "image/x-icon", ".bmp": "image/bmp",
	".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf", ".wasm": "application/wasm",
	".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".mp4": "video/mp4", ".webm": "video/webm",
	".txt": "text/plain; charset=utf-8", ".md": "text/plain; charset=utf-8", ".xml": "application/xml", ".pdf": "application/pdf",
}

func resourceMIME(path string) string {
	if mime := resourceTypes[strings.ToLower(filepath.Ext(path))]; mime != "" {
		return mime
	}
	return "application/octet-stream"
}

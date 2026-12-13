package extensions

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func resourceURL(path string) string {
	path = strings.TrimLeft(filepath.ToSlash(strings.TrimPrefix(path, `\\?\`)), "/")
	return "/webview/panel/" + strings.ReplaceAll((&url.URL{Path: path}).EscapedPath(), ":", "%3A")
}

func getResource(s *Service, target string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, target, nil))
	return rec
}

func TestWebviewResources(t *testing.T) {
	s := service(t)
	base := t.TempDir()
	root := filepath.Join(base, "my ext")
	write(t, filepath.Join(root, "style.css"), "body{}")
	write(t, filepath.Join(root, "literal%2Fname.txt"), "literal")
	write(t, filepath.Join(base, "secret.txt"), "no")
	write(t, filepath.Join(base, "my ext sibling", "secret.txt"), "no")
	_, err := s.Webview(t.Context(), "update", params(t, map[string]any{"id": "panel", "roots": []string{root}}))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Webview(t.Context(), "update", json.RawMessage(`{"id":"panel","html":"<html></html>"}`)); err != nil {
		t.Fatal(err)
	}
	if got := getResource(s, "/webview/panel/?v=2"); got.Code != 200 || got.Body.String() != "<html></html>" || got.Header().Get("Content-Type") != "text/html; charset=utf-8" {
		t.Fatalf("html = %v %q", got.Code, got.Body)
	}
	css := resourceURL(filepath.Join(root, "style.css"))
	if got := getResource(s, css+"?v=1"); got.Code != 200 || got.Header().Get("Content-Type") != "text/css; charset=utf-8" || got.Body.String() != "body{}" {
		t.Fatalf("css = %v %q", got.Code, got.Body)
	}
	if got := getResource(s, resourceURL(filepath.Join(root, "literal%2Fname.txt"))); got.Code != 200 || got.Body.String() != "literal" {
		t.Fatalf("literal = %v %q", got.Code, got.Body)
	}
	for _, suffix := range []string{"/../secret.txt", "/..%2Fsecret.txt", "/%2e%2e/secret.txt", "%20sibling/secret.txt"} {
		if got := getResource(s, resourceURL(root)+suffix); got.Code != 403 || got.Body.Len() != 0 {
			t.Errorf("%q returned %d %q", suffix, got.Code, got.Body)
		}
	}
	if runtime.GOOS != "windows" {
		if err := os.Symlink(filepath.Join(base, "secret.txt"), filepath.Join(root, "link.txt")); err != nil {
			t.Fatal(err)
		}
		if got := getResource(s, resourceURL(root)+"/link.txt"); got.Code != 403 {
			t.Errorf("symlink returned %d", got.Code)
		}
	}
	for _, target := range []string{resourceURL(root) + "/missing.css", resourceURL(root) + "/%FF", "/webview/unknown/"} {
		if got := getResource(s, target); got.Code != 404 {
			t.Errorf("%q returned %d", target, got.Code)
		}
	}
	if _, err := s.Webview(t.Context(), "update", json.RawMessage(`{"id":"panel","roots":[]}`)); err != nil {
		t.Fatal(err)
	}
	if got := getResource(s, css); got.Code != 403 {
		t.Fatalf("cleared roots returned %d", got.Code)
	}
	if got := getResource(s, "/webview/panel/"); got.Body.String() != "<html></html>" {
		t.Fatalf("lost HTML after roots-only update: %q", got.Body)
	}
	if _, err := s.Webview(t.Context(), "forget", json.RawMessage(`{"id":"panel"}`)); err != nil {
		t.Fatal(err)
	}
	if got := getResource(s, "/webview/panel/"); got.Code != 404 {
		t.Fatalf("forgotten view returned %d", got.Code)
	}
}

func TestWebviewRootCannotBeReplaced(t *testing.T) {
	s := service(t)
	base := t.TempDir()
	root := filepath.Join(base, "root")
	write(t, filepath.Join(root, "file.txt"), "allowed")
	if _, err := s.Webview(t.Context(), "update", params(t, map[string]any{"id": "panel", "roots": []string{root}})); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(root, filepath.Join(base, "old")); err != nil {
		t.Fatal(err)
	}
	write(t, filepath.Join(root, "file.txt"), "other directory")
	if got := getResource(s, resourceURL(root)+"/file.txt"); got.Code != 403 {
		t.Fatalf("replaced root returned %d %q", got.Code, got.Body)
	}
}

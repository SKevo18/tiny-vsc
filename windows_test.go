package main

import (
	"path/filepath"
	"testing"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func TestInnermostFolder(t *testing.T) {
	dir := t.TempDir()
	windows := map[string]*windowState{
		"outer":   {root: filepath.Join(dir, "proj")},
		"inner":   {root: filepath.Join(dir, "proj", "sub")},
		"sibling": {root: filepath.Join(dir, "project2")},
		"empty":   {},
	}
	for path, want := range map[string]string{"proj/sub/main.go": "inner", "proj/README.md": "outer", "project2/x.go": "sibling", "projects/x.go": ""} {
		if got := innermost(windows, filepath.Join(dir, path)); got != want {
			t.Errorf("opening %s chose %q, want %q", path, got, want)
		}
	}
}

func TestBackgroundIsOpaque(t *testing.T) {
	for _, value := range []string{"#aBc", "#AABBcc", " #aabbcc00 "} {
		if bg, ok := color(value); !ok || bg != application.NewRGB(0xaa, 0xbb, 0xcc) {
			t.Errorf("%q produced %v, valid %t", value, bg, ok)
		}
	}
	for _, value := range []string{"aaa", "#xxx", "#12345", "#123456zz"} {
		if _, ok := color(value); ok {
			t.Errorf("accepted %q", value)
		}
	}
}

package extensions

import (
	"archive/zip"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

const manifest = `{"name":"demo","publisher":"Acme","version":"1.2.0","displayName":"%displayName%","contributes":{"commands":[{"command":"demo.run","title":"%run.title%"}]}}`

func service(t *testing.T) *Service {
	t.Helper()
	return New(rpc.Paths{DataDir: t.TempDir()}, "test")
}

func params(t *testing.T, value any) json.RawMessage {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func write(t *testing.T, path, data string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(data), 0644); err != nil {
		t.Fatal(err)
	}
}

func vsix(t *testing.T, entries map[string]string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "demo.vsix")
	file, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	writer := zip.NewWriter(file)
	for name, data := range entries {
		header := &zip.FileHeader{Name: name, Method: zip.Deflate}
		if strings.HasSuffix(name, "bin/server") {
			header.SetMode(0755)
		}
		entry, err := writer.CreateHeader(header)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.WriteString(entry, data); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}
	return path
}

func install(t *testing.T, s *Service, entries map[string]string) installed {
	t.Helper()
	got, err := s.Extensions(t.Context(), "installVsix", params(t, map[string]string{"path": vsix(t, entries)}))
	if err != nil {
		t.Fatal(err)
	}
	return got.(installed)
}

func TestInstallVSIX(t *testing.T) {
	s := service(t)
	e := install(t, s, map[string]string{
		"extension.vsixmanifest":                  "<xml/>",
		"extension/package.json":                  manifest,
		"extension/syntaxes/demo.tmLanguage.json": "{}",
		"extension/bin/server":                    "server",
		"extension/../evil.txt":                   "outside",
		`extension/..\evil.txt`:                   "outside",
		"extension/../../evil.txt":                "outside",
	})
	if e.ID != "acme.demo" || e.Path != filepath.Join(s.dir, "acme.demo-1.2.0") {
		t.Fatalf("unexpected install: %+v", e)
	}
	data, err := os.ReadFile(filepath.Join(e.Path, "syntaxes", "demo.tmLanguage.json"))
	if err != nil || string(data) != "{}" {
		t.Fatalf("syntax = %q, %v", data, err)
	}
	if info, err := os.Stat(filepath.Join(e.Path, "bin", "server")); err != nil || runtime.GOOS != "windows" && info.Mode()&0111 == 0 {
		t.Fatalf("server is not executable: %v, %v", info, err)
	}
	for _, path := range []string{filepath.Join(e.Path, "extension.vsixmanifest"), filepath.Join(s.dir, "evil.txt"), filepath.Join(filepath.Dir(s.dir), "evil.txt")} {
		if _, err := os.Stat(path); !errors.Is(err, fs.ErrNotExist) {
			t.Fatalf("unexpected file %s: %v", path, err)
		}
	}
	if got := listDir(s.dir, nil); len(got) != 1 || got[0].ID != e.ID {
		t.Fatalf("list = %+v", got)
	}
}

func TestReinstallAndUninstall(t *testing.T) {
	s := service(t)
	old := install(t, s, map[string]string{"extension/package.json": manifest})
	install(t, s, map[string]string{"extension/package.json": strings.Replace(manifest, "1.2.0", "1.10.0", 1)})
	if got := listDir(s.dir, nil); len(got) != 1 || got[0].version() != "1.10.0" {
		t.Fatalf("list = %+v", got)
	}
	if _, err := os.Stat(old.Path); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("old version still present: %v", err)
	}
	count, err := s.Extensions(t.Context(), "uninstall", json.RawMessage(`{"id":"Acme.Demo"}`))
	if err != nil || count != 1 || len(listDir(s.dir, nil)) != 0 {
		t.Fatalf("uninstall = %v, %v", count, err)
	}
}

func TestRejectInvalidManifestAndCleanStaging(t *testing.T) {
	s := service(t)
	for _, data := range []string{"", `{"version":"1.0"}`, `{"name":"../outside"}`, `{"name":"x","publisher":"C:/dir"}`, `{"name":"x","version":"..\\..\\escape"}`} {
		entries := map[string]string{"extension/readme.md": "hi"}
		if data != "" {
			entries["extension/package.json"] = data
		}
		_, err := s.Extensions(t.Context(), "installVsix", params(t, map[string]string{"path": vsix(t, entries)}))
		if err == nil || rpc.ErrorOf(err).Code != "invalidData" {
			t.Fatalf("installing %q: %v", data, err)
		}
		if files, err := os.ReadDir(s.dir); err != nil || len(files) != 0 {
			t.Fatalf("files after failed install: %v, %v", files, err)
		}
	}
}

func TestFolderAndLocalization(t *testing.T) {
	s := service(t)
	dir := t.TempDir()
	write(t, filepath.Join(dir, "package.json"), "\ufeff"+manifest)
	write(t, filepath.Join(dir, "package.nls.json"), `{"displayName":"Demo Tools","run.title":{"message":"Run Demo","comment":["shown in the palette"]}}`)
	write(t, filepath.Join(dir, ".git", "config"), "private")
	result, err := s.Extensions(t.Context(), "installFromFolder", params(t, map[string]string{"path": dir}))
	if err != nil {
		t.Fatal(err)
	}
	e := result.(installed)
	command := e.Manifest["contributes"].(map[string]any)["commands"].([]any)[0].(map[string]any)
	if e.Manifest["displayName"] != "Demo Tools" || command["title"] != "Run Demo" || command["command"] != "demo.run" {
		t.Fatalf("resolved manifest: %v", e.Manifest)
	}
	if _, err := os.Stat(filepath.Join(e.Path, ".git")); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("unexpected .git: %v", err)
	}
}

func TestMissingPublisherAndVersion(t *testing.T) {
	e := install(t, service(t), map[string]string{"extension/package.json": `{"name":"sigs"}`})
	if e.ID != "undefined_publisher.sigs" || e.Manifest["publisher"] != "undefined_publisher" || e.version() != "0.0.0" {
		t.Fatalf("installed = %+v", e)
	}
}

func TestVSCodeObsoleteAndNewestDuplicate(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	dir := filepath.Join(home, ".vscode", "extensions")
	for _, v := range []string{"1.9.2", "1.10.0", "3.0.0"} {
		write(t, filepath.Join(dir, "acme.demo-"+v, "package.json"), strings.Replace(manifest, "1.2.0", v, 1))
	}
	write(t, filepath.Join(dir, ".obsolete"), `{"acme.demo-3.0.0":true,"acme.demo-1.10.0":false}`)
	result, err := service(t).Extensions(t.Context(), "vscodeInstalled", nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := result.([]installed); len(got) != 1 || got[0].version() != "1.10.0" {
		t.Fatalf("installed = %+v", got)
	}
}

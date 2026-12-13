package extensions

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

func object(t *testing.T, data string) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal([]byte(data), &m); err != nil {
		t.Fatal(err)
	}
	return m
}

func TestDownloadForPlatform(t *testing.T) {
	specific := object(t, `{"files":{"download":"alpine"},"downloads":{"alpine-arm64":"alpine","darwin-arm64":"mac","linux-x64":"linux"}}`)
	for _, tc := range []struct {
		metadata     map[string]any
		target, want string
	}{
		{specific, "darwin-arm64", "mac"},
		{specific, "win32-x64", ""},
		{object(t, `{"files":{"download":"alpine"},"downloads":{"alpine-arm64":"alpine","universal":"any"}}`), "darwin-arm64", "any"},
		{object(t, `{"files":{"download":"any"}}`), "darwin-arm64", "any"},
	} {
		if got := downloadURL(tc.metadata, tc.target); got != tc.want {
			t.Errorf("downloadURL(%v, %q) = %q, want %q", tc.metadata, tc.target, got, tc.want)
		}
	}
}

func TestRegistryURLValidationAndQuery(t *testing.T) {
	for _, part := range []string{"", ".", "..", "x/y", "x\\y", "%2f", "foo?x=1"} {
		p := registryParams{Namespace: "acme", Name: "demo", Version: &part}
		if _, err := p.url(); err == nil || rpc.ErrorOf(err).Code != "invalidParams" {
			t.Fatalf("version %q: %v", part, err)
		}
	}
	u, err := url.Parse((searchParams{Query: "a & b+c", Offset: 23, Size: 500}).url())
	if err != nil {
		t.Fatal(err)
	}
	q := u.Query()
	if q.Get("query") != "a & b+c" || q.Get("offset") != "23" || q.Get("size") != "100" || q.Get("sortBy") != "relevance" || q.Get("sortOrder") != "desc" {
		t.Fatalf("search query = %s", u.RawQuery)
	}
}

func TestLatestReleaseAndReplacement(t *testing.T) {
	latest, ok := parseRelease(object(t, `{
		"namespace":"silvenon","name":"mdx","version":"0.1.1","preRelease":false,"deprecated":true,
		"replacement":{"displayName":"MDX","url":"https://open-vsx.org/extension/unifiedjs/vscode-mdx"}
	}`))
	if !ok || latest.Version != "0.1.1" || !latest.Deprecated || latest.PreRelease {
		t.Fatalf("latest = %+v", latest)
	}
	r := latest.Replacement
	if r == nil || r.ID != "unifiedjs.vscode-mdx" || r.DisplayName != "MDX" {
		t.Fatalf("replacement = %+v", r)
	}
	current, ok := parseRelease(object(t, `{"namespace":"redhat","name":"java","version":"1.59.0","preRelease":true,"deprecated":false,"replacement":null}`))
	if !ok || !current.PreRelease || current.Deprecated || current.Replacement != nil {
		t.Fatalf("current = %+v", current)
	}
	if _, ok := parseRelease(object(t, `{"error":"Extension not found"}`)); ok {
		t.Error("parsed missing extension as a release")
	}
	if elsewhere := parseReplacement(object(t, `{"url":"https://example.com/tool"}`)); elsewhere == nil || elsewhere.ID != "" {
		t.Fatalf("external replacement = %+v", elsewhere)
	}
}

func TestControlList(t *testing.T) {
	got := parseControlList(object(t, `{
		"malicious":["Evil.Stealer",3],
		"deprecated":{
			"Old.Plain":true,"Old.Ignored":false,
			"Old.Moved":{"disallowInstall":true,"extension":{"id":"New.Thing","displayName":"New Thing"}},
			"Old.Builtin":{"settings":["editor.bracketPairColorization.enabled"]},
			"Old.Sync":{"disallowInstall":true,"additionalInfo":"Use the built-in Settings Sync."}
		}
	}`))
	want := map[string]deprecation{
		"old.plain":   {},
		"old.moved":   {Replacement: &replacement{ID: "new.thing", DisplayName: "New Thing"}},
		"old.builtin": {Settings: []string{"editor.bracketPairColorization.enabled"}},
		"old.sync":    {AdditionalInfo: "Use the built-in Settings Sync."},
	}
	if !slices.Equal(got.Malicious, []string{"evil.stealer"}) || !reflect.DeepEqual(got.Deprecated, want) {
		t.Fatalf("control list = %+v", got)
	}
	if empty := parseControlList(nil); empty.Malicious == nil || empty.Deprecated == nil || len(empty.Malicious) != 0 || len(empty.Deprecated) != 0 {
		t.Fatalf("empty control list = %+v", empty)
	}
}

func TestDownloadedIdentityAndCleanup(t *testing.T) {
	archive := vsix(t, map[string]string{"extension/package.json": manifest})
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.ServeFile(w, r, archive)
	}))
	defer server.Close()
	s := service(t)
	s.client = server.Client()
	metadata := map[string]any{"files": map[string]any{"download": server.URL}}
	if _, err := s.download(t.Context(), "wrong.id", metadata); err == nil || rpc.ErrorOf(err).Code != "invalidData" {
		t.Fatalf("wrong id: %v", err)
	}
	if got, err := s.download(t.Context(), "Acme.Demo", metadata); err != nil || got.ID != "acme.demo" {
		t.Fatalf("download = %+v, %v", got, err)
	}
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".") {
			t.Fatalf("temporary file left behind: %s", e.Name())
		}
	}
}

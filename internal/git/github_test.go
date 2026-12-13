package git

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

func TestGitHubSignedDownload(t *testing.T) {
	token := rand.Text()
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host == "api.github.com" && r.Header.Get("Authorization") != "Bearer "+token {
			t.Error("API request did not use the configured credential")
		}
		switch r.Host + r.URL.Path {
		case "api.github.com/user":
			w.Header().Set("Content-Type", "application/json")
			io.WriteString(w, `{"login":"test-user","name":null,"avatar_url":"https://example.com/image"}`)
		case "api.github.com/download":
			http.Redirect(w, r, "https://downloads.api.github.com/file", http.StatusFound)
		case "downloads.api.github.com/file":
			if r.Header.Get("Authorization") != "" {
				t.Error("credential forwarded outside the API host")
			}
			io.WriteString(w, "file content")
		default:
			t.Error("unexpected request destination")
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer srv.Close()
	service := New("test")
	// Keep the real API origin checks while confining every connection to the test server.
	transport := srv.Client().Transport.(*http.Transport)
	transport.TLSClientConfig.ServerName = "127.0.0.1"
	transport.DialContext = func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, srv.Listener.Addr().String())
	}
	service.github.client.Transport = transport
	raw, err := json.Marshal(authParams{Token: &token})
	if err != nil {
		t.Fatal(err)
	}
	auth, err := service.GitHub(t.Context(), "auth", raw)
	if err != nil {
		t.Fatal(err)
	}
	user := auth.(map[string]any)
	if user["authenticated"] != true || *user["login"].(*string) != "test-user" || user["source"] != "settings" || user["token"] != nil {
		t.Fatal("expected authenticated user data without a token")
	}
	response, err := service.GitHub(t.Context(), "api", json.RawMessage(`{"path":"/download"}`))
	if err != nil {
		t.Fatal(err)
	}
	if response.(apiResponse).Body != "file content" {
		t.Error("did not receive redirected content")
	}
	for _, path := range []string{"https://api.github.com.invalid/user", "https://api.github.com@other.invalid/user", "http://api.github.com/user"} {
		_, err := service.github.request(t.Context(), apiParams{Method: "GET", Path: path}, token)
		if err == nil || rpc.ErrorOf(err).Code != "invalidParams" {
			t.Errorf("unexpectedly accepted API path %q", path)
		}
	}
}

package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRejectForeignOrUnprivilegedConnections(t *testing.T) {
	b := bridge{token: "editor", viewsToken: "assets", origin: "http://localhost:1420"}
	for _, tc := range []struct {
		path, origin string
		status       int
	}{
		{"/socket?token=editor", "https://foreign.example", 401},
		{"/socket?token=editor", "null", 401},
		{"/socket?token=assets", b.origin, 401},
		{"/socket", b.origin, 401},
		{"/webview/editor/test/index.html", b.origin, 404},
		{"/webview/assets2/test/index.html", b.origin, 404},
	} {
		r := httptest.NewRequest(http.MethodGet, tc.path, nil)
		r.Header.Set("Origin", tc.origin)
		w := httptest.NewRecorder()
		b.ServeHTTP(w, r)
		if w.Code != tc.status {
			t.Errorf("%s from %s returned %d, want %d", tc.path, tc.origin, w.Code, tc.status)
		}
	}
}

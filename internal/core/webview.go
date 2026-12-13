package core

import (
	"crypto/rand"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"time"
)

// ListenViews uses an origin with no Wails bindings and no development socket.
func (c *Core) ListenViews() (base string, closeServer func() error, err error) {
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return "", nil, err
	}
	prefix := "/" + rand.Text()
	srv := &http.Server{Handler: http.StripPrefix(prefix, c.Views), ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 30 * time.Second}
	go func() {
		if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			slog.Error("serving extension views", "err", err)
		}
	}()
	return "http://" + ln.Addr().String() + prefix + "/webview/", srv.Close, nil
}

//go:build unix

package channels

import (
	"encoding/json"
	"net"
	"testing"
)

func TestDebugAdapterUnixSocket(t *testing.T) {
	// Keep the socket name below the platform's sockaddr_un limit.
	t.Chdir(t.TempDir())
	listener, err := net.Listen("unix", "adapter.sock")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	checkDebugSocket(t, listener, "connectPipe", json.RawMessage(`{"path":"adapter.sock"}`))
}

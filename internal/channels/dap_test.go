package channels

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

func TestFreePortIsBindable(t *testing.T) {
	s := New(rpc.Paths{}, nil)
	port, err := s.DAP(t.Context(), "freePort", nil)
	if err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("tcp4", net.JoinHostPort("127.0.0.1", strconv.Itoa(port.(int))))
	if err != nil {
		t.Fatal(err)
	}
	listener.Close()
}

func TestAdapterExitsBeforeListening(t *testing.T) {
	if os.Getenv("TINY_VSC_CHANNEL_TEST") == "early-exit" {
		fmt.Fprintln(os.Stdout, "startup")
		fmt.Fprintln(os.Stderr, "bind failed")
		os.Exit(9)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	logs := make(chan string, 2)
	s := New(rpc.Paths{}, func(topic string, payload any) {
		if topic != "dap.log" {
			t.Errorf("unexpected event %s for failed connect", topic)
			return
		}
		logs <- payload.(logEvent).Line
	})
	t.Cleanup(s.Close)
	// A zero destination port can't connect to an unrelated local server.
	_, err = s.DAP(t.Context(), "connect", params(t, map[string]any{
		"port": 0,
		"spawn": spawnParams{
			Command: exe, Cwd: t.TempDir(), Args: []string{"-test.run=^TestAdapterExitsBeforeListening$"},
			Env: map[string]string{"TINY_VSC_CHANNEL_TEST": "early-exit"},
		},
	}))
	if err == nil || rpc.ErrorOf(err).Code != "failed" || !strings.Contains(err.Error(), "before accepting a connection") {
		t.Fatalf("early adapter exit returned %v", err)
	}
	close(logs)
	seen := map[string]bool{}
	for line := range logs {
		seen[line] = true
	}
	if !seen["startup"] || !seen["bind failed"] {
		t.Fatalf("missing adapter output: %v", seen)
	}
}

func TestCloseStopsIdleAdapter(t *testing.T) {
	if os.Getenv("TINY_VSC_CHANNEL_TEST") == "idle" {
		var b [1]byte
		os.Stdin.Read(b[:])
		os.Exit(1)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	var exit exitEvent
	s := New(rpc.Paths{}, func(topic string, payload any) {
		if topic == "dap.exit" {
			exit = payload.(exitEvent)
		}
	})
	start, err := s.DAP(t.Context(), "start", params(t, spawnParams{
		Command: exe, Cwd: t.TempDir(), Args: []string{"-test.run=^TestCloseStopsIdleAdapter$"},
		Env: map[string]string{"TINY_VSC_CHANNEL_TEST": "idle"},
	}))
	if err != nil {
		t.Fatal(err)
	}
	s.Close()
	if exit.ID != start.(started).ID || exit.Code != nil {
		t.Fatalf("shutdown returned without a stopped adapter exit: %+v", exit)
	}
}

func TestDebugAdapterTCP(t *testing.T) {
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	checkDebugSocket(t, listener, "connect", params(t, map[string]int{"port": listener.Addr().(*net.TCPAddr).Port}))
}

func checkDebugSocket(t *testing.T, listener net.Listener, method string, raw json.RawMessage) {
	t.Helper()
	events := make(chan any, 2)
	s := New(rpc.Paths{}, func(topic string, payload any) {
		if topic != "dap.message" && topic != "dap.exit" {
			t.Errorf("unexpected topic %q", topic)
		}
		events <- payload
	})
	t.Cleanup(s.Close)
	ctx, cancel := context.WithCancel(t.Context())
	result, err := s.DAP(ctx, method, raw)
	cancel()
	if err != nil {
		t.Fatal(err)
	}
	id := result.(started).ID
	server, err := listener.Accept()
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	if err := server.SetDeadline(time.Now().Add(5 * time.Second)); err != nil {
		t.Fatal(err)
	}
	if _, err := s.DAP(t.Context(), "send", params(t, messageEvent{id, `{"seq":1}`})); err != nil {
		t.Fatal(err)
	}
	if message, err := readMessage(bufio.NewReader(server)); err != nil || message != `{"seq":1}` {
		t.Fatalf("read request = %q, %v", message, err)
	}
	if err := writeMessage(bufio.NewWriter(server), `{"request_seq":1}`); err != nil {
		t.Fatal(err)
	}
	select {
	case got := <-events:
		if got != (messageEvent{id, `{"request_seq":1}`}) {
			t.Fatalf("unexpected DAP event %+v", got)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("missing adapter response")
	}
	if _, err := s.DAP(t.Context(), "stop", params(t, result)); err != nil {
		t.Fatal(err)
	}
	select {
	case got := <-events:
		if got != (exitEvent{id, nil}) {
			t.Fatalf("unexpected DAP exit %+v", got)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("stop did not unblock the socket reader")
	}
}

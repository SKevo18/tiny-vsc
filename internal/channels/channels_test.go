package channels

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

func params(t *testing.T, value any) json.RawMessage {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func TestStopSession(t *testing.T) {
	s := New(rpc.Paths{}, nil)
	t.Cleanup(s.Close)
	var contexts []context.Context
	for _, session := range []*string{new("a"), new("b"), nil} {
		ctx, p, err := s.servers.open(session)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { p.finish(ctx, false) })
		contexts = append(contexts, ctx)
	}
	stopped, err := s.LSP(t.Context(), "stopSession", json.RawMessage(`{"session":"a"}`))
	if err != nil || stopped != 1 {
		t.Fatalf("stopSession = %v, %v; want one stopped server", stopped, err)
	}
	for i, ctx := range contexts {
		if (ctx.Err() != nil) != (i == 0) {
			t.Errorf("unexpected stop state for peer %d: %v", i, ctx.Err())
		}
	}
}

func TestSendMissingPeer(t *testing.T) {
	s := New(rpc.Paths{}, nil)
	_, err := s.DAP(t.Context(), "send", json.RawMessage(`{"id":7,"json":"{}"}`))
	if err == nil || rpc.ErrorOf(err).Code != "notRunning" || err.Error() != "debug adapter 7 is not running" {
		t.Fatalf("send to missing peer returned %v", err)
	}
}

func TestWriteBinary(t *testing.T) {
	s := New(rpc.Paths{}, nil)
	path := filepath.Join(t.TempDir(), "nested", "blob.bin")
	write := func(input string) error {
		_, err := s.ExtHost(t.Context(), "writeBinary", params(t, map[string]string{"path": path, "base64": input}))
		return err
	}
	if err := write("AAEC/w=="); err != nil {
		t.Fatal(err)
	}
	if err := write("not base64!"); err == nil || rpc.ErrorOf(err).Code != "invalidParams" || !strings.Contains(err.Error(), "invalid base64") {
		t.Fatalf("invalid base64 returned %v", err)
	}
	if got, err := os.ReadFile(path); err != nil || !bytes.Equal(got, []byte{0, 1, 2, 255}) {
		t.Fatalf("binary contents after rejected edit = %v, %v", got, err)
	}
}

func TestServerOutlivesStartAndDrainsBeforeExit(t *testing.T) {
	// Use this test binary as a child so the same test runs on every platform.
	if os.Getenv("TINY_VSC_CHANNEL_TEST") == "stdio" {
		r := bufio.NewReader(os.Stdin)
		w := bufio.NewWriter(os.Stdout)
		for range 2 {
			message, err := readMessage(r)
			if err != nil || writeMessage(w, message) != nil {
				os.Exit(1)
			}
		}
		fmt.Fprint(os.Stderr, "first\r\nlast")
		os.Exit(17)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	events := make(chan any, 5)
	s := New(rpc.Paths{}, func(topic string, payload any) {
		if !strings.HasPrefix(topic, "lsp.") {
			t.Errorf("unexpected event topic %s", topic)
		}
		events <- payload
	})
	t.Cleanup(s.Close)
	ctx, cancel := context.WithCancel(t.Context())
	result, err := s.LSP(ctx, "start", params(t, spawnParams{
		Command: exe, Cwd: t.TempDir(), Args: []string{"-test.run=^TestServerOutlivesStartAndDrainsBeforeExit$"},
		Env: map[string]string{"TINY_VSC_CHANNEL_TEST": "stdio"},
	}))
	cancel()
	if err != nil {
		t.Fatal(err)
	}
	id := result.(started).ID
	want := []string{`{"text":"` + strings.Repeat("é", 64000) + `"}`, `{"done":true}`}
	for _, message := range want {
		if _, err := s.LSP(t.Context(), "send", params(t, messageEvent{id, message})); err != nil {
			t.Fatal(err)
		}
	}
	var messages, lines []string
	timeout := time.After(5 * time.Second)
	for {
		select {
		case event := <-events:
			switch e := event.(type) {
			case messageEvent:
				messages = append(messages, e.JSON)
			case logEvent:
				lines = append(lines, e.Line)
			case exitEvent:
				if e.ID != id || e.Code == nil || *e.Code != 17 {
					t.Fatalf("unexpected exit event %+v", e)
				}
				if !slices.Equal(messages, want) || !slices.Equal(lines, []string{"first", "last"}) {
					t.Fatalf("process output lost or reordered before exit: %d messages, logs %q", len(messages), lines)
				}
				return
			}
		case <-timeout:
			t.Fatal("server did not exit after both messages")
		}
	}
}

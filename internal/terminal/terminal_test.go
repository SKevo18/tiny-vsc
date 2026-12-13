package terminal

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"strings"
	"testing"
	"time"

	"golang.org/x/term"

	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

func TestCompleteUTF8Prefix(t *testing.T) {
	text := "héllo"
	for _, test := range []struct {
		data string
		want int
	}{
		{text[:2], 1},
		{text, len(text)},
		{"\xff\xfeabc", 5},
	} {
		if got := completeUTF8Prefix([]byte(test.data)); got != test.want {
			t.Errorf("completeUTF8Prefix(%q) = %d, want %d", test.data, got, test.want)
		}
	}
}

func TestStreamSplitRuneAfterInvalidBytes(t *testing.T) {
	r := io.MultiReader(strings.NewReader("\xffa\xf0"), strings.NewReader("\x90"), strings.NewReader("\x8d"), strings.NewReader("\x88!"))
	var text strings.Builder
	stream(r, 1, func(_ string, value any) {
		data := value.(dataEvent).Data
		text.WriteString(data)
	})
	if got, want := text.String(), "\ufffda\U00010348!"; got != want {
		t.Errorf("terminal output = %q, want %q", got, want)
	}
}

func TestSessionOutlivesSpawnAndDrainsBeforeExit(t *testing.T) {
	// Use the test binary as a portable console program with no user startup files.
	if os.Getenv("TINY_VSC_TERMINAL_TEST") == "child" {
		fmt.Println("waiting for input")
		var input string
		if _, err := fmt.Scanln(&input); err != nil {
			t.Fatal(err)
		}
		cols, rows, err := term.GetSize(int(os.Stdout.Fd()))
		if err != nil {
			t.Fatal(err)
		}
		fmt.Printf("result:%s:%dx%d:%s:%s\n", input, cols, rows, os.Getenv("TERM"), os.Getenv("TERM_PROGRAM_VERSION"))
		os.Exit(23)
	}
	t.Setenv("TINY_VSC_SKIP_SHELL_ENV", "1")
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	var output strings.Builder
	ready := make(chan struct{})
	exit := make(chan exitEvent, 1)
	s := New(rpc.Paths{DataDir: t.TempDir()}, func(topic string, payload any) {
		switch topic {
		case "pty.data":
			output.WriteString(payload.(dataEvent).Data)
			if strings.Contains(output.String(), "waiting for input") {
				select {
				case <-ready:
				default:
					close(ready)
				}
			}
		case "pty.exit":
			exit <- payload.(exitEvent)
		}
	}, "test-version")
	t.Cleanup(s.Close)
	raw, err := json.Marshal(map[string]any{
		"cols": 80, "rows": 24, "shell": exe, "args": []string{"-test.run=^TestSessionOutlivesSpawnAndDrainsBeforeExit$"},
		"env": map[string]string{"TERM": "test-term", "TINY_VSC_TERMINAL_TEST": "child"},
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	reply, err := s.PTY(ctx, "spawn", raw)
	cancel()
	if err != nil {
		t.Fatal(err)
	}
	id := reply.(spawned).ID
	select {
	case <-ready:
	case <-exit:
		t.Fatalf("child exited before reading input: %q", output.String())
	case <-time.After(5 * time.Second):
		t.Fatal("terminal never became ready")
	}
	if _, err := s.PTY(t.Context(), "resize", fmt.Appendf(nil, `{"id":%d,"cols":111,"rows":31}`, id)); err != nil {
		t.Fatal(err)
	}
	write := fmt.Appendf(nil, `{"id":%d,"data":"hello\r"}`, id)
	if _, err := s.PTY(t.Context(), "write", write); err != nil {
		t.Fatal(err)
	}
	select {
	case e := <-exit:
		if e.ID != id || e.Code == nil || *e.Code != 23 || !strings.Contains(output.String(), "result:hello:111x31:test-term:test-version") {
			t.Fatalf("unexpected exit %+v and output %q", e, output.String())
		}
	case <-time.After(5 * time.Second):
		t.Fatal("terminal never exited")
	}
	if _, err := s.PTY(t.Context(), "write", write); err == nil || rpc.ErrorOf(err).Code != "notRunning" {
		t.Errorf("write after exit = %v, want notRunning", err)
	}
}

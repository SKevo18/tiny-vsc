//go:build unix

package terminal

import (
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

func TestCloseReapsShellsIgnoringHangup(t *testing.T) {
	t.Setenv("TINY_VSC_SKIP_SHELL_ENV", "1")
	ready := make(chan uint32, 2)
	exits := make(chan exitEvent, 2)
	s := New(rpc.Paths{DataDir: t.TempDir()}, func(topic string, payload any) {
		switch topic {
		case "pty.data":
			ready <- payload.(dataEvent).ID
		case "pty.exit":
			exits <- payload.(exitEvent)
		}
	}, "test")
	t.Cleanup(s.Close)
	// Each shell announces readiness after installing its handler, then waits for input.
	request := json.RawMessage(`{"cols":80,"rows":24,"shell":"/bin/sh","args":["-c","trap '' HUP; printf .; read line"]}`)
	active := make(map[uint32]bool)
	for range 2 {
		if _, err := s.PTY(t.Context(), "spawn", request); err != nil {
			t.Fatal(err)
		}
	}
	for len(active) != 2 {
		select {
		case id := <-ready:
			active[id] = true
		case <-time.After(5 * time.Second):
			t.Fatal("terminal never became ready")
		}
	}
	// One session is already being killed when the editor shuts down.
	for id := range active {
		if _, err := s.PTY(t.Context(), "kill", fmt.Appendf(nil, `{"id":%d}`, id)); err != nil {
			t.Fatal(err)
		}
		break
	}
	s.Close()
	close(exits)
	for e := range exits {
		if !active[e.ID] || e.Code == nil || *e.Code != 1 {
			t.Fatalf("unexpected terminal exit %+v", e)
		}
		delete(active, e.ID)
	}
	if len(active) != 0 {
		t.Fatalf("Close returned before terminal exits: %v", active)
	}
}

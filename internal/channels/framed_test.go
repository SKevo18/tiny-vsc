package channels

import (
	"bufio"
	"bytes"
	"errors"
	"io"
	"strings"
	"testing"
)

func TestFramesRoundTrip(t *testing.T) {
	messages := []string{`{"seq":1,"type":"event","event":"output","body":{"output":"héllo wörld ünïcode\n"}}`, `{}`}
	var wire bytes.Buffer
	w := bufio.NewWriter(&wire)
	for _, msg := range messages {
		if err := writeMessage(w, msg); err != nil {
			t.Fatal(err)
		}
	}
	r := bufio.NewReaderSize(&wire, 32)
	for _, want := range messages {
		if got, err := readMessage(r); err != nil || got != want {
			t.Fatalf("readMessage = %q, %v; want %q", got, err, want)
		}
	}
	if _, err := readMessage(r); !errors.Is(err, io.EOF) {
		t.Fatalf("after final frame got %v, want EOF", err)
	}
}

func TestExtraHeadersAndTruncatedBody(t *testing.T) {
	data := "\r\nContent-Type: application/json\r\ncontent-length: 7\r\n\r\n{\"a\":1}Content-Length: 10\r\n\r\n{\"a\""
	r := bufio.NewReader(strings.NewReader(data))
	if msg, err := readMessage(r); err != nil || msg != `{"a":1}` {
		t.Fatalf("readMessage = %q, %v; want a complete frame", msg, err)
	}
	if msg, err := readMessage(r); err == nil || msg != "" {
		t.Fatalf("truncated frame returned %q, %v", msg, err)
	}
}

func TestFrameCountsBytes(t *testing.T) {
	var wire bytes.Buffer
	if err := writeMessage(bufio.NewWriter(&wire), "é"); err != nil {
		t.Fatal(err)
	}
	if got, want := wire.String(), "Content-Length: 2\r\n\r\n\xc3\xa9"; got != want {
		t.Fatalf("frame = %q, want %q", got, want)
	}
}

package channels

import (
	"bufio"
	"io"
	"strconv"
	"strings"
)

// Only the editor parses the JSON inside a frame.
func writeMessage(w *bufio.Writer, message string) error {
	header := append(w.AvailableBuffer(), "Content-Length: "...)
	header = strconv.AppendInt(header, int64(len(message)), 10)
	header = append(header, "\r\n\r\n"...)
	if _, err := w.Write(header); err != nil {
		return err
	}
	if _, err := w.WriteString(message); err != nil {
		return err
	}
	return w.Flush()
}

func readMessage(r *bufio.Reader) (string, error) {
	length := -1
	for {
		line, err := r.ReadString('\n')
		if err != nil {
			return "", err
		}
		line = strings.TrimRight(line, " \t\r\n")
		if line == "" && length >= 0 {
			break
		}
		key, value, ok := strings.Cut(line, ":")
		if ok && strings.EqualFold(key, "Content-Length") {
			length, err = strconv.Atoi(strings.TrimSpace(value))
			if err != nil {
				length = -1
			}
		}
	}
	// Don't allocate an arbitrary peer-declared length before receiving data.
	var body strings.Builder
	body.Grow(min(length, 64<<10))
	for length > 0 {
		chunk, err := r.Peek(min(length, r.Size()))
		if err != nil {
			return "", err
		}
		body.Write(chunk)
		r.Discard(len(chunk)) // Peek made the entire chunk available.
		length -= len(chunk)
	}
	return strings.ToValidUTF8(body.String(), "\uFFFD"), nil
}

func (p *peer) writeQueue(stream io.Writer) {
	w := bufio.NewWriter(stream)
	mu := &p.pool.mu
	mu.Lock()
	defer mu.Unlock()
	for !p.writeClosed {
		if len(p.queue) == 0 {
			p.ready.Wait()
			continue
		}
		message := p.queue[0]
		p.queue[0] = ""
		if len(p.queue) == 1 {
			p.queue = p.queue[:0]
		} else {
			p.queue = p.queue[1:]
		}
		mu.Unlock()
		err := writeMessage(w, message)
		mu.Lock()
		if err != nil {
			p.writeClosed = true
			p.queue = nil
		}
	}
}

type messageEvent struct {
	ID   uint32 `json:"id"`
	JSON string `json:"json"`
}

type logEvent struct {
	ID   uint32 `json:"id"`
	Line string `json:"line"`
}

func (p *peer) readMessages(stream io.Reader) {
	topic := p.pool.topic + ".message"
	r := bufio.NewReader(stream)
	for {
		message, err := readMessage(r)
		if err != nil {
			return
		}
		p.pool.emit(topic, messageEvent{p.id, message})
	}
}

func (p *peer) forwardLines(stream io.Reader) {
	topic := p.pool.topic + ".log"
	r := bufio.NewReader(stream)
	for {
		line, err := r.ReadString('\n')
		if len(line) > 0 {
			if line[len(line)-1] == '\n' {
				line = strings.TrimSuffix(line[:len(line)-1], "\r")
			}
			p.pool.emit(topic, logEvent{p.id, line})
		}
		if err != nil {
			return
		}
	}
}

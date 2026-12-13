package files

import (
	"bytes"
	"encoding/binary"
	"slices"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"

	"golang.org/x/text/encoding/unicode"
)

// WHATWG Windows-1252 retains five historically undefined bytes as C1 controls.
var win1252 = []rune("€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”\u2022\u2013\u2014˜™š›œ\u009džŸ")

// Decode recognizes BOMs before the binary sniff, then tries UTF-8 and Windows-1252.
func Decode(data []byte) (text, encoding string, bom, binary bool) {
	switch {
	case bytes.HasPrefix(data, []byte("\xef\xbb\xbf")):
		data = data[3:]
		if !utf8.Valid(data) {
			// UTF8's replacement decoder always succeeds, even on malformed input.
			data, _ = unicode.UTF8.NewDecoder().Bytes(data)
		}
		return string(data), "utf-8", true, false
	case bytes.HasPrefix(data, []byte("\xff\xfe")), bytes.HasPrefix(data, []byte("\xfe\xff")):
		label := "utf-16le"
		if data[0] == 0xfe {
			label = "utf-16be"
		}
		// UseBOM selects the order and replaces incomplete or invalid sequences.
		decoded, _ := unicode.UTF16(unicode.LittleEndian, unicode.UseBOM).NewDecoder().Bytes(data)
		return string(decoded), label, true, false
	case bytes.IndexByte(data[:min(len(data), 8192)], 0) >= 0:
		return "", "binary", false, true
	case utf8.Valid(data):
		return string(data), "utf-8", false, false
	}
	var b strings.Builder
	b.Grow(len(data))
	for _, c := range data {
		if c >= 0x80 && c < 0xa0 {
			b.WriteRune(win1252[c-0x80])
		} else {
			b.WriteRune(rune(c))
		}
	}
	return b.String(), "windows-1252", false, false
}

// Encode serializes editor text. UTF-16 always has a BOM, while UTF-8's is optional.
func Encode(text, encoding string, bom bool) []byte {
	switch encoding {
	case "utf-16le", "utf-16be":
		var order binary.AppendByteOrder = binary.LittleEndian
		if encoding == "utf-16be" {
			order = binary.BigEndian
		}
		data := order.AppendUint16(make([]byte, 0, 2+2*len(text)), 0xfeff)
		for _, r := range text {
			if r > 0xffff {
				var high rune
				high, r = utf16.EncodeRune(r)
				data = order.AppendUint16(data, uint16(high))
			}
			data = order.AppendUint16(data, uint16(r))
		}
		return data
	case "windows-1252":
		data := make([]byte, 0, len(text))
		for _, r := range text {
			if r < 0x80 || r >= 0xa0 && r <= 0xff {
				data = append(data, byte(r))
			} else if i := slices.Index(win1252, r); i >= 0 {
				data = append(data, 0x80+byte(i))
			} else {
				// Match encoding_rs's decimal character references for unrepresentable runes.
				data = append(data, '&', '#')
				data = strconv.AppendInt(data, int64(r), 10)
				data = append(data, ';')
			}
		}
		return data
	default:
		if !bom {
			return []byte(text)
		}
		data := make([]byte, 3+len(text))
		copy(data, "\xef\xbb\xbf")
		copy(data[3:], text)
		return data
	}
}

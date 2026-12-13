// Package rpc defines the protocol shared by the Wails service and the development browser bridge.
package rpc

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
)

// Paths contains the editor's User and State directories.
type Paths struct {
	ConfigDir string
	DataDir   string
}

// Emit broadcasts a service event to connected editor windows.
type Emit func(topic string, payload any)

// Handler receives the method name without its service prefix.
type Handler func(context.Context, string, json.RawMessage) (any, error)

// Error carries a stable code for the editor to distinguish recoverable failures.
type Error struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *Error) Error() string { return e.Message }

// Fail constructs a protocol error.
func Fail(code, message string) *Error { return &Error{code, message} }

// Unknown reports an unsupported method.
func Unknown(name string) *Error { return Fail("unknownMethod", "unknown method "+name) }

// Decode unmarshals request parameters, preserving the protocol's invalidParams code.
func Decode(raw json.RawMessage, dst any) error {
	if err := json.Unmarshal(raw, dst); err != nil {
		return Fail("invalidParams", err.Error())
	}
	return nil
}

// ErrorOf translates errors at the transport boundary, not in every file operation.
func ErrorOf(err error) *Error {
	if err == nil {
		return nil
	}
	if e, ok := errors.AsType[*Error](err); ok {
		return e
	}
	code := "failed"
	switch {
	case errors.Is(err, fs.ErrNotExist):
		code = "notFound"
	case errors.Is(err, fs.ErrExist):
		code = "exists"
	case errors.Is(err, fs.ErrPermission):
		code = "permissionDenied"
	case errors.Is(err, context.DeadlineExceeded), errors.Is(err, os.ErrDeadlineExceeded):
		code = "timeout"
	default:
		if _, ok := errors.AsType[*os.PathError](err); ok {
			code = "io"
		}
	}
	return Fail(code, err.Error())
}

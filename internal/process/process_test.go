package process

import (
	"encoding/json"
	"runtime"
	"testing"
)

func TestRunWithStdinAndExitStatus(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("requires /bin/sh")
	}
	value, err := Call(t.Context(), "run", json.RawMessage(`{"command":"/bin/sh","args":["-c","cat; printf %s \"$NOTE\" >&2; exit 7"],"stdin":"a\nb\n","env":{"NOTE":"warning"}}`))
	if err != nil {
		t.Fatal(err)
	}
	out := value.(result)
	if out.Code == nil || *out.Code != 7 || out.Stdout != "a\nb\n" || out.Stderr != "warning" || out.TimedOut {
		t.Fatalf("unexpected result %+v", out)
	}
}

func TestTimeoutDoesNotReportSuccess(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("requires /bin/sleep")
	}
	value, err := Call(t.Context(), "run", json.RawMessage(`{"command":"/bin/sleep","args":["5"],"timeoutMs":20}`))
	if err != nil {
		t.Fatal(err)
	}
	if out := value.(result); !out.TimedOut || out.Code != nil || out.Stderr != "/bin/sleep timed out" {
		t.Fatalf("unexpected result %+v", out)
	}
}

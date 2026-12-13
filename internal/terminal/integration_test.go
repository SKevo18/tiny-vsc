package terminal

import (
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"testing"
)

func TestZshKeepsUserZdotdir(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows shells start without integration")
	}
	dir := t.TempDir()
	userDir := "/home/me/.config/zsh"
	args, env := inject(dir, "/bin/zsh", []string{"-l"}, &userDir)
	zsh := filepath.Join(dir, "zsh")
	if !slices.Equal(args, []string{"-l"}) || !slices.Equal(env, []string{"ZDOTDIR=" + zsh, "TINY_VSC_USER_ZDOTDIR=" + userDir}) {
		t.Fatalf("zsh injection: args %q, env %q", args, env)
	}
	for _, name := range []string{".zshenv", ".zprofile", ".zshrc", "integration.zsh"} {
		if info, err := os.Stat(filepath.Join(zsh, name)); err != nil || !info.Mode().IsRegular() {
			t.Errorf("missing zsh startup file %s: %v", name, err)
		}
	}
}

func TestBashInitFileAndLogin(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows shells start without integration")
	}
	dir := t.TempDir()
	args, env := inject(dir, "/usr/bin/bash", []string{"-l"}, nil)
	init := filepath.Join(dir, "bash", "bashrc")
	if !slices.Equal(args, []string{"--init-file", init}) || !slices.Equal(env, []string{"TINY_VSC_SHELL_LOGIN=1"}) {
		t.Fatalf("bash login injection: args %q, env %q", args, env)
	}
	if _, env := inject(dir, "bash", nil, nil); len(env) != 0 {
		t.Errorf("interactive bash got login environment %q", env)
	}
}

func TestInjectionLeavesOtherLaunchesAlone(t *testing.T) {
	dir := t.TempDir()
	for _, test := range []struct {
		shell string
		args  []string
	}{
		{"/bin/zsh", []string{"-c", "make"}},
		{"/bin/bash", []string{"-l", "script.sh"}},
		{"/usr/bin/fish", nil},
	} {
		args, env := inject(dir, test.shell, test.args, nil)
		if !slices.Equal(args, test.args) || len(env) != 0 {
			t.Errorf("inject(%s, %q) = %q, %q; want unchanged launch", test.shell, test.args, args, env)
		}
	}
}

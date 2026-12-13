package main

import (
	"context"
	"embed"
	"encoding/json"
	"io/fs"
	"log"
	"log/slog"
	"os"
	"runtime"
	"strings"
	"sync"

	"github.com/SKevo18/tiny-vsc/internal/core"
	"github.com/SKevo18/tiny-vsc/internal/mac"
	"github.com/SKevo18/tiny-vsc/internal/rpc"
	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

//go:embed all:dist
var webAssets embed.FS

//go:embed build/icons/icon.png
var appIcon []byte

//go:embed package.json
var manifest []byte

// Editor is the native window manager and the only service exposed to the workbench.
type Editor struct {
	app         *application.App
	engine      *core.Core
	webviewBase string
	openMu      sync.Mutex
	launch      []string
	started     bool
	next        int
	mu          sync.Mutex
	windows     map[string]*windowState
	quitting    bool
	appearance  appearance
	recent      *application.Menu
}

type response struct {
	OK  any        `json:"ok"`
	Err *rpc.Error `json:"err,omitempty"`
}

func reply(value any, err error) response {
	return response{value, rpc.ErrorOf(err)}
}

// Call dispatches a core request. The browser bridge uses the same Core without window access.
func (e *Editor) Call(ctx context.Context, method string, params json.RawMessage) response {
	return reply(e.engine.Call(ctx, method, params))
}

// Window uses the calling webview from Wails, never a label supplied by the page.
func (e *Editor) Window(ctx context.Context, command string, params json.RawMessage) response {
	win, ok := ctx.Value(application.WindowKey).(application.Window)
	if !ok {
		return reply(nil, rpc.Fail("notFound", "no calling window"))
	}
	return reply(e.windowCommand(win, command, params))
}

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func run() error {
	assets, err := fs.Sub(webAssets, "dist")
	if err != nil {
		return err
	}
	version, err := core.Version(manifest)
	if err != nil {
		return err
	}
	paths, err := core.StandardPaths()
	if err != nil {
		return err
	}
	e := &Editor{windows: make(map[string]*windowState)}
	e.engine, err = core.New(paths, version, func(topic string, payload any) { e.app.Event.Emit(topic, payload) })
	if err != nil {
		return err
	}
	base, closeViews, err := e.engine.ListenViews()
	if err != nil {
		e.engine.Close()
		return err
	}
	e.webviewBase = base
	shutdown := sync.OnceFunc(func() {
		if err := closeViews(); err != nil {
			slog.Warn("closing extension server", "err", err)
		}
		e.engine.Close()
	})
	defer shutdown()
	e.app = application.New(application.Options{
		Name: core.Name, Description: "Tiny VSC " + version, Icon: appIcon,
		Assets:     application.AssetOptions{Handler: application.AssetFileServerFS(assets), DisableLogging: true},
		Services:   []application.Service{application.NewService(e)},
		ShouldQuit: e.shouldQuit, OnShutdown: shutdown,
		LogLevel: slog.LevelWarn,
	})
	e.loadAppearance()
	for _, arg := range os.Args[1:] {
		if !strings.HasPrefix(arg, "-") {
			e.launch = append(e.launch, arg)
		}
	}
	e.app.Event.OnApplicationEvent(events.Common.ApplicationOpenedWithFile, func(event *application.ApplicationEvent) {
		e.openPaths([]string{event.Context().Filename()})
	})
	if runtime.GOOS == "darwin" {
		e.installMenu()
		mac.Install(func() { e.openWindow("") }, e.openWindow)
		var folders []string
		if raw := e.engine.Files.State("recentWorkspaces"); len(raw) > 0 && json.Unmarshal(raw, &folders) == nil {
			mac.Recent(folders)
		}
		e.app.Event.OnApplicationEvent(events.Mac.ApplicationDidFinishLaunching, func(*application.ApplicationEvent) { e.start() })
		e.app.Event.OnApplicationEvent(events.Mac.ApplicationShouldHandleReopen, func(event *application.ApplicationEvent) {
			if !event.Context().HasVisibleWindows() && len(e.app.Window.GetAll()) == 0 {
				e.openWindow("")
			}
		})
	} else {
		e.start()
	}
	return e.app.Run()
}

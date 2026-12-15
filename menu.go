package main

import (
	"github.com/SKevo18/tiny-vsc/internal/mac"
	"github.com/wailsapp/wails/v3/pkg/application"
)

type recentEntry struct {
	Label string
	Path  string
}

func (e *Editor) command(menu *application.Menu, label, id string) {
	menu.Add(label).OnClick(func(*application.Context) {
		if win := e.focused(); win != nil {
			if id == "workbench.action.openRecent" && win.IsMinimised() {
				bringForward(win)
			}
			send(win, "menu", id)
		} else if id == "workbench.action.newWindow" {
			e.openWindow("")
		} else if id == "workbench.action.files.openFolder" || id == "workbench.action.openRecent" {
			e.openMu.Lock()
			defer e.openMu.Unlock()
			e.createWindow("", nil, id)
		}
	})
}

func (e *Editor) installMenu() {
	menu := application.NewMenu()
	app := menu.AddSubmenu("Tiny VSC")
	app.AddRole(application.About)
	app.AddSeparator()
	e.command(app, "Settings...", "workbench.action.openSettings")
	e.command(app, "Keyboard Shortcuts", "workbench.action.openGlobalKeybindings")
	app.AddSeparator()
	app.AddRole(application.ServicesMenu)
	app.AddSeparator()
	app.AddRole(application.Hide).AddRole(application.HideOthers).AddRole(application.ShowAll)
	app.AddSeparator()
	app.Add("Quit Tiny VSC").SetAccelerator("CmdOrCtrl+Q").OnClick(func(*application.Context) { e.requestQuit() })

	file := menu.AddSubmenu("File")
	e.command(file, "New Text File", "workbench.action.files.newUntitledFile")
	e.command(file, "New Window", "workbench.action.newWindow")
	file.AddSeparator()
	e.command(file, "Open Folder...", "workbench.action.files.openFolder")
	e.recent = file.AddSubmenu("Open Recent")
	e.populateRecent(nil, nil)
	file.AddSeparator()
	e.command(file, "Save", "workbench.action.files.save")
	e.command(file, "Save As...", "workbench.action.files.saveAs")
	e.command(file, "Save All", "workbench.action.files.saveAll")
	file.AddSeparator()
	e.command(file, "Close Editor", "workbench.action.closeActiveEditor")
	e.command(file, "Close Folder", "workbench.action.closeFolder")
	e.command(file, "Close Window", "workbench.action.closeWindow")

	edit := menu.AddSubmenu("Edit")
	e.command(edit, "Undo", "undo")
	e.command(edit, "Redo", "redo")
	edit.AddSeparator()
	edit.AddRole(application.Cut).AddRole(application.Copy).AddRole(application.Paste)
	e.command(edit, "Select All", "editor.action.selectAll")
	edit.AddSeparator()
	e.command(edit, "Find", "actions.find")
	e.command(edit, "Replace", "editor.action.startFindReplaceAction")
	edit.AddSeparator()
	e.command(edit, "Find in Files", "workbench.action.findInFiles")
	e.command(edit, "Replace in Files", "workbench.action.replaceInFiles")
	e.navigationMenus(menu)
	e.toolMenus(menu)
	e.app.Menu.Set(menu)
}

func (e *Editor) navigationMenus(menu *application.Menu) {
	view := menu.AddSubmenu("View")
	e.command(view, "Command Palette...", "workbench.action.showCommands")
	e.command(view, "Search Everywhere...", "workbench.action.searchEverywhere")
	view.AddSeparator()
	e.command(view, "Explorer", "workbench.view.explorer")
	e.command(view, "Search", "workbench.view.search")
	e.command(view, "Source Control", "workbench.view.scm")
	e.command(view, "Git Repository", "workbench.view.git")
	e.command(view, "GitHub", "workbench.view.github")
	view.AddSeparator()
	e.command(view, "Problems", "workbench.actions.view.problems")
	e.command(view, "Terminal", "workbench.action.terminal.toggleTerminal")
	view.AddSeparator()
	e.command(view, "Toggle Primary Side Bar", "workbench.action.toggleSidebarVisibility")
	e.command(view, "Toggle Panel", "workbench.action.togglePanel")
	e.command(view, "Zen Mode", "workbench.action.toggleZenMode")
	view.AddSeparator()
	e.command(view, "Zoom In", "workbench.action.zoomIn")
	e.command(view, "Zoom Out", "workbench.action.zoomOut")
	e.command(view, "Reset Zoom", "workbench.action.zoomReset")
	view.AddSeparator()
	view.AddRole(application.ToggleFullscreen)

	nav := menu.AddSubmenu("Go")
	e.command(nav, "Back", "workbench.action.navigateBack")
	e.command(nav, "Forward", "workbench.action.navigateForward")
	nav.AddSeparator()
	e.command(nav, "Go to File...", "workbench.action.quickOpen")
	e.command(nav, "Go to Symbol in Editor...", "workbench.action.gotoSymbol")
	e.command(nav, "Go to Symbol in Workspace...", "workbench.action.showAllSymbols")
	e.command(nav, "Go to Line...", "workbench.action.gotoLine")
	nav.AddSeparator()
	e.command(nav, "Go to Definition", "editor.action.revealDefinition")
	e.command(nav, "Go to References", "editor.action.goToReferences")
}

func (e *Editor) toolMenus(menu *application.Menu) {
	git := menu.AddSubmenu("Git")
	e.command(git, "Commit", "git.commit")
	e.command(git, "Push", "git.push")
	e.command(git, "Pull", "git.pull")
	e.command(git, "Sync", "git.sync")
	e.command(git, "Fetch", "git.fetch")
	git.AddSeparator()
	e.command(git, "Checkout Branch...", "git.checkout")
	e.command(git, "Create Branch...", "git.branch")
	e.command(git, "Merge Branch...", "git.merge")
	e.command(git, "Stash Changes", "git.stash")
	git.AddSeparator()
	e.command(git, "Commit Graph", "git.showGraph")
	e.command(git, "Repository Insights", "git.showInsights")
	e.command(git, "Create Pull Request...", "github.createPullRequest")
	term := menu.AddSubmenu("Terminal")
	e.command(term, "New Terminal", "workbench.action.terminal.new")
	e.command(term, "Split Terminal", "workbench.action.terminal.split")
	term.AddSeparator()
	e.command(term, "Run Task...", "workbench.action.tasks.runTask")
	menu.AddRole(application.WindowMenu)
	window := menu.FindByRole(application.WindowMenu).GetSubmenu()
	window.AddSeparator()
	// Wails' CloseWindow role reserves Cmd+W, which the editor uses to close a tab.
	e.command(window, "Close Window", "workbench.action.closeWindow")
	help := menu.AddSubmenu("Help")
	e.command(help, "Welcome", "workbench.action.showWelcome")
	e.command(help, "Tiny VSC on GitHub", "workbench.action.openRepository")
}

func (e *Editor) updateRecent(win application.Window, folders, files []recentEntry) {
	if e.recent == nil {
		return
	}
	application.InvokeAsync(func() {
		if current := e.app.Window.Current(); current != nil && current != win {
			return
		}
		paths := make([]string, len(folders))
		for i, entry := range folders {
			paths[i] = entry.Path
		}
		mac.Recent(paths)
		e.recent.Destroy()
		e.populateRecent(folders, files)
		// Wails attaches only the root menu. Updating the submenu alone creates a detached NSMenu.
		e.app.Menu.GetApplicationMenu().Update()
	})
}

func (e *Editor) populateRecent(folders, files []recentEntry) {
	add := func(entries []recentEntry, kind string) {
		for _, entry := range entries {
			e.recent.Add(entry.Label).OnClick(func(*application.Context) {
				if win := e.focused(); win != nil {
					send(win, "menu:recent", map[string]string{"kind": kind, "path": entry.Path})
				} else {
					e.openPaths([]string{entry.Path})
				}
			})
		}
		if len(entries) > 0 {
			e.recent.AddSeparator()
		}
	}
	add(folders, "folder")
	add(files, "file")
	e.command(e.recent, "More...", "workbench.action.openRecent")
	e.command(e.recent, "Clear Recently Opened", "workbench.action.clearRecentFiles")
}

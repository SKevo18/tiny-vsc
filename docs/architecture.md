# Architecture

Tiny VSC uses Wails v3 for its desktop shell and RPC. A Go backend handles files, search,
Git and child processes. SolidJS renders the workbench and Monaco handles editing.

```mermaid
flowchart LR
    UI[SolidJS workbench + Monaco] -- "call('ns.method', params)" --> Shell
    Shell[Wails: Editor.Call] --> Core[internal/core: Core.Call]
    Core -- "emit(topic, payload)" --> Shell
    Shell -- "Wails events" --> UI
    Browser[Plain browser] -- "WebSocket /socket: calls, replies, events" --> Web[cmd/web] --> Core
```

- `internal/core` routes namespaced calls to Go services without a dependency on Wails.
- The root package embeds `dist/` and exposes `Editor.Call` for core RPC and `Editor.Window` for native commands. The calling window comes from Wails, not a client-supplied label.
- `cmd/web` serves the same core to a regular browser. Run `just web` to start it next to Vite, then test the
  UI in Chrome or with browser automation. Calls and events share one WebSocket, which needs the printed token and the
  dev server's origin.

## RPC

The frontend calls `call<T>(method, params)` from `src/lib/rpc.ts` and subscribes to events with `on(topic, fn)`.
Methods are `<namespace>.<method>`:

| Namespace | Methods |
| --- | --- |
| `app` | `info` |
| `fs` | `readDir`, `stat`, `readFile` (decodes, detects binary), `readBinary` (base64), `writeFile`, `createFile`, `createDir`, `rename`, `copy`, `delete` (trash by default), `reveal`, `openExternal` |
| `workspace` | `open {root, index}`, `close {root}`. Opening starts the file watcher and the file index. `watchFile {path}`, `unwatchFile {path}` follow one file wherever it lives, like an open document |
| `index` | `build`, `find {root, query, limit}` (fuzzy, returns UTF-16 match positions), `status`, `list` |
| `search` | `start {searchId, root, query, includes, excludes, useIgnoreFiles, maxResults}`, `cancel`, `replace` |
| `git` | `exec {repo, args, stdin?, env?}` (any git command), `status`, `log`, `show {repo, rev, path}`, `blame`, `stats`, `languages`, `repos` |
| `github` | `auth {token?, refresh?}`, `api {method, path, body?, accept?}`, `logout` |
| `lsp` | `start {command, args, cwd, env, session?}`, `send {id, json}`, `stop {id}`, `stopSession {session}` (servers a window started), `which {command}` |
| `dap` | `start {command, args, cwd, env}` (stdio adapter), `connect {host, port, spawn?}` (TCP adapter), `send {id, json}`, `stop {id}`, `freePort` |
| `pty` | `spawn {cwd, cols, rows, shell?, args?, env?}`, `write {id, data}`, `resize`, `kill` |
| `proc` | `run {command, args, cwd, stdin, timeoutMs}`, `which`, `env` |
| `store` | `get`/`set`/`delete` (persisted UI state), `readConfig`/`writeConfig`/`configPath` (user settings files) |
| `history` | `add`, `list`, `read` (local history of saved files) |
| `extensions` | `list` (installed extensions with path and manifest, `%placeholders%` resolved), `installVsix {path}`, `installFromFolder {path}`, `uninstall {id}`, `openVsxSearch {query, offset, size}`, `openVsxDetails {namespace, name}`, `openVsxInstall {namespace, name, version?}`, `openVsxLatest {ids}` (the latest release of each id Open VSX knows, with its pre-release and deprecation flags), `controlList` (VS Code's malicious and deprecated extensions, cached for 4 hours), `vscodeInstalled` |

User settings live in `<config dir>/Tiny VSC Wails/User` and state in `<data dir>/Tiny VSC Wails/State`, both under
`~/Library/Application Support/Tiny VSC Wails` on macOS. The experimental build does not move the stable profile.

Events (`on(topic, fn)`):

| Topic | Payload |
| --- | --- |
| `fs.changed` | `{root, changes: [{path, kind: create/modify/remove/rename}], overflow}` |
| `fs.fileChanged` | `{paths}`, files watched with `workspace.watchFile` that changed, under the paths given there |
| `git.changed` | `{root}`, fired when HEAD, refs or the index change |
| `index.ready` | `{root, count, elapsedMs}` |
| `search.results` / `search.done` | streamed matches of a running search |
| `lsp.message` / `lsp.log` / `lsp.exit` | `{id, json}` raw JSON-RPC messages, stderr lines, exit |
| `dap.message` / `dap.log` / `dap.exit` | the same for debug adapters |
| `pty.data` / `pty.exit` | terminal output and exit |

The desktop shell also sends events to a single window, which takes them with `onWindowEvent(name, fn)`: `menu` (a
command id from the native menu), `menu:recent` (`{kind, path}` from File > Open Recent) and `open-files` (files the
system asked the window to open). `close-requested` asks the window to handle unsaved changes before confirming or
cancelling the close. These events use `DispatchWailsEvent` because `EmitEvent` broadcasts even when a window sends it.

## Frontend

```
src/
  main.tsx            boot sequence, registerCore() registers the core contributions before extensions start
  lib/                rpc, commands, keybindings, context keys, settings, storage, menus, perf, paths, fuzzy, glob
  theme/              Dark+/Light+ colors as --vscode-* CSS variables, Seti file icons
  workbench/          layout, side bar, panel, status bar, quick input, dialogs, context menu, notifications, ui.tsx
  editor/             documents (Monaco models), editor groups and tabs, code/diff/image editors, highlighting, formatting
  views/explorer/     file tree
  quickaccess/        Cmd+P providers, Search Everywhere, Recent Files
  contrib/<name>/     core features: search, terminal, output, preferences (Settings and Keyboard Shortcuts editors), notifications (notification center), welcome
  extensions/         manifests, the registry, contribution points, the Extensions view and the vscode API host (host/)
extensions/<name>/    built-in extensions, each a package.json plus src/index.ts exporting activate(): git, scm, gitlens,
                      gitgraph, insights, github, lsp, debug, languages (YARA, markdownlint, Python, tests), markdown (preview),
                      intellij (Local History, TODO panel, Better Comments, bookmarks, scratch files)
```

### Built-in extensions

Everything outside `src/` that a user might turn off is a built-in extension under `extensions/<name>/`. Its
`package.json` uses VS Code's manifest format with publisher `tiny-vsc`, `main: ./src/index.ts` and
`activationEvents: ["*"]`, and `src/index.ts` exports `activate(context)`. The registry in
`src/extensions/registry.ts` finds them with `import.meta.glob`, applies their contributions, then activates them in
dependency order. Disabled ids persist in `extensions.disabled`. Built-ins pick up a change after a window reload.

An extension that needs another lists it in `extensionDependencies` and may import its modules directly through the
`@ext/` alias (`@/` is `src/`). Optional cooperation goes through the other extension's exports instead.
`getExtensionExports(id)` returns what its `activate` returned, and `whenExtensionActive(id)` waits for it, so only an
`import type` is needed. The git family shares `ScmApi` (`extensions/scm/src/api.ts`, commit actions) and
`GitGraphApi` (`extensions/gitgraph/src/api.ts`, branch decorations, branch actions and menus) this way.
`registerContributionPoint(name, handler)` lets an extension accept a `contributes` key from other manifests.

VS Code extensions with code run in the extension host described in [extensions.md](extensions.md).

### Extension points

A built-in extension or core contribution plugs into these registries. It should not need to edit shared files.

| What | API |
| --- | --- |
| Commands | `registerCommand({id, title, category, run})` in `lib/commands.ts`. Run with `executeCommand(id, ...args)`. Unknown ids fall back to Monaco editor actions |
| Keybindings | `registerDefaultKeybindings([{key, command, when}])` in `lib/keybindings.ts` (VS Code format, `mod` = Cmd/Ctrl). Users override in keybindings.json |
| Context keys | `setContext(key, value)` and `when` clauses. Containers set keys while focused with `data-context="myViewFocus"` |
| Side bar views | `registerSidebarView({id, title, icon, order, component, hasViews, badge, badgeTooltip, actions})` in `workbench/views.ts`. Returns a disposer. With `hasViews` the container shows its contained views below `component` |
| Panel views | `registerPanelView({id, title, icon, order, component, hasViews, badge, badgeTooltip, actions})`. `icon` shows when the user moves the view into a side bar |
| Contained views | `registerView({id, title, container, order, icon, component})` adds a view to a container. The component renders one `ViewSection` |
| Editor pages | `registerPage(name, Component)` in `editor/pages.ts`, opened with `openEditor(pageInput(name, title, props, icon, key))` |
| Status bar | `registerStatusItem({id, alignment, priority, text, tooltip, command})`. Text supports `$(codicon)` |
| Explorer colors | `registerDecorationProvider((path, isFolder) => ({color, badge, tooltip}))` |
| Explorer sections | `registerExplorerSection({id, title, order, icon, component})`, the same as `registerView` with `container: 'explorer'` |
| Showing views | `showView(id, toggle?)` in `workbench/layout.ts` opens a view container or contained view wherever the user put it. `isViewVisible(id)` tells whether it is on screen. `showSidebarView`/`showPanelView` do the same and only choose where unknown ids open |
| Editor behavior | `registerEditorContribution((editor) => dispose)` runs for every Monaco code editor. `trackLineMarkers` keeps markers like bookmarks and breakpoints on their lines through edits |
| Diff toolbar | `registerDiffEditorAction({icon, title, when, run})` |
| Quick access | `registerQuickAccess({prefix, placeholder, help, provide, accept})` |
| Pickers and prompts | `showQuickPick`, `showQuickPickMany`, `showInputBox` in `workbench/quickinput.ts`, `showDialog`/`confirm` in `workbench/dialog.tsx`, `showContextMenu` |
| Notifications | `notify.info/warn/error(message, {actions})`, `withProgress(title, task)` |
| Settings | `setting<T>(key, languageId?)` is reactive. Feature modules declare their settings with `registerSettings({...})` from `lib/settings-schema.ts` |
| Persisted state | `loadState(key, fallback)` / `saveState(key, value)` |
| Editors | `openFile(path, {selection, preview, sideBySide})`, `openEditor(diffInput(title, original, modified))`, `activeCodeEditor()`, `activeInput()` |
| Git | `extensions/git/src/api.ts` (typed calls and helpers), `extensions/git/src/repository.ts` (`repositories()`, `activeRepository()`, `runGit()`) |
| Menus | `registerMenuItems(menuId, entries)` in `lib/menus.ts` takes VS Code `contributes.menus` entries. `menuItems` and `menuActions` render a menu as context menu items or title icons, and `resourceContext(path, isFolder)` gives the `resource*` context keys. The Explorer shows `explorer/context`, editor tabs `editor/title` and Source Control `scm/title` |
| Startup timing | `mark(name)` in `lib/perf.ts` records a boot phase. Developer: Startup Performance shows the phases, extension activation times and the slowest core calls, and the last boot persists as `perf.lastBoot` |
| App events | `bus.fileSaved`, `bus.configChanged`, `bus.untitledChanged` in `lib/bus.ts` |
| Window close | `onWillCloseWindow(async () => ...)` in `workbench/lifecycle.ts` runs after unsaved files are handled, before a desktop window closes |

UI building blocks live in `workbench/ui.tsx`: `Codicon`, `FileIcon`, `Highlighted`, `IconLabel`, `Button`,
`Toolbar`, `ViewSection`, `EmptyState`, `ProgressBar`, `VirtualList`. Colors always come from `var(--vscode-*)`
variables (see `theme/theme.ts` for the list), so components follow the theme.

### Installed extensions

Installed VS Code extensions live unpacked in `<dataDir>/extensions/<publisher>.<name>-<version>/`. They come from
Open VSX, a `.vsix` file or VS Code's own extensions folder (Extensions view, `mod+shift+x`). Their declarative
contributions are applied by `src/extensions/contributions` for built-in and installed extensions alike:

| Contribution | Effect |
| --- | --- |
| `languages` | `registerLanguage()` in `editor/languages.ts` adds the language and its file names, extensions, patterns and first line to `languageForPath`. `configuration` points at a language-configuration.json for Monaco |
| `grammars` | `registerGrammar(languageId, registration)` in `editor/highlight.ts`. JSON or plist TextMate grammars run through shiki, includes of other scopes resolve against contributed and bundled grammars |
| `snippets` | VS Code snippet files as completions |
| `themes` | Color themes for `workbench.colorTheme`. `colors` become `--vscode-*` variables, `tokenColors` drive syntax highlighting. `applyColorTheme(name)` applies one |
| `configuration`, `configurationDefaults` | `registerSettings` and default overrides, `[language]` sections included |
| `keybindings` | `registerDefaultKeybindings` with the `mac`, `win` or `linux` key for the platform |

Installed extensions change without a reload. Every contribution handler returns a disposer, and the registry keeps
them per extension, so disabling, updating or uninstalling takes the contributions back. Their code goes through an
`ExtensionRunner` with `run`, `stop` and `stopAll`, registered by the extension host. Each `HostConnection` releases
what its host registered in the window through `onDispose`, whether the window stopped the host or it exited. Code
that only a host restart can stop, like one extension in the shared Node host, puts the extension in the
`restartRequired` state until `restartExtensionHosts()` runs. Registry changes run one after another, so quick
toggles never interleave.

#### Layout customization

The workbench has 3 view locations: the primary side bar (`sidebar`), the secondary side bar (`auxiliarybar`)
and the panel. Side bar views and panel views are view containers. Users hide and reorder them from the activity bar
or the panel tabs (right-click, or drag), and move them between locations with Move To, by dragging an item onto
another location, or with `workbench.action.moveView`. `workbench.action.resetViewLocations` puts everything back.

Sections of view containers are contained views, registered with `registerView` and rendered as one `ViewSection`
each. The Explorer (its folder tree is the view `folder`), Git, GitHub, Run and Debug and the containers of extension
views are registered with `hasViews: true`. Such a container shows `visibleViewsIn(id)` below its `component`,
which only holds what is not a section, like the Run and Debug configuration bar or a sign-in message. Only these
containers take views (`hostsViews(id)`). Sections that need shared state, like the repository of the Git
sections, get it from a wrapper around their component, so they keep working in any container.

A contained view moves by dragging its section header. Dropping it on another section of a container places it
before or after that section, with a line showing where. Dropping it on the middle of an activity bar item or a panel
tab, or anywhere on an open side bar or panel, moves it into that container when the container takes views.
Dropping it between activity bar items or panel tabs makes it a container of its own. Move To does the same from a
menu. A section remembers whether it is open under its view id in `workbench.viewSectionsOpen`, so it stays that way
when it moves. A view that goes back to its home container without a drop position, through Reset Location, Move To
or the removal of a custom container, takes its default place there next to the views that never left. A view
dropped at a spot keeps that spot.

The section header menu and the container title's `...` menu follow VS Code. The section menu has Hide, a checkbox
per view of the container (checked means shown), Move To, Reset Location for a moved view, and Reset Views. The title
menu adds Add View..., a quick pick of every contained view (hidden ones too, described by their home container)
that moves the picked one into the container and shows it. A container whose views are all hidden or gone shows an
empty state with Show All Views and Add View....

Users create their own containers with New View Container... from the activity bar or panel tab menu, or
`workbench.action.newViewContainer`, which asks for a name, a codicon and a location. Custom containers persist
globally in `workbench.viewContainers` and take views like any other. Their menus add Rename..., Change Icon... and
Remove, and removing one sends its views back to their home containers.

All of this goes through one model in `workbench/customization.ts`. An `Arrangement` stores, for items that live in
groups, the ids the user hid, the order per group, and the group of each item moved away from its default. Groups are
locations for containers and container ids for contained views. Items the user never touched keep their defaults, so
views registered later by extensions appear at the end of their group. `createCustomization(key)` persists an
arrangement globally and pure helpers like `placeItem` and `releaseGroup` do the work. Menus can reuse the model with
a key of their own.
Views use the key `workbench.views` (`viewCustomization` in `workbench/views.ts`).

The side bar position is the `workbench.sideBar.location` setting and the secondary side bar takes the other side.
The panel position (`workbench.action.positionPanelBottom/Top/Left/Right`) persists globally in `layout.global`.
Visibility, sizes and the active view of each location persist per workspace in `layout:<root>`.

Every `ViewSection` rendered inside a view container joins that container's section group, so users can drag the
border between open sections like VS Code's split view. Sizes persist per container and section `id` (or title)
in `workbench.viewSections`, and double-clicking a border resets the container.
The top of the first section and the bottom of the last one can be dragged too. Dragging them adds empty space above
or below the sections, taken from the open sections down to their minimum height. That space persists per container
in `workbench.viewSectionEdges`, and double-clicking the border removes it. The top area of a `hasViews` container
(its `component`) keeps an 8px gap to the first section, and a view dropped on it goes before the first section.

## Conventions

- TypeScript is strict. No `any`, no double casts without a comment, no dynamic `import()` of known modules.
- Use `Promise.withResolvers()`, `toSorted()`, `Object.groupBy()` and other ES2024 built-ins. The WebView baseline is
  Safari 17 and Chrome 120.
- Keep functions under 80 lines. Comments are plain sentences without label colons or semicolons, and files start with
  code, not a header comment.
- Catch blocks that only log must say why in a comment.
- Go targets 1.26 and uses `go vet` and `gofmt`.
- Default keybindings follow VS Code. IntelliJ-style extras (Search Everywhere, bookmarks, Local History) only take keys
  VS Code leaves free, so a VS Code user's muscle memory and keybindings.json keep working. The one exception is
  `mod+e` for Recent Files, which replaces Use Selection for Find on macOS and Quick Open's second key elsewhere.

## Checks

| Command | What it runs |
| --- | --- |
| `just check` | `go build ./...` and `tsc --noEmit` |
| `just lint` | `go vet ./...` and a `gofmt` check |
| `just test` | `go test ./...` and `bun test` |
| `just web` | the UI in a browser against the real core |

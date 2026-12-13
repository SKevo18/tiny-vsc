# VS Code extensions

Tiny VSC runs extensions written for VS Code. It implements part of the `vscode` API, so extensions
that stick to that part work without changes.

## How extensions run

| Entry point in `package.json` | Host | Notes |
| --- | --- | --- |
| `main` | One Node.js process for all such extensions | Tiny VSC uses the `node` on your login shell `PATH`. Install Node.js 20 or newer. `require('vscode')` is served by a `Module._load` hook and returns the API of the extension whose folder holds the requiring file. |
| `browser` only | A Web Worker, one per extension | Code is read through the core and runs from a `blob:` worker, which the production CSP allows. The bundle may only `require('vscode')`. The worker has a small `process` global (`env`, `platform`, `cwd`, `nextTick`, `versions`) for bundles that read it without checking. |
| neither | none | Declarative extensions (themes, grammars, snippets) need no host. |

Like VS Code desktop, an extension with both entries runs in the Node host. When Node.js is not installed it
falls back to its `browser` entry. Output of the hosts, including `console.log` of extensions and activation
errors with their stack, goes to the **Extension Host** Output channel.

Installing from Open VSX picks the build for this platform, like `darwin-arm64`, when an extension ships one
per platform, and fails when there is none.

Activation follows VS Code 1.74+. Supported events are `*`, `onStartupFinished`, `onLanguage:<id>`
(and bare `onLanguage`), `onCommand:<id>`, `onView:<id>`, `onCustomEditor:<viewType>`, `onWebviewPanel:<viewType>`
and `workspaceContains:<glob>`, which uses the file index. Contributed commands, views, languages and custom
editors activate their extension implicitly.
The `onDebug*` events are covered in the debug section below.
`onUri`, `onFileSystem`, `onTaskType` and other events never fire.
Like in VS Code, an extension's `extensionDependencies` activate before it does, whichever event started it, and it
fails to activate when one of them fails.

## Installing

Extensions live in `<data dir>/extensions/<publisher>.<name>-<version>/`, the folder that holds the
extension's `package.json`. On macOS that is `~/Library/Application Support/Tiny VSC/State/extensions`.
The Extensions view installs from Open VSX, a `.vsix` or a folder, and the new extension runs at once. To install by
hand, download a `.vsix` (a zip), for example
`https://open-vsx.org/api/<publisher>/<name>/<version>/file/<publisher>.<name>-<version>.vsix`,
unpack its `extension/` folder into that directory and reload the window, because the folder is read at startup.

## Enabling, disabling, updating and uninstalling

Changes to installed extensions apply without a window reload, the way VS Code restarts only its extension host.

| Extension | What happens |
| --- | --- |
| Declarative | Its languages, grammars, snippets, themes, settings and keybindings come and go at once. Open files switch language unless one was picked by hand, and a removed active theme falls back to Dark+ while the setting stays. |
| Web | Its worker stops and everything it registered in the window goes away, like commands, providers, tree data, status bar items and diagnostics. Enabling or updating starts a new worker. |
| Node | When it is the only extension in the Node host, the host stops. Otherwise its old code keeps running and the Extensions view offers **Restart Extensions**, which restarts the Node host without the change. Its contributions are gone at once either way. |

**Developer: Restart Extension Host** restarts every host. When a host exits on its own, its extensions show as
failed and a notification offers the same restart.

Built-in extensions run inside the window. Turning one on or off still needs **Reload Window**.

## Updates and extension health

The Extensions view badge counts only the extensions you should look at, and its tooltip says why:

- installed extensions with a newer release on Open VSX, which get an **Update to x.y.z** button
- extensions VS Code's marketplace flags as malicious, shown in red with an **Uninstall** button. Tiny VSC never removes or disables them on its own.
- deprecated extensions, flagged by Open VSX or VS Code, with a warning that opens the replacement's Open VSX page
- built-in or installed extensions that failed, miss a dependency, have a disabled dependency or wait for a restart

Tiny VSC checks Open VSX and VS Code's control list 30 seconds after startup once the window is idle, every 12 hours,
and when the Extensions view opens with a check older than an hour. `extensions.autoCheckUpdates` turns the background
checks off. **Check for Extension Updates** runs one at once, and **Update All Extensions** (also in the view title
while updates exist) installs every update live. Updates compare versions like semver, and a release Open VSX marks as
pre-release is never offered. Extensions Open VSX does not have, such as local or imported ones, get no update.

Clicking the Missing dependency or Dependency disabled state, or the row's Show Dependencies button, opens the
extension's Dependencies tab. It lists every `extensionDependencies` entry with an Enable button for a disabled one and
an Install button for a missing one that Open VSX has. The dependent extension starts as soon as its dependencies run.
Dependencies on the VS Code built-ins that Tiny VSC stands in for show as Provided by Tiny VSC and never block an
extension, see [Built-in extensions](#built-in-extensions). A dependency on any other VS Code built-in stays missing,
because Tiny VSC cannot install it.

## Runtime contribution points

| Point | Support |
| --- | --- |
| `commands` | Palette entries with title, category and `$(codicon)` icons. `enablement` hides the command from the palette when false. |
| `menus` | `commandPalette` (`when`, `"false"` hides), `view/title`, `view/item/context` (including `inline`), `editor/context` (Monaco context menu, `resourceLangId` maps to `editorLangId`), `editor/context/copy` (its Copy As submenu), `editor/lineNumber/context` (right-click on the line numbers, commands get `{ lineNumber, uri }`), `editor/title` (icons and More Actions), `explorer/context` (with the uri and selected uris), `explorer/context/copy` and `editor/title/context/copy` (the Copy As submenus of the explorer and of tabs, commands get the path), `scm/title`, and for source controls of extensions `scm/resourceGroup/context` and `scm/resourceState/context` (inline and context menu, with `scmProvider`, `scmResourceGroup` and `scmResourceState`). |
| `submenus` | Nested context menu entries. |
| `viewsContainers` | `activitybar`, `panel` and `secondarySidebar`. Only `$(codicon)` icons show, SVG icons fall back to a generic icon. |
| `views` | Tree views rendered by Tiny VSC, `when` honored. Views for `explorer` and for built-in containers that do not exist in Tiny VSC (`scm`, `debug`, `test`) appear in the Explorer. Views with `"type": "webview"` show the webview of their `registerWebviewViewProvider`. |
| `viewsWelcome` | Shown in empty tree views. Lines that are only a `[label](command:id)` link become buttons. |
| `taskDefinitions` | Task types. Run Task and `fetchTasks` fire `onCommand:workbench.action.tasks.runTask` and `onTaskType:<type>` for them, so extensions that wait for those events start. |
| `customEditors` | Files matching a `default` editor's `filenamePattern` open in it. Open With in the Explorer and Reopen Editor With... offer every matching editor and the text editor. |
| `problemMatchers`, `problemPatterns` | Named matchers and patterns that tasks and tasks.json can use by `$name`. |

`configuration`, `keybindings`, `languages`, `grammars`, `snippets` and `themes` are applied by the
extension platform, see `src/extensions/contributions`.

## API coverage

An unknown member of a namespace that names an event, `onDid...` or `onWill...`, returns an event that never
fires. An unknown `register...` function accepts the registration and returns a Disposable that does nothing.
Both are logged to the Extension Host channel, and `ignoredApis(id)` in `src/extensions/host/main` lists them
per extension, together with the known registrations Tiny VSC ignores. So an extension that touches an API
Tiny VSC lacks still activates. Other unknown members, classes included, throw
`Not supported in Tiny VSC yet: vscode.<namespace>.<member>`, and an error during `activate` marks the
extension as failed in the Extensions view with that message.

### commands

`registerCommand`, `registerTextEditorCommand`, `executeCommand` (extension commands, Tiny VSC commands,
Monaco actions, `setContext` and `vscode.open`), `getCommands`.

### window

Works: `showInformationMessage`/`Warning`/`Error` with items and `modal`, `showQuickPick` (strings or
items, `canPickMany`, separators), `showInputBox` (validation runs on accept and reopens the box),
`createQuickPick` (items may arrive while `busy`, accept, hide, value and active events),
`createInputBox`, `createOutputChannel` (also `{ log: true }`), `createStatusBarItem`,
`setStatusBarMessage`, `withProgress` (shown as a status bar spinner), `activeTextEditor`,
`visibleTextEditors` and their change events, selection events, visible range events, `showTextDocument`,
`createTextEditorDecorationType` with `setDecorations` (colors, borders, `before`/`after` text,
whole line, overview ruler, hover messages), `TextEditor.edit`, `insertSnippet`, `revealRange`,
`selections`, `createTreeView` and `registerTreeDataProvider` (TreeItem labels with highlighted ranges in bold
and Markdown labels, descriptions including `true` for the resource's folder, tooltips as text or rendered Markdown,
also from `resolveTreeItem` on hover, ThemeIcons with colors, icon files and web or data image URLs such as avatars,
`file` resource URIs with file icons and file decorations, collapsible state, commands, context values, checkboxes
with tooltips, `accessibilityInformation`, refresh events, `reveal`, selection, expansion and visibility events,
`message`, `title`, `description`, `badge`, and a `dragAndDropController` that is accepted and ignored),
`createTerminal` (name and cwd, `sendText`, `show`, `dispose`, and a `pty`
Pseudoterminal with `onDidWrite`, `onDidClose`, `onDidChangeName`, `open`, `close`, `handleInput` and
`setDimensions`),
`showOpenDialog`, `showSaveDialog`, `showWorkspaceFolderPick`, `activeColorTheme`, `state`,
`registerFileDecorationProvider` (badges, tooltips and colors in the Explorer, also passed up to folders with
`propagate`, shown while Git decorations are on), `tabGroups` (one group per view column with the visible text
editors as tabs, change events when they change).

Webviews are covered in their own section below.

Ignored: `registerUriHandler`, `registerTerminalLinkProvider`, `registerTerminalProfileProvider`,
`tabGroups.close`. Webview tabs are not listed in `tabGroups`.
The notebook editor members are empty and their events never fire.

Not supported: `showNotebookDocument`.

### Webviews

`createWebviewPanel` opens the panel in an editor tab, in the group its view column names (`Beside` splits the
editor area when needed). The panel supports `title`, `iconPath`, `reveal`, `active`, `visible`, `viewColumn`,
`onDidChangeViewState`, `onDidDispose` and `dispose`. `registerWebviewViewProvider` fills webview views in the side
bars and the panel, with `title`, `description`, `badge`, `visible`, `show`, `onDidChangeVisibility` and
`onDidDispose`. A view is resolved when it shows. `registerWebviewPanelSerializer` restores the panels of its type
with their last state after a reload. `registerCustomEditorProvider` takes custom text editors, whose edits go to
the file's text document and save with Save, and custom readonly editors.

A webview supports `html`, `options` (`enableScripts`, `enableForms`, `localResourceRoots`, `enableCommandUris`),
`postMessage` and `onDidReceiveMessage` with JSON values, typed arrays and `ArrayBuffer`s, `asWebviewUri` and
`cspSource`. `portMapping` that maps a port to another one is recorded as ignored.

Each webview is a sandboxed iframe with an opaque origin. The desktop serves its resources on a private loopback
port without Wails bindings. The browser bridge uses `/webview/<token>/` with a different token from the RPC socket. The
page gets VS Code's `acquireVsCodeApi()` (once per page, with `postMessage`, `getState` and `setState`), the
theme's `--vscode-*` variables and body classes (updated when the theme changes), VS Code's default styles, and
links that open in the browser or run allowed `command:` URIs. Keyboard shortcuts with Cmd (Ctrl on Windows and
Linux) and the function keys reach the workbench, except the editing ones, so Quick Open works inside a
webview. `asWebviewUri` maps a file to `<root>/<webview id>/<path>`, and the shell serves only files whose real
path is under one of the webview's `localResourceRoots`. Without them those are the extension's folder and the
workspace folders. Hidden webviews without `retainContextWhenHidden` drop their page and load the HTML again,
with their last `setState`, when they show. Webview views keep that state across reloads.

### workspace

Works: `workspaceFolders`, `rootPath`, `name`, `getConfiguration` (`get`, `has`, `inspect`, `update`
to user or workspace settings, language sections, values readable as properties),
`onDidChangeConfiguration` with `affectsConfiguration`, `fs` (`readFile`, `writeFile`, `stat`,
`readDirectory`, `createDirectory`, `delete`, `rename` and `copy` with `overwrite`, errors as
`FileSystemError`, bytes as a Node `Buffer` in the Node host like VS Code),
`openTextDocument` (path, Uri, or `{ language, content }`), `textDocuments` and the open, change,
close and save events, `applyEdit` (text edits, also in closed files, and file operations),
`findFiles` (uses the file index), `createFileSystemWatcher` (from the core's file watcher),
`save`, `saveAll`, `decode`, `encode` (UTF-8), `getWorkspaceFolder`, `asRelativePath`, `isTrusted` (always
true). `getConfiguration().get('[xml]')` returns that language section, extensions' `configurationDefaults`
included. `registerTextDocumentContentProvider` serves its scheme to `openTextDocument`, `showTextDocument`,
`vscode.open` and `vscode.diff`. Those documents open in read-only tabs that refresh when the provider fires
`onDidChange`. They are not restored after a reload.

Ignored: `registerFileSystemProvider`, `registerTaskProvider`,
`registerNotebookSerializer`, `updateWorkspaceFolders` (returns false). `onWillSaveTextDocument` and the file
operation events never fire.

### languages

Providers become Monaco providers: completion (with resolve), hover, definition, declaration, type
definition, implementation, references, document symbols, document highlights, code actions (edits
are applied through Tiny VSC so they can touch closed files), code lenses (with resolve), document
and range formatting, on-type formatting, rename (with prepare), signature help, folding ranges,
inlay hints, document links, colors and color presentations, selection ranges, linked editing ranges
(with `editor.linkedEditing` on) and inline completions. The events `onDidChangeCodeLenses`,
`onDidChangeInlayHints`, `onDidChangeFoldingRanges` and `onDidChangeSemanticTokens` make the window ask
again. Also `createDiagnosticCollection` (Monaco markers, kept for
files that open later), `getDiagnostics` (this host's collections only), `getLanguages`,
`setTextDocumentLanguage`, `match`, `setLanguageConfiguration` and a basic `createLanguageStatusItem`.

Document and range semantic token providers color code the way the built-in language servers do. Each token
type is styled as the TextMate scope VS Code falls back to, or the scope from the extension's
`semanticTokenScopes` and `semanticTokenTypes` super types, so syntax themes color it. A theme's
`semanticTokenColors` apply to semantic tokens alone. Modifiers match in legend order, so
`variable.readonly` misses a token that also has a modifier listed before `readonly`. Results go as
edits once the window holds earlier data, whether the provider returns `SemanticTokensEdits` or full
tokens. `editor.semanticHighlighting.enabled` turns them off.

Inline completions show as ghost text. Tab or the inline suggestion commands accept them, partial accepts
included, and the item's command runs on accept. `handleDidShowCompletionItem`,
`handleDidPartiallyAcceptCompletionItem` and `handleEndOfLifetime` are called when the provider has them.

Workspace symbol providers (with `resolveWorkspaceSymbol`) join the `#` quick access next to the language
server results. Call and type hierarchy providers feed the References side bar view that
`references-view.showCallHierarchy` (Shift+Alt+H), `editor.showIncomingCalls`, `editor.showOutgoingCalls`,
`references-view.showTypeHierarchy`, `editor.showSupertypes` and `editor.showSubtypes` open, also from the
editor context menu. The view loads children as they expand, its title button turns the direction around,
and a click goes to the call site or the symbol. Language servers of the built-in LSP support feed it too.

While the debugger is stopped, an `EvaluatableExpressionProvider` decides what hovering evaluates, and
`InlineValuesProvider` results show after the line ends in the stopped frame's file. Variable lookups
search the frame's scopes, expressions go to the adapter's `evaluate`, and text shows as given.

Ignored: drop and paste edit providers, since Monaco 0.58 has no public registration for them.

### env, extensions, l10n

`env`: `appName` (Tiny VSC), `appRoot`, `appHost`, `language`, `machineId`, `sessionId`,
`uriScheme` (`tiny-vsc`), `shell`, `uiKind`, `clipboard`, `openExternal`, `asExternalUri`,
`remoteName` (undefined), `createTelemetryLogger`.

Tiny VSC sends no telemetry. `env.isTelemetryEnabled` is always false and `onDidChangeTelemetryEnabled` never
fires. `createTelemetryLogger(sender)` returns a logger whose `isUsageEnabled` and `isErrorsEnabled` are false
and whose `onDidChangeEnableStates` never fires. It never calls the sender's `sendEventData`, `sendErrorData`
or `flush`, because the sender is the extension's own transport. With the setting
`telemetry.logExtensionEvents` on, every `logUsage` and `logError` call adds one JSON line
`{time, extension, kind, event, data}` to `<data dir>/logs/telemetry.log` instead, so you can see what an
extension would have reported. Nothing in that file leaves the machine, and extensions are still told
telemetry is off. The palette command Open Extension Telemetry Log in the Developer category opens the file.

`extensions`: `getExtension`, `all`. Exports are only visible between extensions in the same host,
so Node extensions see each other, and web extensions only themselves. The built-in extensions Tiny VSC stands in
for are listed too, as active.
`l10n.t` fills `{0}` and `{name}` placeholders without translations.

### ExtensionContext

`subscriptions`, `globalState` and `workspaceState` (Mementos with `get`, `update`, `keys`,
`setKeysForSync`, persisted in Tiny VSC's state store), `secrets` (stored in the same store, not in
the OS keychain), `extensionUri`, `extensionPath`, `asAbsolutePath`, `storageUri`,
`globalStorageUri`, `logUri` (Tiny VSC does not create these folders, like VS Code),
`extensionMode` (Production), `extension`, a no-op `environmentVariableCollection`.

### tasks

`registerTaskProvider` adds the provided tasks to Run Task, after the tasks Tiny VSC detects, grouped by
their source. `fetchTasks` (with a `type` filter) returns provided and detected tasks, and `executeTask`
runs one. Shell and process executions run in a new terminal, with `${workspaceFolder}`, `${file}`,
`${fileDirname}` and the other file variables filled in. A `CustomExecution` runs its Pseudoterminal in a
terminal. `taskExecutions`, `TaskExecution.terminate`, `onDidStartTask`, `onDidEndTask`,
`onDidStartTaskProcess` and `onDidEndTaskProcess` (with the exit code) work across hosts. `Task`,
`ShellExecution` (command lines, or a command with `ShellQuoting` arguments), `ProcessExecution`,
`CustomExecution`, `TaskGroup`, `TaskScope`, `TaskRevealKind` (`Never` keeps the terminal hidden),
`TaskPanelKind` and `ShellQuoting` exist.

Task output goes through the task's problem matchers. Problems become editor markers with the owner
`task:<owner>` and show in the Problems panel, for closed files too. A task's problems clear when it
runs again. The built-in matchers are `$tsc`, `$tsc-watch`, `$go`, `$gcc`, `$eslint-stylish`,
`$eslint-compact`, `$jshint`, `$jshint-stylish`, `$lessc` and `$msCompile`. Matchers take `owner`,
`source`, `severity`, `fileLocation` (`absolute`, `relative` and `autoDetect`, with a base folder),
`base` to extend a named matcher, multi-line patterns with `loop`, and `background` begin and end
patterns. A watch task's problems clear when a new cycle begins, and the end of its first cycle counts
as done for the tasks that depend on it.

`.vscode/tasks.json` supports `shell`, `process`, `npm` (`script`, `path`) and `typescript`
(`tsconfig`, `option: "watch"`) tasks. Entries of other types run the provided task with the same
definition, so `{ "type": "go", "command": "build" }` runs golang.go's task. The keys `args`,
`options` (`cwd`, `env`, `shell`), top-level defaults, `osx`/`linux`/`windows` overrides, `problemMatcher`
(names, inline matchers, lists), `isBackground`, `presentation` (`reveal`, `focus`, `panel`, `clear`,
`echo`), `group` with `isDefault`, `dependsOn` with `dependsOrder` (`parallel` or `sequence`), `detail`
and `hide` all work. Tasks run in a task terminal that `presentation.panel` reuses, and a task that is
still running restarts. Run Build Task (Cmd+Shift+B or Ctrl+Shift+B) and Run Test Task run the group's
default task, or offer the group's tasks. Extension tasks bring their own `problemMatchers`,
`presentationOptions` and `group`.

### tests

`createTestController` shows the Testing view in the side bar. It lists each controller's items and
resolves them lazily through `resolveHandler`, with Run and Debug buttons per item and at the top, and
a Refresh button that calls `refreshHandler`. `createRunProfile` (every `TestRunProfileKind`,
`isDefault`, `runHandler`, `configureHandler`) and `createTestRun` (`enqueued`, `started`, `passed`,
`failed`, `skipped`, `errored`, `appendOutput`, `end`, cancellation) work. Each item shows its result
icon with the duration, and failed items expand to their messages. Run output and failures go to the Test Results
output channel, and the activity bar badge counts failed tests. `invalidateTestResults` clears results.
`TestRunRequest`, `TestMessage` (also `diff`), `TestTag`, `TestRunProfileKind`,
`TestMessageStackFrame`, `TestCoverageCount`, `FileCoverage`, `StatementCoverage`, `BranchCoverage`
and `DeclarationCoverage` exist. `addCoverage` fills a Coverage list in the Testing view with each
file's statement percentage, and the profile's `loadDetailedCoverage` marks covered and missed lines in
the editor gutter. Run Tests with Coverage uses the Coverage profile, and Clear Coverage removes it.
Branch and declaration details and `registerTestFollowupProvider` are ignored. Tests were tried with
`ms-python.python` (pytest, and coverage with pytest-cov) and `golang.go`.

### debug

`vscode.debug` drives Tiny VSC's Run and Debug view. `startDebugging` (a configuration or a launch.json name, with
`parentSession` and `noDebug`), `stopDebugging`, `activeDebugSession`, `activeStackItem`, `breakpoints`,
`addBreakpoints`, `removeBreakpoints`, `asDebugSourceUri` and `activeDebugConsole`, which writes to the Debug Console,
work. Every event fires, including `onDidStartDebugSession`, `onDidTerminateDebugSession`,
`onDidChangeActiveDebugSession`, `onDidChangeActiveStackItem`, `onDidChangeBreakpoints` and
`onDidReceiveDebugSessionCustomEvent` for adapter events outside the DAP specification. A `DebugSession` has
`customRequest` and `getDebugProtocolBreakpoint`. `Breakpoint`, `SourceBreakpoint`, `FunctionBreakpoint`,
`DataBreakpoint`, `DebugAdapterExecutable`, `DebugAdapterServer`, `DebugAdapterNamedPipeServer`,
`DebugAdapterInlineImplementation`, `DebugConfigurationProviderTriggerKind`, `DebugConsoleMode`, `DebugThread` and
`DebugStackFrame` exist.

Configuration providers resolve a launch the way VS Code does. `resolveDebugConfiguration` runs first, then the
`${...}` variables are filled in, then `resolveDebugConfigurationWithSubstitutedVariables` runs. A provider that returns
`undefined` cancels the launch, and `null` opens launch.json. `${command:name}` runs the command that the debugger's
`variables` map the name to, and `${config:name}` reads a setting. `provideDebugConfigurations` fills a new
launch.json for the active language and lists the dynamic configurations of a debugger in the picker.

The adapter of a session comes from the extension's descriptor factory first, then from the `program` (and `runtime`)
of its `contributes.debuggers` entry, then from Tiny VSC's built-in adapters and the `debug.adapters` setting.
`DebugAdapterExecutable` and `DebugAdapterServer` run through the core. `DebugAdapterNamedPipeServer` connects to a
Unix domain socket, or a named pipe on Windows. A `DebugAdapterInlineImplementation` runs in its extension host and
the messages are relayed. Child sessions from a `startDebugging` request ask the descriptor factory again. Adapter
trackers see every message along with the session's start, stop, errors and exit.

`contributes.debuggers` adds each labeled type to Select and Start Debugging, and its `configurationSnippets` to Add
Configuration in place of Tiny VSC's own templates for that type. `contributes.breakpoints` needs nothing, since every
file takes breakpoints. Extensions start on `onDebug`, `onDebugResolve:<type>` (also implied by a contributed debugger
type), `onDebugInitialConfigurations`, `onDebugDynamicConfigurations[:<type>]` and `onDebugAdapterProtocolTracker`.

`addBreakpoints` takes `SourceBreakpoint` in files and `FunctionBreakpoint`, which show in the Breakpoints view. The
view adds and edits function breakpoints itself, and sessions send them to adapters with
`supportsFunctionBreakpoints`. For adapters with `supportsDataBreakpoints`, Break on Value Change in the Variables
context menu adds a data breakpoint that lasts as long as its session. Data breakpoints from extensions stay in the
extension host and are reported as ignored, like `registerDebugVisualizationProvider` and
`registerDebugVisualizationTreeProvider`. The console mode, `compact` and the toolbar and view suppression options of
`startDebugging` change nothing. Tested with `ms-python.debugpy` (with `ms-python.python`), `golang.go` with Delve,
`vscjava.vscode-java-debug` with `redhat.java`, and `ms-vscode.js-debug`, whose Node sessions run as child sessions
over a named pipe.

### notebooks, comments, chat, lm

Tiny VSC has no notebook editor, comment threads, chat view or language models. These namespaces keep
what extensions create in memory and report it as ignored, so activation goes on.
`notebooks.createNotebookController`, `registerNotebookSerializer`, `createRendererMessaging`,
`comments.createCommentController` with `createCommentThread` and `chat.createChatParticipant` return
working objects. `lm.selectChatModels` resolves to no models, `lm.tools` is empty, `registerTool` is
ignored and `invokeTool` rejects with a `LanguageModelError`. The notebook classes
(`NotebookCellKind`, `NotebookCellData`, `NotebookData`, `NotebookCellOutput`,
`NotebookCellOutputItem`, `NotebookRange`, `NotebookEdit`), `CommentMode`,
`CommentThreadCollapsibleState`, `CommentThreadState`, the `LanguageModel*` message and part classes
and the `ChatResponse*Part` classes exist.

### Classes and enums

`Uri` (VS Code's parsing, formatting and `fsPath`, and subclasses that pass the components as one object,
like GitLens's `GitUri`), `Position`, `Range`, `Selection`, `Location`,
`Diagnostic`, `DiagnosticSeverity`, `DiagnosticRelatedInformation`, `DiagnosticTag`, `TextEdit`,
`SnippetTextEdit`, `WorkspaceEdit`, `SnippetString`, `MarkdownString`, `CompletionItem`,
`CompletionItemKind`, `CompletionList`, `Hover`, `SymbolInformation`, `DocumentSymbol`, `SymbolKind`,
`CodeLens`, `CodeAction`, `CodeActionKind`, `DocumentHighlight`, `DocumentLink`, `SignatureHelp`,
`SignatureInformation`, `ParameterInformation`, `InlayHint`, `InlayHintLabelPart`, `FoldingRange`,
`SelectionRange`, `Color`, `ColorInformation`, `ColorPresentation`, `ThemeColor`, `ThemeIcon`,
`TreeItem`, `TreeItemCollapsibleState`, `RelativePattern`, `EventEmitter`, `Disposable`,
`CancellationTokenSource`, `CancellationError`, `FileSystemError`, `SemanticTokensLegend`,
`SemanticTokensBuilder` (with a legend, tokens in any order), `SemanticTokensEdit`, `SemanticTokensEdits`,
`InlineCompletionItem`, `InlineCompletionList`, `CallHierarchyItem`, `CallHierarchyIncomingCall`,
`CallHierarchyOutgoingCall`, `TypeHierarchyItem`, `FileDecoration`,
`TelemetryTrustedValue`, `DocumentDropOrPasteEditKind`, `DocumentDropEdit`, `DocumentPasteEdit`,
`DataTransfer`, `DataTransferItem`, `LinkedEditingRanges`, `EvaluatableExpression`, `InlineValueText`,
`InlineValueVariableLookup`, `InlineValueEvaluatableExpression`, the `TabInput*` classes, `TerminalLink`,
`TerminalProfile`, `PortAttributes` and the enums `StatusBarAlignment`, `ViewColumn`, `ConfigurationTarget`,
`EndOfLine`, `FileType`, `ProgressLocation`, `ExtensionMode`, `UIKind`, `LogLevel`,
`TextEditorRevealType`, `DecorationRangeBehavior`, `OverviewRulerLane`, `QuickPickItemKind`,
`DocumentPasteTriggerKind`, `InlineCompletionTriggerKind`, `InputBoxValidationSeverity`, `TerminalExitReason`,
`TerminalShellExecutionCommandLineConfidence`, `PortAutoForwardAction`.

### authentication

`getSession` honors `createIfNone`, `silent`, `forceNewSession` (also with a `detail`) and
`clearSessionPreference`. `getAccounts`, `onDidChangeSessions` and `registerAuthenticationProvider` work too.

The built-in `github` provider uses Tiny VSC's GitHub sign-in, the token of `gh auth token`, `GH_TOKEN` or the
`github.token` setting. The token stays in memory. The first time an extension asks for a session it must pass
`createIfNone` or `forceNewSession`, and Tiny VSC asks whether the extension may use the account. Silent requests
return the session only once the extension was allowed. Without a token, `createIfNone` offers to sign in with
the GitHub CLI in a terminal or with a personal access token, which is saved as `github.token`.

Providers an extension registers answer `getSession` of every extension after the same consent question. For
`microsoft` and other providers no extension registered, silent requests return `undefined` and `createIfNone`
fails with an error that names the provider. Tiny VSC has no Accounts menu.

### scm

`createSourceControl(id, label, rootUri)` adds the source control to the Source Control view, under its label next
to the Git repositories. It shows the input box (`value`, `placeholder`, `visible`, `enabled`, with Cmd+Enter or the
button for `acceptInputCommand`), `statusBarCommands` in the header, `count` in the header and the view badge, and
every resource group with its resource states. A state shows its file name and folder, `strikeThrough`, `faded`,
`tooltip` and a `ThemeIcon` decoration. A click runs its `command`, or opens the file when it has none.
`commitTemplate` fills an empty input box. `quickDiffProvider` is kept but not used. The change markers in the
editor gutter come from the GitLens extension, which compares with the Git index and stages hunks, so they have no
place for another baseline.

### Built-in extensions

Tiny VSC stands in for these VS Code built-ins. They count as installed for `extensionDependencies`, and
`vscode.extensions.getExtension` returns them as active.

| Id | Exports |
| --- | --- |
| `vscode.git` | `getAPI(1)`, backed by Tiny VSC's Git extension. See below. |
| `vscode.git-base` | `getAPI(1)`. Remote source providers are accepted but not shown. |
| `vscode.typescript-language-features` | `getAPI(0)` whose `configurePlugin` is ignored. |
| `vscode.github`, `vscode.github-authentication` | None. The `github` authentication provider is built in. |
| `vscode.html-language-features`, `vscode.css-language-features`, `vscode.json-language-features`, `vscode.markdown-language-features`, `vscode.emmet` | None. |
| Language basics such as `vscode.docker`, `vscode.yaml`, `vscode.powershell`, `vscode.shellscript`, and every `vscode.theme-*` | None. Tiny VSC has these languages and themes itself. |

The `vscode.git` API offers `state` with `onDidChangeState`, `enabled` with `onDidChangeEnablement`,
`repositories`, `onDidOpenRepository`, `onDidCloseRepository`, `getRepository`, `getRepositoryRoot`, `toGitUri`,
`init` and `openRepository`. A repository has `rootUri`, `inputBox` (the commit message box of the Source Control
view) and `state` with `HEAD`, `refs`, `remotes`, `submodules`, `mergeChanges`, `indexChanges`,
`workingTreeChanges` and `onDidChange`. Its methods run git in the repository and appear in the Git output, and the
ones that change the repository refresh the Source Control view. They include `status`, `diff`, `diffWithHEAD`, `diffWith`,
`diffIndexWithHEAD`, `diffBetween`, `show`, `buffer`, `getCommit`, `log`, `getBranches`, `getBranch`, `getRefs`,
`getMergeBase`, `getConfig`, `setConfig`, `add`, `revert`, `clean`, `apply`, `commit`, `checkout`, `createBranch`,
`deleteBranch`, `tag`, `fetch`, `pull`, `push`, `merge` and the stash methods. Registrations such as
`registerCredentialsProvider` or `registerPushErrorHandler` are accepted and ignored.

`toGitUri` URIs (`git:` with a `{path, ref}` query, `~` for the index) open through `workspace.openTextDocument` as
read-only documents and through `workspace.fs.readFile` as bytes, and `vscode.diff` shows them in the diff editor.
`buffer` returns the exact bytes, binary files included.

## Implementation

`src/extensions/host/` holds both sides. `runtime/` is the environment-neutral `vscode` API that runs
inside a host. `worker-main.ts` and `node-main.ts` are the entry points, and `protocol.ts` is the
JSON message RPC both share. `vite-plugin.ts` bundles each entry into a single script string, so the
window can put the worker runtime and the extension code into one blob and write the Node runtime to
`<data dir>/exthost/`. `main/` is the window side, it starts hosts, answers their calls and renders
contributions. The Go backend runs the Node process with `exthost.start` (`internal/channels`),
reusing the framed stdio transport of language servers. Webview pages live in one layer of iframes over the
workbench, positioned over the views and tabs that show them, because moving an iframe in the DOM reloads it.
`internal/extensions/webview.go` keeps each webview's HTML and resource roots for the shells to serve.

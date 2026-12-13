import type { ExtensionManifest } from '../manifest';

export interface PositionDto {
    line: number;
    character: number;
}

export interface RangeDto {
    start: PositionDto;
    end: PositionDto;
}

/** A Uri in its JSON form. The window and the host send URIs as strings to keep messages small. */
export type UriDto = string;

export interface LocationDto {
    uri: UriDto;
    range: RangeDto;
}

export interface LocationLinkDto extends LocationDto {
    targetSelectionRange?: RangeDto;
    originSelectionRange?: RangeDto;
}

export interface MarkdownDto {
    value: string;
    isTrusted?: boolean;
    supportThemeIcons?: boolean;
    supportHtml?: boolean;
}

export interface TextEditDto {
    range: RangeDto;
    newText: string;
    snippet?: boolean;
}

export interface CommandDto {
    id: string;
    title: string;
    tooltip?: string;
    /** Set when the command has arguments that stay in the host. The window runs it with `$executeCachedCommand`. */
    cacheId?: number;
}

export type WorkspaceEditEntryDto =
    | { kind: 'text'; uri: UriDto; edit: TextEditDto }
    | { kind: 'create'; uri: UriDto; overwrite?: boolean; ignoreIfExists?: boolean; contents?: string }
    | { kind: 'delete'; uri: UriDto; recursive?: boolean; ignoreIfNotExists?: boolean }
    | { kind: 'rename'; from: UriDto; to: UriDto; overwrite?: boolean };

export interface WorkspaceEditDto {
    entries: WorkspaceEditEntryDto[];
}

export interface DiagnosticDto {
    range: RangeDto;
    message: string;
    /** VS Code's DiagnosticSeverity, Error 0 to Hint 3. */
    severity: number;
    source?: string;
    code?: string;
    codeHref?: string;
    tags?: number[];
    related?: { location: LocationDto; message: string }[];
}

export interface DocumentDto {
    uri: UriDto;
    languageId: string;
    version: number;
    text: string;
    eol: '\n' | '\r\n';
    isDirty: boolean;
}

export interface ContentChangeDto {
    range: RangeDto;
    rangeOffset: number;
    rangeLength: number;
    text: string;
}

export interface SelectionDto {
    anchor: PositionDto;
    active: PositionDto;
}

export interface EditorDto {
    id: string;
    uri: UriDto;
    selections: SelectionDto[];
    visibleRanges: RangeDto[];
    tabSize: number;
    insertSpaces: boolean;
    viewColumn: number;
}

export interface EditorsDto {
    active?: string;
    editors: EditorDto[];
}

export interface ConfigurationDto {
    defaults: Record<string, unknown>;
    user: Record<string, unknown>;
    workspace: Record<string, unknown>;
}

export interface ExtensionInfo {
    id: string;
    path: string;
    manifest: ExtensionManifest;
}

export interface InitData {
    platform: 'macos' | 'linux' | 'windows';
    appName: string;
    appRoot: string;
    dataDir: string;
    version: string;
    language: string;
    machineId: string;
    sessionId: string;
    shell: string;
    uiKind: 1 | 2;
    workspaceFolders: { uri: UriDto; name: string }[];
    configuration: ConfigurationDto;
    extensions: ExtensionInfo[];
    colorThemeKind: number;
    /** Token-protected base URL for webview documents and local resources. */
    webviewRoot: string;
}

export interface ActivateDto {
    id: string;
    /** Sent along, so a host started before the extension was installed can still run it. */
    info: ExtensionInfo;
    reason: string;
    globalState: Record<string, unknown>;
    workspaceState: Record<string, unknown>;
    secrets: Record<string, string>;
    storagePath?: string;
    globalStoragePath: string;
    logPath: string;
}

export interface QuickPickItemDto {
    label: string;
    description?: string;
    detail?: string;
    picked?: boolean;
    alwaysShow?: boolean;
    separator?: boolean;
    icon?: string;
}

export interface QuickPickOptionsDto {
    title?: string;
    placeHolder?: string;
    canPickMany?: boolean;
    matchOnDescription?: boolean;
    matchOnDetail?: boolean;
    value?: string;
}

export interface InputBoxOptionsDto {
    title?: string;
    prompt?: string;
    placeHolder?: string;
    value?: string;
    valueSelection?: [number, number];
    password?: boolean;
    validationMessage?: string;
}

export interface StatusBarItemDto {
    id: string;
    extensionId: string;
    name?: string;
    text: string;
    tooltip?: string;
    command?: CommandDto;
    alignment: 'left' | 'right';
    priority: number;
    visible: boolean;
    kind?: 'error' | 'warning';
    color?: string;
}

export interface TreeItemDto {
    handle: string;
    label: string;
    /** The label is Markdown, from the proposed `TreeItemLabel` with a `MarkdownString`. */
    labelMarkdown?: boolean;
    /** Ranges of the label shown in bold, `[start, end)`. */
    highlights?: [number, number][];
    description?: string;
    tooltip?: string | { markdown: string };
    /** No tooltip yet, but the provider has `resolveTreeItem`, so the window asks on hover. */
    resolveTooltip?: boolean;
    /** A codicon name, or a file path or http, https or data URL for each theme. */
    icon?: { codicon: string; color?: string } | { light: string; dark: string };
    /** File system path of a `file` resourceUri, for file icons and decorations. */
    resourcePath?: string;
    collapsibleState: 0 | 1 | 2;
    contextValue?: string;
    command?: CommandDto;
    checked?: boolean;
    checkboxTooltip?: string;
    accessibilityLabel?: string;
    accessibilityRole?: string;
}

export interface TreeViewOptionsDto {
    showCollapseAll: boolean;
    canSelectMany: boolean;
}

export interface DecorationRenderDto {
    color?: string;
    backgroundColor?: string;
    border?: string;
    borderColor?: string;
    borderRadius?: string;
    borderStyle?: string;
    borderWidth?: string;
    outline?: string;
    fontStyle?: string;
    fontWeight?: string;
    textDecoration?: string;
    opacity?: string;
    cursor?: string;
    isWholeLine?: boolean;
    overviewRulerColor?: string;
    gutterIconPath?: string;
    before?: AttachmentDto;
    after?: AttachmentDto;
    light?: DecorationRenderDto;
    dark?: DecorationRenderDto;
}

export interface AttachmentDto {
    contentText?: string;
    color?: string;
    backgroundColor?: string;
    margin?: string;
    fontStyle?: string;
    fontWeight?: string;
    textDecoration?: string;
    border?: string;
    width?: string;
    height?: string;
}

export interface DecorationOptionsDto {
    range: RangeDto;
    hoverMessage?: MarkdownDto[];
    renderOptions?: { before?: AttachmentDto; after?: AttachmentDto };
}

export interface FileStatDto {
    type: number;
    ctime: number;
    mtime: number;
    size: number;
}

export interface FileChangeDto {
    uri: UriDto;
    type: 1 | 2 | 3;
}

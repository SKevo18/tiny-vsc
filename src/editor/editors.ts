import type * as monaco from 'monaco-editor';
import { batch, createSignal } from 'solid-js';
import { createStore, produce } from 'solid-js/store';
import { bus } from '../lib/bus';
import { setContext } from '../lib/context';
import { debounce } from '../lib/emitter';
import { basename, extname } from '../lib/paths';
import { setting } from '../lib/settings';
import { loadState, saveState } from '../lib/storage';
import { showDialog } from '../workbench/dialog';
import { notify } from '../workbench/notifications';
import { appInfo } from '../lib/platform';
import { call } from '../lib/rpc';
import { acquireDocument, BinaryFileError, createUntitledDocument, getDocument, isUntitled, releaseDocument, restoreUntitledDocument, saveWithPrompt } from './documents';
import { acquireVirtualDocument, releaseVirtualDocument, virtualInput, virtualModel } from './virtualDocuments';
import { closeWebviewInput, openWithDefaultEditor } from './webviewEditors';

export type DiffSide =
    | { type: 'file'; path: string }
    | { type: 'git'; repo: string; rev: string; path: string }
    | { type: 'text'; content: string; language?: string; name: string }
    | { type: 'history'; path: string; id: string }
    | { type: 'empty'; name?: string }
    | { type: 'virtual'; uri: string; name: string };

export type EditorInput =
    | { kind: 'file'; id: string; path: string }
    | { kind: 'image'; id: string; path: string }
    /** A read-only document that is not a file, like a `git:` revision or an extension's content provider URI. `description` tells tabs of the same title apart. */
    | { kind: 'virtual'; id: string; uri: string; name: string; title: string; description: string }
    | { kind: 'diff'; id: string; title: string; description?: string; original: DiffSide; modified: DiffSide; repo?: string; path?: string }
    | { kind: 'page'; id: string; page: string; title: string; icon?: string; props?: Record<string, unknown> }
    | { kind: 'webview'; id: string; webviewId: string; viewType: string; title: string; icon?: { light: string; dark: string }; resource?: string };

export interface EditorGroup {
    id: number;
    inputs: EditorInput[];
    activeId?: string;
    previewId?: string;
    /** Most recently used input ids, newest first. */
    mru: string[];
}

export interface Selection {
    line: number;
    column?: number;
    endLine?: number;
    endColumn?: number;
}

export interface OpenOptions {
    groupId?: number;
    preview?: boolean;
    preserveFocus?: boolean;
    selection?: Selection;
    /** Open in a new group to the right of the active one. */
    sideBySide?: boolean;
}

const IMAGE_EXTENSIONS: Record<string, true> = { png: true, jpg: true, jpeg: true, gif: true, webp: true, bmp: true, ico: true, avif: true, tif: true, tiff: true };

const [state, setState] = createStore<{ groups: EditorGroup[]; activeGroupId: number }>({ groups: [{ id: 1, inputs: [], mru: [] }], activeGroupId: 1 });
export { state as editorState };

let nextGroupId = 2;
const closedStack: EditorInput[] = [];
const pendingSelections = new Map<string, Selection>();
const pendingFocus = new Set<string>();
const codeEditors = new Map<number, monaco.editor.ICodeEditor>();
const [activeEditorVersion, bumpActiveEditor] = createSignal(0);
const [revealTick, setRevealTick] = createSignal(0);
/** Increments on every open, so editors apply a new selection even when the tab did not change. */
export { revealTick };

export function fileInput(path: string): EditorInput {
    return Object.hasOwn(IMAGE_EXTENSIONS, extname(path)) ? { kind: 'image', id: `image:${path}`, path } : { kind: 'file', id: `file:${path}`, path };
}

export function pageInput(page: string, title: string, props?: Record<string, unknown>, icon?: string, key = ''): EditorInput {
    return { kind: 'page', id: `page:${page}:${key}`, page, title, props, icon };
}

export function diffInput(title: string, original: DiffSide, modified: DiffSide, extra: { description?: string; repo?: string; path?: string } = {}): EditorInput {
    return { kind: 'diff', id: `diff:${JSON.stringify([original, modified])}`, title, original, modified, ...extra };
}

export function inputTitle(input: EditorInput): string {
    if (input.kind === 'file' || input.kind === 'image') return isUntitled(input.path) ? input.path.slice('untitled:'.length) : basename(input.path);
    return input.title;
}

export function inputPath(input: EditorInput): string | undefined {
    if (input.kind === 'file' || input.kind === 'image') return input.path;
    if (input.kind === 'diff') return input.modified.type === 'file' ? input.modified.path : input.path;
    return undefined;
}

export function activeGroup(): EditorGroup {
    return state.groups.find((g) => g.id === state.activeGroupId) ?? state.groups[0];
}

export function activeInput(): EditorInput | undefined {
    const group = activeGroup();
    return group.inputs.find((i) => i.id === group.activeId);
}

/** The Monaco editor of the active group, when it shows a text file. Reactive. */
export function activeCodeEditor(): monaco.editor.ICodeEditor | undefined {
    activeEditorVersion();
    const kind = activeInput()?.kind;
    return kind === 'file' || kind === 'virtual' ? codeEditors.get(state.activeGroupId) : undefined;
}

export function registerCodeEditor(groupId: number, editor: monaco.editor.ICodeEditor | undefined): void {
    if (editor) codeEditors.set(groupId, editor);
    else codeEditors.delete(groupId);
    bumpActiveEditor((v) => v + 1);
}

export function notifyActiveEditorChanged(): void {
    bumpActiveEditor((v) => v + 1);
    updateContext();
}

export function takePendingSelection(inputId: string): Selection | undefined {
    const selection = pendingSelections.get(inputId);
    pendingSelections.delete(inputId);
    return selection;
}

/** True once after an open that asked for focus. */
export function takePendingFocus(inputId: string): boolean {
    return pendingFocus.delete(inputId);
}

function groupIndex(groupId: number): number {
    return state.groups.findIndex((g) => g.id === groupId);
}

function updateContext() {
    const input = activeInput();
    const path = input ? inputPath(input) : undefined;
    setContext('activeEditor', input?.kind);
    setContext('resourceFilename', path ? basename(path) : '');
    setContext('resourceExtname', path ? `.${extname(path)}` : '');
    setContext('editorLangId', path ? (getDocument(path)?.languageId() ?? '') : input?.kind === 'virtual' ? (virtualModel(input.uri)?.getLanguageId() ?? '') : '');
    setContext('activeEditorIsDiff', input?.kind === 'diff');
    setContext('activeWebviewPanelId', input?.kind === 'webview' ? input.viewType : '');
    setContext('activeCustomEditorId', input?.kind === 'webview' && input.resource ? input.viewType : '');
    setContext('multipleEditorGroups', state.groups.length > 1);
}

export function setActiveGroup(groupId: number): void {
    if (state.activeGroupId !== groupId) setState('activeGroupId', groupId);
    updateContext();
}

/** Opens an input. Reuses the tab when the input is already open in the target group. */
export async function openEditor(input: EditorInput, options: OpenOptions = {}): Promise<void> {
    let groupId = options.groupId ?? state.activeGroupId;
    if (options.sideBySide) groupId = splitGroup(groupId, false);
    const isOpen = () => state.groups.find((g) => g.id === groupId)?.inputs.some((i) => i.id === input.id) ?? false;
    if (!isOpen()) {
        if (!(await acquireInput(input))) return;
        // A double click opens a file twice. The first open added the tab meanwhile, which holds one reference.
        if (isOpen()) disposeInput(input);
    }
    if (options.selection) pendingSelections.set(input.id, options.selection);
    if (!options.preserveFocus) pendingFocus.add(input.id);
    const preview = (options.preview ?? false) && setting<boolean>('workbench.editor.enablePreview');
    const replaced = insertInput(groupId, input, preview);
    if (replaced) disposeInput(replaced);
    recordNavigation();
    setRevealTick((t) => t + 1);
    updateContext();
    persistSession();
}

/** Adds the input to a group and activates it. Returns a replaced preview input that needs cleanup. */
function insertInput(groupId: number, input: EditorInput, preview: boolean): EditorInput | undefined {
    let replaced: EditorInput | undefined;
    const index = groupIndex(groupId);
    if (index === -1) return undefined;
    batch(() => {
        setState(
            'groups',
            index,
            produce((group) => {
                const existing = group.inputs.findIndex((i) => i.id === input.id);
                if (existing === -1) {
                    const previewIndex = group.inputs.findIndex((i) => i.id === group.previewId);
                    const previewDoc = group.previewId?.startsWith('file:') ? getDocument(group.previewId.slice(5)) : undefined;
                    if (preview && previewIndex !== -1 && !previewDoc?.dirty()) {
                        replaced = group.inputs[previewIndex];
                        group.inputs.splice(previewIndex, 1, input);
                        group.mru = group.mru.filter((id) => id !== replaced?.id);
                    } else {
                        const activeIndex = group.inputs.findIndex((i) => i.id === group.activeId);
                        group.inputs.splice(activeIndex + 1, 0, input);
                    }
                    if (preview) group.previewId = input.id;
                } else if (!preview && group.previewId === input.id) {
                    group.previewId = undefined;
                }
                group.activeId = input.id;
                group.mru = [input.id, ...group.mru.filter((id) => id !== input.id)];
            }),
        );
        setState('activeGroupId', groupId);
    });
    return replaced;
}

/** Takes the document reference a text tab holds. Resolves false when the document cannot load, after telling the user. */
async function acquireInput(input: EditorInput): Promise<boolean> {
    try {
        if (input.kind === 'file') await acquireDocument(input.path);
        else if (input.kind === 'virtual') await acquireVirtualDocument(input.uri);
        return true;
    } catch (err) {
        if (err instanceof BinaryFileError) notify.info(err.message);
        else notify.error(err);
        return false;
    }
}

/** Releases the document reference a closed text tab held. */
function disposeInput(input: EditorInput) {
    if (input.kind === 'file') releaseDocument(input.path);
    else if (input.kind === 'virtual') releaseVirtualDocument(input.uri);
    else if (input.kind === 'webview' && !state.groups.some((g) => g.inputs.some((i) => i.id === input.id))) closeWebviewInput(input);
}

/** Changes the title and icon of an open webview tab in place, so the tab keeps its webview. Icons are image URLs. */
export function relabelWebviewInput(inputId: string, title: string, icon: { light: string; dark: string } | undefined): void {
    for (const [index, group] of state.groups.entries()) {
        if (!group.inputs.some((i) => i.id === inputId)) continue;
        setState(
            'groups',
            index,
            produce((draft) => {
                for (const input of draft.inputs) {
                    if (input.id !== inputId || input.kind !== 'webview') continue;
                    input.title = title;
                    input.icon = icon;
                }
            }),
        );
    }
}

export async function openFile(path: string, options: OpenOptions = {}): Promise<void> {
    if (await openWithDefaultEditor(path, options)) return;
    return openEditor(fileInput(path), options);
}

/**
 * Opens a URI the way VS Code does. Files and untitled documents open as text files, other schemes in a
 * read-only tab that their content provider fills.
 */
export function openUri(uri: monaco.Uri, options: OpenOptions = {}): Promise<void> {
    if (uri.scheme === 'file') return openFile(uri.fsPath, options);
    if (uri.scheme === 'untitled') return openFile(`untitled:${uri.path}`, options);
    return openEditor(virtualInput(uri), options);
}

export function newUntitledFile(languageId = 'plaintext', content = ''): Promise<void> {
    const doc = createUntitledDocument(languageId, content);
    return openEditor({ kind: 'file', id: `file:${doc.path}`, path: doc.path });
}

export function pinEditor(groupId: number, inputId: string): void {
    const index = groupIndex(groupId);
    if (index !== -1 && state.groups[index].previewId === inputId) setState('groups', index, 'previewId', undefined);
}

function fileTabCount(path: string): number {
    return state.groups.reduce((n, g) => n + g.inputs.filter((i) => i.kind === 'file' && i.path === path).length, 0);
}

async function confirmClose(input: EditorInput): Promise<boolean> {
    if (input.kind !== 'file') return true;
    const doc = getDocument(input.path);
    if (!doc?.dirty() || fileTabCount(input.path) > 1) return true;
    const result = await showDialog({
        message: `Do you want to save the changes you made to ${inputTitle(input)}?`,
        detail: "Your changes will be lost if you don't save them.",
        severity: 'warning',
        buttons: ['Save', "Don't Save"],
        cancel: 'Cancel',
    });
    if (result.button === 'Save') return saveWithPrompt(input.path);
    if (result.button === "Don't Save") {
        doc.setDirty(false);
        return true;
    }
    return false;
}

function removeGroup(groupId: number) {
    const index = groupIndex(groupId);
    setState('groups', (groups) => groups.filter((g) => g.id !== groupId));
    if (state.activeGroupId === groupId) setState('activeGroupId', state.groups[Math.max(0, index - 1)].id);
    codeEditors.delete(groupId);
}

export async function closeEditor(groupId: number, inputId: string, force = false): Promise<boolean> {
    const index = groupIndex(groupId);
    if (index === -1) return false;
    const input = state.groups[index].inputs.find((i) => i.id === inputId);
    if (!input) return false;
    if (!force && !(await confirmClose(input))) return false;
    batch(() => {
        setState(
            'groups',
            index,
            produce((group) => {
                group.inputs = group.inputs.filter((i) => i.id !== inputId);
                group.mru = group.mru.filter((id) => id !== inputId);
                if (group.previewId === inputId) group.previewId = undefined;
                if (group.activeId === inputId) group.activeId = group.mru[0];
            }),
        );
        if (state.groups[index].inputs.length === 0 && state.groups.length > 1) removeGroup(groupId);
    });
    if (input.kind !== 'webview') closedStack.push(input);
    if (closedStack.length > 50) closedStack.shift();
    disposeInput(input);
    updateContext();
    persistSession();
    return true;
}

export async function closeEditors(groupId: number, filter: (input: EditorInput, index: number) => boolean): Promise<void> {
    const group = state.groups.find((g) => g.id === groupId);
    if (!group) return;
    for (const input of group.inputs.filter(filter)) {
        if (!(await closeEditor(groupId, input.id))) return;
    }
}

export async function closeAllEditors(): Promise<void> {
    for (const group of [...state.groups]) await closeEditors(group.id, () => true);
}

export async function reopenClosedEditor(): Promise<void> {
    const input = closedStack.pop();
    if (input) await openEditor(input);
}

/** Creates a group to the right. With `copyActive` the active input opens there too. */
export function splitGroup(groupId = state.activeGroupId, copyActive = true): number {
    const index = groupIndex(groupId);
    const id = nextGroupId++;
    const source = state.groups[index];
    const input = source?.inputs.find((i) => i.id === source.activeId);
    setState('groups', (groups) => [...groups.slice(0, index + 1), { id, inputs: [], mru: [] }, ...groups.slice(index + 1)]);
    if (copyActive && input?.kind === 'webview') moveEditor(groupId, input.id, id, 0);
    else if (copyActive && input) void openEditor(input, { groupId: id });
    else setState('activeGroupId', id);
    updateContext();
    return id;
}

export function focusGroupAt(position: number): void {
    const group = state.groups[position];
    if (group) {
        setActiveGroup(group.id);
        codeEditors.get(group.id)?.focus();
    } else if (position === state.groups.length) {
        splitGroup();
    }
}

export function activateInput(groupId: number, inputId: string): void {
    const index = groupIndex(groupId);
    if (index === -1) return;
    batch(() => {
        setState('groups', index, 'activeId', inputId);
        setState('groups', index, 'mru', (mru) => [inputId, ...mru.filter((id) => id !== inputId)]);
        setState('activeGroupId', groupId);
    });
    pendingFocus.add(inputId);
    setRevealTick((t) => t + 1);
    updateContext();
}

export function cycleEditor(delta: number): void {
    const group = activeGroup();
    const index = group.inputs.findIndex((i) => i.id === group.activeId);
    const next = group.inputs[(index + delta + group.inputs.length) % group.inputs.length];
    if (next) activateInput(group.id, next.id);
}

/** Activates the editor at `index` in the active group, or the last one for -1. */
export function openEditorAtIndex(index: number): void {
    const group = activeGroup();
    const input = index < 0 ? group.inputs.at(-1) : group.inputs[index];
    if (input) activateInput(group.id, input.id);
}

/** Moves an input between groups or within a group (tab drag and drop). */
export function moveEditor(fromGroup: number, inputId: string, toGroup: number, toIndex: number): void {
    const from = groupIndex(fromGroup);
    const to = groupIndex(toGroup);
    const input = state.groups[from]?.inputs.find((i) => i.id === inputId);
    if (!input || to === -1) return;
    if (from === to) {
        setState(
            'groups',
            from,
            produce((group) => {
                const current = group.inputs.findIndex((i) => i.id === inputId);
                group.inputs.splice(current, 1);
                group.inputs.splice(Math.min(toIndex > current ? toIndex - 1 : toIndex, group.inputs.length), 0, input);
            }),
        );
        persistSession();
        return;
    }
    const merged = state.groups[to].inputs.some((i) => i.id === inputId);
    batch(() => {
        setState(
            'groups',
            to,
            produce((group) => {
                if (!merged) group.inputs.splice(Math.min(toIndex, group.inputs.length), 0, input);
                group.activeId = inputId;
                group.mru = [inputId, ...group.mru.filter((id) => id !== inputId)];
            }),
        );
        setState(
            'groups',
            from,
            produce((group) => {
                group.inputs = group.inputs.filter((i) => i.id !== inputId);
                group.mru = group.mru.filter((id) => id !== inputId);
                if (group.activeId === inputId) group.activeId = group.mru[0];
            }),
        );
        setState('activeGroupId', toGroup);
        if (state.groups[from].inputs.length === 0 && state.groups.length > 1) removeGroup(fromGroup);
    });
    if (merged) disposeInput(input);
    updateContext();
    persistSession();
}

export interface OpenEntry {
    group: EditorGroup;
    input: EditorInput;
}

/** All open inputs across groups, most recently used first. */
export function openInputs(): OpenEntry[] {
    const active = activeGroup();
    const ordered = [active, ...state.groups.filter((g) => g.id !== active.id)];
    return ordered.flatMap((group) =>
        group.mru.flatMap((id) => {
            const input = group.inputs.find((i) => i.id === id);
            return input ? [{ group, input }] : [];
        }),
    );
}

interface Location {
    path: string;
    line: number;
}

const back: Location[] = [];
const forward: Location[] = [];
let lastLocation: Location | undefined;

function currentLocation(): Location | undefined {
    const input = activeInput();
    if (input?.kind !== 'file') return undefined;
    return { path: input.path, line: codeEditors.get(state.activeGroupId)?.getPosition()?.lineNumber ?? 1 };
}

/** Records the location before a jump so Go Back can return to it. */
export function recordNavigation(): void {
    const location = currentLocation();
    if (lastLocation && (!location || lastLocation.path !== location.path || Math.abs(lastLocation.line - location.line) > 10)) {
        back.push(lastLocation);
        if (back.length > 100) back.shift();
        forward.length = 0;
    }
    lastLocation = location;
}

/** Called on cursor moves. Jumps of more than 10 lines count as navigation. */
export function trackCursor(path: string, line: number): void {
    if (lastLocation?.path === path && Math.abs(lastLocation.line - line) > 10) {
        back.push(lastLocation);
        forward.length = 0;
    }
    lastLocation = { path, line };
}

export async function navigate(direction: 'back' | 'forward'): Promise<void> {
    const from = direction === 'back' ? back : forward;
    const to = direction === 'back' ? forward : back;
    const target = from.pop();
    if (!target) return;
    const current = currentLocation();
    if (current) to.push(current);
    lastLocation = undefined;
    await openFile(target.path, { selection: { line: target.line } });
    lastLocation = target;
}

let sessionKey: string | undefined;
let backupKey: string | undefined;
let owner: { run: string; window: string } | undefined;

const EMPTY_WINDOW_SCOPE = 'empty-window';
const WINDOW_ID_KEY = 'tiny-vsc.windowId';
const BACKUP_SCOPE_KEY = 'tiny-vsc.backupScope';

interface UntitledBackup {
    path: string;
    languageId: string;
    content: string;
    /** Core run and window that wrote the backup. Backups from earlier runs belong to no open window. */
    run?: string;
    window?: string;
}

function untitledInputs(): string[] {
    return [...new Set(state.groups.flatMap((g) => g.inputs.flatMap((i) => (i.kind === 'file' && isUntitled(i.path) ? [i.path] : []))))];
}

export function hotExitEnabled(): boolean {
    return setting<string>('files.hotExit') !== 'off';
}

function ownedHere(backup: UntitledBackup): boolean {
    return backup.run === owner?.run && backup.window === owner?.window;
}

async function readBackups(key: string): Promise<UntitledBackup[]> {
    return (await call<UntitledBackup[] | null>('store.get', { key })) ?? [];
}

/**
 * Replaces this window's backups under `key` and drops the `claimed` ones. It reads the stored list
 * first, so windows that share a key never overwrite each other's backups.
 */
async function writeBackups(key: string, mine: UntitledBackup[], claimed: UntitledBackup[] = []): Promise<void> {
    const isClaimed = (b: UntitledBackup) => claimed.some((c) => c.run === b.run && c.window === b.window && c.path === b.path);
    const others = (await readBackups(key)).filter((b) => !ownedHere(b) && !isClaimed(b));
    await call('store.set', { key, value: [...others, ...mine] });
}

let backupQueue: Promise<unknown> = Promise.resolve();

/** Runs backup writes one after another, so an older write never lands after a newer one. */
function queueBackup(write: () => Promise<void>): Promise<void> {
    const next = backupQueue.then(write);
    backupQueue = Promise.allSettled([next]);
    return next;
}

function currentBackups(): UntitledBackup[] {
    const current = owner;
    if (!current || !hotExitEnabled()) return [];
    return untitledInputs().flatMap((path) => {
        const doc = getDocument(path);
        return doc && doc.model.getValueLength() > 0 ? [{ path, languageId: doc.languageId(), content: doc.model.getValue(), ...current }] : [];
    });
}

/** Backs up untitled documents as they change, so their text survives a quit or a crash. */
const persistUntitled = debounce(() => {
    const key = backupKey;
    if (!key) return;
    queueBackup(() => writeBackups(key, currentBackups())).catch((err: unknown) => {
        // The next edit writes the backup again, and closing the window asks about anything not stored.
        console.warn('cannot back up untitled files', err);
    });
}, 500);

/** Backs up this window's untitled documents now. Resolves the paths that are safely stored. */
export async function backupUntitled(): Promise<Set<string>> {
    persistUntitled.cancel();
    const key = backupKey;
    if (!key) return new Set();
    const mine = currentBackups();
    try {
        await queueBackup(() => writeBackups(key, mine));
    } catch (err) {
        // Nothing counts as stored then, so the close handler asks about every untitled file.
        console.warn('cannot back up untitled files', err);
        return new Set();
    }
    return new Set(mine.map((b) => b.path));
}

/** Removes this window's backups once its untitled files were saved or discarded on close. */
export async function dropUntitledBackups(): Promise<void> {
    persistUntitled.cancel();
    const key = backupKey;
    if (key) await queueBackup(() => writeBackups(key, []));
}

function persistSession() {
    if (!sessionKey) return;
    const keep = (i: EditorInput) => (i.kind === 'file' && (!isUntitled(i.path) || (getDocument(i.path)?.model.getValueLength() ?? 0) > 0)) || i.kind === 'image' || i.kind === 'page';
    const groups = state.groups.map((g) => ({ inputs: g.inputs.filter(keep), activeId: g.activeId }));
    saveState(sessionKey, groups);
    persistUntitled();
}

interface RestoredBackups {
    key: string;
    claimed: UntitledBackup[];
    /** Path of each restored document, in the order of `claimed`. It differs from the backup after a name collision. */
    restored: string[];
}

/** Recreates the backups under `key` that `take` accepts. */
async function restoreBackups(key: string, take: (backup: UntitledBackup) => boolean): Promise<RestoredBackups> {
    const claimed = (await readBackups(key)).filter(take);
    const restored = claimed.map((b) => restoreUntitledDocument(b.path, b.languageId, b.content).path);
    return { key, claimed, restored };
}

/**
 * Moves the restored backups into this window's backup. A backup leaves its old key only when the
 * document it became is part of the new backup, so a restore that went wrong never loses text.
 */
async function claimBackups(sources: RestoredBackups[]): Promise<void> {
    const key = backupKey;
    if (!key) return;
    const mine = currentBackups();
    const kept = new Set(mine.map((b) => b.path));
    await queueBackup(() => writeBackups(key, mine));
    for (const source of sources) {
        const moved = source.claimed.filter((_, i) => kept.has(source.restored[i]));
        if (moved.length > 0) await queueBackup(() => writeBackups(source.key, source.key === key ? mine : [], moved));
    }
}

/** Loads a file input's document for a restored tab. A failed load leaves the tab out, as a failed open does. */
async function loadRestored(input: EditorInput): Promise<EditorInput | undefined> {
    if (input.kind !== 'file') return input;
    try {
        await acquireDocument(input.path);
        return input;
    } catch (err) {
        if (err instanceof BinaryFileError) notify.info(err.message);
        else notify.error(err);
        return undefined;
    }
}

/** Adds a saved group's tabs at once. Their documents load in parallel and the group renders a single time. */
async function restoreGroup(groupId: number, inputs: EditorInput[], activeId: string | undefined): Promise<void> {
    const index = groupIndex(groupId);
    if (index === -1) return;
    const present = new Set(state.groups[index].inputs.map((i) => i.id));
    const unique = inputs.filter((input, i) => !present.has(input.id) && inputs.findIndex((other) => other.id === input.id) === i);
    const restored = (await Promise.all(unique.map(loadRestored))).filter((input) => input !== undefined);
    const active = restored.find((i) => i.id === activeId) ?? restored.at(-1);
    if (!active) return;
    batch(() => {
        setState(
            'groups',
            index,
            produce((group) => {
                group.inputs.push(...restored);
                group.activeId = active.id;
                group.mru = [active.id, ...restored.map((i) => i.id).filter((id) => id !== active.id), ...group.mru];
            }),
        );
        setState('activeGroupId', groupId);
    });
    setRevealTick((t) => t + 1);
    updateContext();
}

async function restoreTabs(key: string, untitled: Map<string, string>): Promise<void> {
    const saved = await loadState<{ inputs: EditorInput[]; activeId?: string }[]>(key, []);
    for (const [index, group] of saved.entries()) {
        let activeId = group.activeId;
        const inputs = group.inputs.flatMap((input) => {
            if (input.kind !== 'file' || !isUntitled(input.path)) return [input];
            const path = untitled.get(input.path);
            if (!path) return [];
            const restored = fileInput(path);
            if (input.id === group.activeId) activeId = restored.id;
            return [restored];
        });
        if (inputs.length === 0) continue;
        const groupId = index === 0 ? state.groups[0].id : splitGroup(state.groups.at(-1)?.id, false);
        await restoreGroup(groupId, inputs, activeId);
    }
}

/**
 * Restores the editors and untitled files of a workspace, or of an empty window when `workspaceRoot`
 * is undefined. Untitled backups come back when no open window owns them, which covers a quit or a
 * crash, a reload, and a window that switched folders. The first window of a run also adopts the
 * backups an empty window left behind, so text typed there is not stranded. A new window that opens files from
 * outside, like Finder's Open With, leaves its earlier tabs closed.
 */
export async function restoreSession(workspaceRoot: string | undefined, firstWindow: boolean, openingFiles: boolean): Promise<void> {
    const freshWindow = sessionStorage.getItem(WINDOW_ID_KEY) === null;
    if (freshWindow) sessionStorage.setItem(WINDOW_ID_KEY, crypto.randomUUID());
    owner = { run: appInfo().runId, window: sessionStorage.getItem(WINDOW_ID_KEY) ?? '' };
    const scope = workspaceRoot ?? EMPTY_WINDOW_SCOPE;
    const previousScope = sessionStorage.getItem(BACKUP_SCOPE_KEY);
    sessionStorage.setItem(BACKUP_SCOPE_KEY, scope);
    backupKey = `untitled:${scope}`;
    const run = owner.run;
    const sources = [await restoreBackups(backupKey, (b) => b.run !== run || ownedHere(b))];
    if (previousScope && previousScope !== scope) sources.push(await restoreBackups(`untitled:${previousScope}`, ownedHere));
    if (freshWindow && firstWindow && scope !== EMPTY_WINDOW_SCOPE && previousScope !== EMPTY_WINDOW_SCOPE) {
        sources.push(await restoreBackups(`untitled:${EMPTY_WINDOW_SCOPE}`, (b) => b.run !== run));
    }
    const own = sources[0];
    // A new window opened for files shows only them and the untitled text it adopts, like VS Code.
    if (!(freshWindow && openingFiles)) await restoreTabs(`editors:${scope}`, new Map(own.claimed.map((b, i) => [b.path, own.restored[i]])));
    const open = new Set(untitledInputs());
    for (const path of sources.flatMap((s) => s.restored)) {
        if (!open.has(path)) await openEditor(fileInput(path), { preserveFocus: true });
    }
    await claimBackups(sources);
    sessionKey = `editors:${scope}`;
    bus.untitledChanged.on(() => persistUntitled());
}

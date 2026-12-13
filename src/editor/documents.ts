import * as monaco from 'monaco-editor';
import { type Accessor, createSignal, type Setter } from 'solid-js';
import { bus } from '../lib/bus';
import { type Debounced, debounce } from '../lib/emitter';
import { errorMessage } from '../lib/format';
import { nativeFileDialog } from '../lib/fileDialogs';
import { basename } from '../lib/paths';
import { call, isDesktop, on } from '../lib/rpc';
import { setting } from '../lib/settings';
import { dismiss, notify, toasts } from '../workbench/notifications';
import { showInputBox } from '../workbench/quickinput';
import { applyText, formatDocument } from './format';
import { ensureHighlighting } from './highlight';
import { languageForPath } from './languages';

interface FileContent {
    content: string;
    encoding: string;
    bom: boolean;
    binary: boolean;
    size: number;
    mtime: number;
    readonly: boolean;
}

export class BinaryFileError extends Error {
    constructor(path: string) {
        super(`${basename(path)} is a binary file`);
        this.name = 'BinaryFileError';
    }
}

export interface TextDocument {
    /** Absolute path, or `untitled:N` for new files. */
    path: string;
    model: monaco.editor.ITextModel;
    dirty: Accessor<boolean>;
    languageId: Accessor<string>;
    encoding: string;
    bom: boolean;
    readonly: boolean;
    mtime: number;
    refs: number;
    savedVersion: number;
    setDirty: Setter<boolean>;
    setLanguageId: Setter<string>;
    autosave: Debounced<[]>;
}

const documents = new Map<string, TextDocument>();
const opening = new Map<string, Promise<TextDocument>>();
/** Documents whose language was chosen explicitly, by the language picker or an extension. Re-detection leaves them alone. */
const chosenLanguage = new Set<string>();
const [version, setVersion] = createSignal(0);
let untitledCounter = 0;

export function isUntitled(path: string): boolean {
    return path.startsWith('untitled:');
}

export function getDocument(path: string): TextDocument | undefined {
    return documents.get(path);
}

/** Documents with unsaved changes. Reactive. */
export function dirtyDocuments(): TextDocument[] {
    version();
    return [...documents.values()].filter((d) => d.dirty());
}

export function allDocuments(): TextDocument[] {
    version();
    return [...documents.values()];
}

function modelUri(path: string): monaco.Uri {
    return isUntitled(path) ? monaco.Uri.from({ scheme: 'untitled', path: path.slice('untitled:'.length) }) : monaco.Uri.file(path);
}

function applyIndentation(model: monaco.editor.ITextModel, languageId: string) {
    const tabSize = setting<number>('editor.tabSize', languageId);
    const insertSpaces = setting<boolean>('editor.insertSpaces', languageId);
    if (setting<boolean>('editor.detectIndentation', languageId)) model.detectIndentation(insertSpaces, tabSize);
    else model.updateOptions({ tabSize, insertSpaces });
}

function track(doc: TextDocument) {
    doc.model.onDidChangeContent(() => {
        const dirty = doc.model.getAlternativeVersionId() !== doc.savedVersion;
        if (dirty !== doc.dirty()) {
            doc.setDirty(dirty);
            setVersion((v) => v + 1);
        }
        if (dirty && !isUntitled(doc.path) && setting<string>('files.autoSave') === 'afterDelay') doc.autosave();
        if (isUntitled(doc.path)) bus.untitledChanged.fire();
    });
    doc.model.onDidChangeLanguage((e) => doc.setLanguageId(e.newLanguage));
}

/** Follows the file of a document, wherever it lives, so changes made outside the editor reach it. */
function watchFile(path: string, watch: boolean) {
    call(watch ? 'workspace.watchFile' : 'workspace.unwatchFile', { path }).catch((err: unknown) => {
        // The document still works, it only misses changes made outside the editor.
        console.warn(`cannot ${watch ? 'watch' : 'unwatch'} ${path}`, err);
    });
}

function createDocument(path: string, content: string, languageId: string, file?: FileContent): TextDocument {
    const model = monaco.editor.createModel(content, languageId, modelUri(path));
    applyIndentation(model, languageId);
    const [dirty, setDirty] = createSignal(false);
    const [lang, setLanguageId] = createSignal(languageId);
    const doc: TextDocument = {
        path,
        model,
        dirty,
        setDirty,
        languageId: lang,
        setLanguageId,
        encoding: file?.encoding ?? 'utf-8',
        bom: file?.bom ?? false,
        readonly: file?.readonly ?? false,
        mtime: file?.mtime ?? 0,
        refs: 0,
        savedVersion: model.getAlternativeVersionId(),
        autosave: debounce(() => {
            if (doc.dirty()) void saveDocument(path, 'auto');
        }, setting<number>('files.autoSaveDelay')),
    };
    track(doc);
    documents.set(path, doc);
    if (!isUntitled(path)) watchFile(path, true);
    setVersion((v) => v + 1);
    return doc;
}

async function load(path: string): Promise<TextDocument> {
    const file = await call<FileContent>('fs.readFile', { path });
    if (file.binary) throw new BinaryFileError(path);
    const firstLine = file.content.slice(0, file.content.indexOf('\n') >>> 0);
    const languageId = languageForPath(path, firstLine.slice(0, 200));
    await ensureHighlighting(languageId);
    const existing = documents.get(path);
    if (existing) return existing;
    return createDocument(path, file.content, languageId, file);
}

/** Opens (or reuses) the document for `path` and takes a reference to it. */
export async function acquireDocument(path: string): Promise<TextDocument> {
    let doc = documents.get(path);
    if (!doc) {
        let pending = opening.get(path);
        if (!pending) {
            pending = load(path).finally(() => opening.delete(path));
            opening.set(path, pending);
        }
        doc = await pending;
    }
    doc.refs += 1;
    return doc;
}

/** Drops a reference. Clean documents without references are disposed. */
export function releaseDocument(path: string): void {
    const doc = documents.get(path);
    if (!doc) return;
    doc.refs = Math.max(0, doc.refs - 1);
    if (doc.refs === 0 && !doc.dirty()) {
        doc.autosave.cancel();
        doc.model.dispose();
        documents.delete(path);
        chosenLanguage.delete(path);
        settleConflict(path);
        if (!isUntitled(path)) watchFile(path, false);
        setVersion((v) => v + 1);
    }
}

export function createUntitledDocument(languageId = 'plaintext', content = ''): TextDocument {
    untitledCounter += 1;
    const doc = createDocument(`untitled:Untitled-${untitledCounter}`, content, languageId);
    if (content) {
        doc.savedVersion = -1;
        doc.setDirty(true);
    }
    return doc;
}

/**
 * Recreates an untitled document from a backup, for hot exit. A backup whose name is already taken,
 * like two windows' Untitled-1, gets the next free name instead of being dropped.
 */
export function restoreUntitledDocument(path: string, languageId: string, content: string): TextDocument {
    if (documents.has(path)) return createUntitledDocument(languageId, content);
    untitledCounter = Math.max(untitledCounter, Number(path.slice('untitled:Untitled-'.length)) || 0);
    const doc = createDocument(path, content, languageId);
    doc.savedVersion = -1;
    doc.setDirty(true);
    return doc;
}

/** Changes the language of a document (the language mode picker). */
export async function setDocumentLanguage(doc: TextDocument, languageId: string): Promise<void> {
    chosenLanguage.add(doc.path);
    await ensureHighlighting(languageId);
    monaco.editor.setModelLanguage(doc.model, languageId);
    applyIndentation(doc.model, languageId);
}

/** Detects the language of open files again after file associations changed, except where one was chosen. */
export async function redetectLanguages(): Promise<void> {
    for (const doc of [...documents.values()]) {
        if (isUntitled(doc.path) || chosenLanguage.has(doc.path) || doc.model.isDisposed()) continue;
        const languageId = languageForPath(doc.path, doc.model.getLineContent(1).slice(0, 200));
        if (languageId === doc.languageId()) continue;
        await ensureHighlighting(languageId);
        if (doc.model.isDisposed()) continue;
        monaco.editor.setModelLanguage(doc.model, languageId);
        applyIndentation(doc.model, languageId);
    }
}

function applySaveParticipants(doc: TextDocument) {
    const lang = doc.languageId();
    let text = doc.model.getValue();
    const original = text;
    const eol = doc.model.getEOL();
    if (setting<boolean>('files.trimTrailingWhitespace', lang)) text = text.replaceAll(/[ \t]+(?=\r?\n|$)/g, '');
    if (setting<boolean>('files.trimFinalNewlines', lang)) text = text.replace(/(\r?\n)+$/, eol);
    if (setting<boolean>('files.insertFinalNewline', lang) && text.length > 0 && !text.endsWith('\n')) text += eol;
    if (text !== original) applyText(doc.model, text);
}

type SaveReason = 'explicit' | 'auto';

/** Saves in progress. They never reject, so anyone may wait for one. */
const saving = new Map<string, Promise<boolean>>();

/**
 * Writes a document to disk. Explicit saves also format (`editor.formatOnSave`) and run the
 * whitespace save rules. Auto saves after a delay skip formatting, like VS Code. When the file
 * changed on disk since the document last read or wrote it, the save stops and asks whether to
 * overwrite it, unless `overwrite` is set.
 */
export async function saveDocument(path: string, reason: SaveReason = 'explicit', overwrite = false): Promise<boolean> {
    const doc = documents.get(path);
    if (!doc || isUntitled(path)) return false;
    await saving.get(path);
    const run = writeDocument(doc, reason, overwrite);
    saving.set(path, run);
    try {
        return await run;
    } finally {
        if (saving.get(path) === run) saving.delete(path);
    }
}

async function writeDocument(doc: TextDocument, reason: SaveReason, overwrite: boolean): Promise<boolean> {
    doc.autosave.cancel();
    try {
        if (!overwrite && (await changedOnDisk(doc))) {
            // An auto save waits for the user to settle the conflict, a save the user asked for asks again.
            promptConflict(doc, reason === 'explicit');
            return false;
        }
        if (reason === 'explicit') {
            applySaveParticipants(doc);
            if (setting<boolean>('editor.formatOnSave', doc.languageId())) await formatDocument(doc.model, doc.path, true);
        }
        const content = doc.model.getValue();
        const versionAtSave = doc.model.getAlternativeVersionId();
        const stat = await call<{ mtime: number } | null>('fs.writeFile', { path: doc.path, content, encoding: doc.encoding, bom: doc.bom });
        doc.mtime = stat?.mtime ?? doc.mtime;
        doc.savedVersion = versionAtSave;
        doc.setDirty(doc.model.getAlternativeVersionId() !== versionAtSave);
        setVersion((v) => v + 1);
        settleConflict(doc.path);
        bus.fileSaved.fire({ path: doc.path, content });
        if (setting<boolean>('localHistory.enabled')) {
            call('history.add', { path: doc.path, content, source: reason }).catch((err: unknown) => console.warn('local history failed', err));
        }
        return true;
    } catch (err) {
        notify.error(`Failed to save '${basename(doc.path)}': ${errorMessage(err)}`);
        return false;
    }
}

/** Whether the file changed on disk since the document last read or wrote it. A deleted file did not. */
async function changedOnDisk(doc: TextDocument): Promise<boolean> {
    const stat = await call<{ mtime: number } | null>('fs.stat', { path: doc.path });
    return stat !== null && stat.mtime !== doc.mtime;
}

/** Saves an untitled or existing document under a new path. */
export async function saveDocumentAs(doc: TextDocument, target: string): Promise<TextDocument> {
    await call('fs.writeFile', { path: target, content: doc.model.getValue(), encoding: doc.encoding, bom: doc.bom });
    const saved = await acquireDocument(target);
    bus.fileSaved.fire({ path: target, content: saved.model.getValue() });
    return saved;
}

export async function saveAllDocuments(): Promise<void> {
    await Promise.all(dirtyDocuments().map((d) => saveDocument(d.path)));
}

/** Asks where to save a file. Resolves undefined when the user cancels. */
export async function pickSavePath(defaultPath?: string): Promise<string | undefined> {
    if (isDesktop) return (await nativeFileDialog('save', { defaultUri: defaultPath }))?.[0];
    return showInputBox({ prompt: 'Save as', value: defaultPath ?? '' });
}

/**
 * Saves a document, asking for a path first when it is untitled. Resolves false when the user
 * cancels or the write fails, so callers like the close prompt keep the window open.
 */
export async function saveWithPrompt(path: string, defaultDir?: string): Promise<boolean> {
    const doc = documents.get(path);
    if (!doc) return false;
    if (!isUntitled(path)) return saveDocument(path);
    const target = await pickSavePath(defaultDir);
    if (!target) return false;
    try {
        await saveDocumentAs(doc, target);
    } catch (err) {
        notify.error(`Failed to save '${basename(target)}': ${err instanceof Error ? err.message : String(err)}`);
        return false;
    }
    doc.setDirty(false);
    return true;
}

/** Discards unsaved changes by reloading from disk. */
export async function revertDocument(path: string): Promise<void> {
    const doc = documents.get(path);
    if (!doc) return;
    if (isUntitled(path)) {
        doc.model.setValue('');
        markSaved(doc, doc.mtime);
        return;
    }
    const file = await call<FileContent>('fs.readFile', { path });
    applyText(doc.model, file.content);
    markSaved(doc, file.mtime);
}

/** Records that the document holds what its file held at `mtime`. */
function markSaved(doc: TextDocument, mtime: number) {
    doc.mtime = mtime;
    doc.savedVersion = doc.model.getAlternativeVersionId();
    doc.setDirty(false);
    setVersion((v) => v + 1);
    settleConflict(doc.path);
}

/** Conflict notifications by path, kept after the user closes one until the document matches its file again. */
const conflicts = new Map<string, number>();

/**
 * Asks whether to overwrite the changed file with the unsaved changes or to load it and discard them, like VS Code's
 * save conflict. A document has one notification at a time. `again` shows it again after the user closed it.
 */
function promptConflict(doc: TextDocument, again: boolean) {
    const shown = conflicts.get(doc.path);
    if (shown !== undefined && (!again || toasts().some((toast) => toast.id === shown))) return;
    const name = basename(doc.path);
    // Both actions skip a document that was closed meanwhile, since the notification center keeps them clickable.
    const id = notify.warn(`'${name}' changed on disk and has unsaved changes. Overwrite the file with your changes, or load it from disk and discard them?`, {
        actions: [
            { label: 'Overwrite', primary: true, run: () => documents.get(doc.path) === doc && saveDocument(doc.path, 'explicit', true) },
            {
                label: 'Load from Disk',
                primary: true,
                run: () => documents.get(doc.path) === doc && revertDocument(doc.path).catch((err: unknown) => notify.error(`Failed to load '${name}': ${errorMessage(err)}`)),
            },
        ],
    });
    conflicts.set(doc.path, id);
}

function settleConflict(path: string) {
    const id = conflicts.get(path);
    if (id === undefined) return;
    conflicts.delete(path);
    dismiss(id);
}

/**
 * Brings a document in line with its file after a change outside the editor. A document without unsaved changes
 * takes the new content, one with them asks which side wins.
 */
async function followDisk(doc: TextDocument) {
    await saving.get(doc.path);
    let file: FileContent;
    try {
        file = await call<FileContent>('fs.readFile', { path: doc.path });
    } catch (err) {
        // The file was deleted or renamed outside the editor. The open document keeps its content.
        console.debug(`not reloading ${doc.path}`, err);
        return;
    }
    if (file.binary || documents.get(doc.path) !== doc) return;
    if (file.content === doc.model.getValue()) {
        markSaved(doc, file.mtime);
    } else if (!doc.dirty()) {
        applyText(doc.model, file.content);
        markSaved(doc, file.mtime);
    } else if (file.mtime !== doc.mtime) {
        promptConflict(doc, true);
    }
}

/** Documents comparing themselves with their file, mapped to whether another change arrived meanwhile. */
const following = new Map<string, boolean>();

/** Runs {@link followDisk} once at a time per document, so an older read never lands after a newer one. */
async function follow(doc: TextDocument) {
    if (following.has(doc.path)) {
        following.set(doc.path, true);
        return;
    }
    following.set(doc.path, false);
    try {
        await followDisk(doc);
    } finally {
        const again = following.get(doc.path);
        following.delete(doc.path);
        if (again && documents.get(doc.path) === doc) void follow(doc);
    }
}

on<{ paths: string[] }>('fs.fileChanged', ({ paths }) => {
    for (const path of paths) {
        const doc = documents.get(path);
        if (doc) void follow(doc);
    }
});

/** Saves dirty documents when the window loses focus, for `files.autoSave: onWindowChange` and `onFocusChange`. */
export function installAutoSaveOnBlur(): void {
    window.addEventListener('blur', () => {
        const mode = setting<string>('files.autoSave');
        if (mode === 'onWindowChange' || mode === 'onFocusChange') void saveAllDocuments();
    });
}

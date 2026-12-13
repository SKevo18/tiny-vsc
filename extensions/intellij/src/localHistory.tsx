import * as monaco from 'monaco-editor';
import { createEffect, createResource, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js';
import { acquireDocument, getDocument, isUntitled, releaseDocument } from '@/editor/documents';
import { activeInput, inputPath, openEditor, pageInput } from '@/editor/editors';
import { applyText } from '@/editor/format';
import { languageForPath } from '@/editor/languages';
import { editorOptions } from '@/editor/options';
import { type PageProps, registerPage } from '@/editor/pages';
import { bus } from '@/lib/bus';
import { copyToClipboard } from '@/lib/clipboard';
import { registerCommands } from '@/lib/commands';
import { registerDefaultKeybindings } from '@/lib/keybindings';
import { debounce } from '@/lib/emitter';
import { formatBytes, formatDate, fromNow } from '@/lib/format';
import { basename, dirname, tildify } from '@/lib/paths';
import { appInfo } from '@/lib/platform';
import { call } from '@/lib/rpc';
import { setting } from '@/lib/settings';
import { loadState, saveState } from '@/lib/storage';
import { notify } from '@/workbench/notifications';
import { showInputBox } from '@/workbench/quickinput';
import { Button, Codicon, EmptyState } from '@/workbench/ui';

interface HistoryEntry {
    id: string;
    time: number;
    size: number;
    source: string;
    hash: string;
}

interface DiffPair {
    original: string;
    originalTitle: string;
    /** Null compares against the live document. */
    modified: string | null;
    modifiedTitle: string;
}

const LABELS_KEY = 'localHistory.labels';
const [labels, setLabels] = createSignal<Record<string, Record<string, string>>>({});
let labelsLoaded = false;
const contentCache = new Map<string, string>();
let modelCounter = 0;

async function ensureLabels() {
    if (labelsLoaded) return;
    labelsLoaded = true;
    setLabels(await loadState<Record<string, Record<string, string>>>(LABELS_KEY, {}));
}

function attachLabel(path: string, id: string, label: string) {
    const next = { ...labels(), [path]: { ...labels()[path], [id]: label } };
    setLabels(next);
    saveState(LABELS_KEY, next);
}

async function readVersion(path: string, id: string): Promise<string> {
    const key = `${path}\n${id}`;
    const cached = contentCache.get(key);
    if (cached !== undefined) return cached;
    const content = await call<string>('history.read', { path, id });
    contentCache.set(key, content);
    return content;
}

function sourceLabel(path: string, entry: HistoryEntry): string {
    const label = labels()[path]?.[entry.id];
    if (label) return label;
    if (entry.source.startsWith('label:')) return entry.source.slice('label:'.length).trim();
    if (entry.source === 'auto') return 'Auto Save';
    if (entry.source === 'save' || entry.source === 'explicit') return 'Save';
    return entry.source;
}

function isLabelled(path: string, entry: HistoryEntry): boolean {
    return entry.source.startsWith('label:') || Boolean(labels()[path]?.[entry.id]);
}

function scratchModel(content: string, path: string): monaco.editor.ITextModel {
    modelCounter += 1;
    return monaco.editor.createModel(content, languageForPath(path), monaco.Uri.from({ scheme: 'local-history', path: `/${modelCounter}/${basename(path)}` }));
}

/** Side by side diff of two versions. The right side is the live document when `modified` is null. */
function HistoryDiff(props: { path: string; pair: DiffPair | undefined }) {
    let host!: HTMLDivElement;
    let editor: monaco.editor.IStandaloneDiffEditor | undefined;
    let scratch: monaco.editor.ITextModel[] = [];
    const [live, setLive] = createSignal<monaco.editor.ITextModel>();

    onMount(() => {
        editor = monaco.editor.createDiffEditor(host, {
            ...editorOptions(),
            renderSideBySide: setting<boolean>('diffEditor.renderSideBySide'),
            ignoreTrimWhitespace: setting<boolean>('diffEditor.ignoreTrimWhitespace'),
            originalEditable: false,
            automaticLayout: true,
        });
        let acquired = false;
        let disposed = false;
        acquireDocument(props.path)
            .then((doc) => {
                if (disposed) return releaseDocument(props.path);
                acquired = true;
                setLive(doc.model);
            })
            .catch((err: unknown) => notify.error(err));
        onCleanup(() => {
            disposed = true;
            editor?.dispose();
            for (const model of scratch) model.dispose();
            if (acquired) releaseDocument(props.path);
        });
    });

    createEffect(
        on([() => props.pair, live], ([pair, liveModel]) => {
            if (!editor || !pair || (pair.modified === null && !liveModel)) return;
            const previous = scratch;
            const original = scratchModel(pair.original, props.path);
            const modified = pair.modified === null ? liveModel : scratchModel(pair.modified, props.path);
            if (!modified) return;
            scratch = modified === liveModel ? [original] : [original, modified];
            editor.setModel({ original, modified });
            editor.getModifiedEditor().updateOptions({ readOnly: pair.modified !== null });
            for (const model of previous) model.dispose();
        }),
    );

    return <div class="lh-diff" ref={host} />;
}

function EntryRow(props: { path: string; entry: HistoryEntry; selected: boolean; onSelect: () => void }) {
    return (
        <div class="lh-row" classList={{ selected: props.selected }} onClick={() => props.onSelect()} title={`${formatDate(props.entry.time / 1000)}\n${props.entry.hash.slice(0, 12)}`}>
            <Codicon name={isLabelled(props.path, props.entry) ? 'tag' : props.entry.source === 'auto' ? 'save-all' : 'save'} />
            <div class="lh-row-texts">
                <div class="lh-row-main">
                    <span class="lh-row-label">{sourceLabel(props.path, props.entry)}</span>
                    <span class="lh-row-relative">{fromNow(props.entry.time / 1000)}</span>
                </div>
                <div class="lh-row-detail">
                    <span>{formatDate(props.entry.time / 1000)}</span>
                    <span>{formatBytes(props.entry.size)}</span>
                </div>
            </div>
        </div>
    );
}

async function loadPair(path: string, entries: HistoryEntry[], id: string | undefined, previous: boolean): Promise<DiffPair | undefined> {
    const index = entries.findIndex((e) => e.id === id);
    if (index === -1) return undefined;
    const entry = entries[index];
    const content = await readVersion(path, entry.id);
    const title = `${sourceLabel(path, entry)} (${fromNow(entry.time / 1000)})`;
    if (!previous) return { original: content, originalTitle: title, modified: null, modifiedTitle: 'Current' };
    const older = entries.at(index + 1);
    const olderContent = older ? await readVersion(path, older.id) : '';
    return { original: olderContent, originalTitle: older ? `${sourceLabel(path, older)} (${fromNow(older.time / 1000)})` : 'Empty', modified: content, modifiedTitle: title };
}

function HistoryHeader(props: { path: string; hasSelection: boolean; previous: boolean; onRevert: () => void; onTogglePrevious: () => void; onCopy: () => void; onLabel: () => void }) {
    return (
        <div class="lh-header">
            <Codicon name="history" />
            <span class="lh-title">{basename(props.path)}</span>
            <span class="lh-path">{tildify(dirname(props.path), appInfo().home)}</span>
            <span class="lh-spacer" />
            <Button secondary icon="discard" disabled={!props.hasSelection} onClick={() => props.onRevert()}>
                Revert to This Version
            </Button>
            <Button secondary icon="git-compare" classList={{ checked: props.previous }} disabled={!props.hasSelection} onClick={() => props.onTogglePrevious()}>
                {props.previous ? 'Compare with Current' : 'Compare with Previous'}
            </Button>
            <Button secondary icon="copy" disabled={!props.hasSelection} onClick={() => props.onCopy()}>
                Copy
            </Button>
            <Button secondary icon="tag" onClick={() => props.onLabel()}>
                Put Label
            </Button>
        </div>
    );
}

function LocalHistoryPage(props: PageProps) {
    const path = String(props.props.path ?? '');
    const [entries, setEntries] = createSignal<HistoryEntry[]>([]);
    const [selected, setSelected] = createSignal<string>();
    const [previous, setPrevious] = createSignal(false);
    const [loading, setLoading] = createSignal(true);

    const refresh = async () => {
        await ensureLabels();
        const list = await call<HistoryEntry[]>('history.list', { path });
        const newestFirst = list.toReversed();
        setEntries(newestFirst);
        setLoading(false);
        if (!newestFirst.some((e) => e.id === selected())) setSelected(newestFirst[0]?.id);
    };
    void refresh().catch((err: unknown) => notify.error(err));
    const refreshSoon = debounce(() => void refresh(), 400);
    const offSaved = bus.fileSaved.on((event) => event.path === path && refreshSoon());
    onCleanup(() => {
        offSaved();
        refreshSoon.cancel();
    });

    const [pair] = createResource(() => [entries(), selected(), previous()] as const, ([list, id, prev]) => loadPair(path, list, id, prev));

    const selectedContent = () => {
        const id = selected();
        return id ? readVersion(path, id) : Promise.resolve(undefined);
    };

    const revert = async () => {
        const content = await selectedContent();
        if (content === undefined) return;
        const doc = getDocument(path) ?? (await acquireDocument(path));
        applyText(doc.model, content);
        notify.info(`Reverted ${basename(path)} to the selected version.`);
    };

    const copy = async () => {
        const content = await selectedContent();
        if (content !== undefined) await copyToClipboard(content);
    };

    return (
        <div class="lh-page">
            <HistoryHeader
                path={path}
                hasSelection={Boolean(selected())}
                previous={previous()}
                onRevert={() => void revert()}
                onTogglePrevious={() => setPrevious(!previous())}
                onCopy={() => void copy()}
                onLabel={() => void putLabel(path).then(refresh)}
            />
            <div class="lh-body">
                <div class="lh-list" role="listbox">
                    <Show when={entries().length > 0} fallback={<EmptyState>{loading() ? 'Loading...' : 'No local history yet. Every save of this file adds a version.'}</EmptyState>}>
                        <For each={entries()}>{(entry) => <EntryRow path={path} entry={entry} selected={selected() === entry.id} onSelect={() => setSelected(entry.id)} />}</For>
                    </Show>
                </div>
                <div class="lh-diff-column">
                    <Show when={pair()}>
                        {(current) => (
                            <div class="lh-diff-titles">
                                <span>{current().originalTitle}</span>
                                <Codicon name="arrow-right" />
                                <span>{current().modifiedTitle}</span>
                            </div>
                        )}
                    </Show>
                    <HistoryDiff path={path} pair={pair()} />
                </div>
            </div>
        </div>
    );
}

function targetPath(path?: unknown): string | undefined {
    if (typeof path === 'string' && path) return path;
    const input = activeInput();
    const active = input ? inputPath(input) : undefined;
    return active && !isUntitled(active) ? active : undefined;
}

async function showLocalHistory(path?: unknown) {
    const target = targetPath(path);
    if (!target) {
        notify.info('Open a saved file to see its local history.');
        return;
    }
    await openEditor(pageInput('local-history', `Local History: ${basename(target)}`, { path: target }, 'history', target));
}

async function putLabel(path?: unknown) {
    const target = targetPath(path);
    if (!target) return;
    const label = await showInputBox({ prompt: 'Label for the current version', placeholder: 'Before refactoring' });
    if (!label) return;
    const doc = getDocument(target);
    const content = doc ? doc.model.getValue() : (await call<{ content: string }>('fs.readFile', { path: target })).content;
    const added = await call<HistoryEntry | null>('history.add', { path: target, content, source: `label: ${label}` });
    if (added) return;
    await ensureLabels();
    const last = (await call<HistoryEntry[]>('history.list', { path: target })).at(-1);
    if (last) attachLabel(target, last.id, label);
}

export function registerLocalHistory(): void {
    registerPage('local-history', LocalHistoryPage);
    registerDefaultKeybindings([{ key: 'mod+k mod+h', command: 'localHistory.show', when: 'editorFocus' }]);
    registerCommands([
        { id: 'localHistory.show', title: 'Show Local History', category: 'Local History', icon: 'history', run: showLocalHistory },
        { id: 'localHistory.putLabel', title: 'Put Label...', category: 'Local History', icon: 'tag', run: putLabel },
    ]);
}

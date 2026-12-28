import { createEffect, createMemo, createRoot, createSignal, For, on, Show } from 'solid-js';
import { openFile } from '@/editor/editors';
import { languageForPath } from '@/editor/languages';
import { bus } from '@/lib/bus';
import { debounce } from '@/lib/emitter';
import { basename, dirname, resolve } from '@/lib/paths';
import { call, on as onCoreEvent } from '@/lib/rpc';
import { setting } from '@/lib/settings';
import { loadState, saveState } from '@/lib/storage';
import { isViewVisible } from '@/workbench/layout';
import { notify } from '@/workbench/notifications';
import { registerPanelView } from '@/workbench/views';
import { Codicon, EmptyState, FileIcon, ProgressBar, VirtualList } from '@/workbench/ui';
import { workspaceRoot } from '@/workspace';
import { commentSyntax, findCommentTag, TODO_SEARCH_PATTERN, TODO_TAGS } from './todoMatch';

interface LineMatch {
    line: number;
    preview: string;
    previewOffset: number;
    ranges: [number, number][];
}

interface SearchResults {
    searchId: number;
    files: { path: string; matches: LineMatch[] }[];
}

interface SearchDone {
    searchId: number;
    cancelled: boolean;
    limitHit: boolean;
}

export interface TodoItem {
    path: string;
    rel: string;
    line: number;
    column: number;
    tag: string;
    text: string;
}

type Row = { kind: 'file'; path: string; rel: string; count: number } | { kind: 'item'; item: TodoItem };

const SELECTED_KEY = 'todo.selectedTags';
const MAX_RESULTS = 5000;
/** Search ids of this panel live far above the ones the Search view counts up from. */
const SEARCH_ID_BASE = 7_000_000_000;

const [items, setItems] = createSignal<TodoItem[]>([]);
const [scanning, setScanning] = createSignal(false);
const [stale, setStale] = createSignal(true);
const [limitHit, setLimitHit] = createSignal(false);
const [interrupted, setInterrupted] = createSignal(false);
/** Tags the pills narrow the list to. Empty shows every tag. */
const [selectedTags, setSelectedTags] = createSignal<ReadonlySet<string>>(new Set());
const [collapsed, setCollapsed] = createSignal<ReadonlySet<string>>(new Set());
let searchCounter = 0;
let currentSearch = -1;
let pending: TodoItem[] = [];
let scanRoot = '';
let scanEnd = Promise.withResolvers<void>();

const COMMENT_CLOSE = /\s*(\*\/|-->|--\}\}|-\}|\*\)|#\})\s*$/;

function toItems(root: string, rel: string, matches: LineMatch[]): TodoItem[] {
    const path = resolve(root, rel);
    const syntax = commentSyntax(languageForPath(path));
    return matches.flatMap((match) => {
        const found = findCommentTag(match.preview, syntax);
        if (!found) return [];
        const rest = match.preview.slice(found.index + found.tag.length).replace(COMMENT_CLOSE, '');
        const text = rest.replace(/^(\([^)]*\))?[\s:\])-]*/, '').trim() || match.preview.trim();
        return [{ path, rel, line: match.line, column: match.previewOffset + found.index + 1, tag: found.tag, text }];
    });
}

function excludes(): string[] {
    const globs = { ...setting<Record<string, boolean>>('files.exclude'), ...setting<Record<string, boolean>>('search.exclude') };
    return Object.entries(globs).flatMap(([glob, enabled]) => (enabled === true ? [glob] : []));
}

function endScan() {
    const { resolve: release } = scanEnd;
    scanEnd = Promise.withResolvers();
    setScanning(false);
    release();
}

function scan() {
    const root = workspaceRoot();
    if (!root) return;
    searchCounter += 1;
    currentSearch = SEARCH_ID_BASE + searchCounter;
    pending = [];
    scanRoot = root;
    setScanning(true);
    setStale(false);
    call('search.start', {
        searchId: currentSearch,
        root,
        query: { pattern: TODO_SEARCH_PATTERN, isRegex: true, caseSensitive: true },
        includes: [],
        excludes: excludes(),
        useIgnoreFiles: setting<boolean>('search.useIgnoreFiles'),
        maxResults: MAX_RESULTS,
    }).catch((err: unknown) => {
        endScan();
        notify.error(err, { source: 'TODO' });
    });
}

function listen() {
    onCoreEvent<SearchResults>('search.results', ({ searchId, files }) => {
        if (searchId !== currentSearch) return;
        for (const file of files) pending.push(...toItems(scanRoot, file.path, file.matches));
    });
    onCoreEvent<SearchDone>('search.done', (done) => {
        if (done.searchId !== currentSearch) return;
        const scanned = pending;
        pending = [];
        endScan();
        setInterrupted(done.cancelled);
        if (done.cancelled) return;
        setItems(scanned.toSorted((a, b) => a.rel.localeCompare(b.rel) || a.line - b.line));
        setLimitHit(done.limitHit);
    });
}

export async function workspaceTodos(): Promise<TodoItem[]> {
    while (workspaceRoot() && (stale() || scanning())) {
        const { promise } = scanEnd;
        if (!scanning()) scan();
        await promise;
    }
    return workspaceRoot() ? items() : [];
}

const visibleItems = () => {
    const selected = selectedTags();
    return selected.size === 0 ? items() : items().filter((item) => selected.has(item.tag));
};

function toggleTag(tag: string) {
    const next = new Set(selectedTags());
    if (next.has(tag)) next.delete(tag);
    else next.add(tag);
    setSelectedTags(next);
    saveState(SELECTED_KEY, [...next]);
}

function toggleFile(path: string) {
    const next = new Set(collapsed());
    if (next.has(path)) next.delete(path);
    else next.add(path);
    setCollapsed(next);
}

function FileRow(props: { row: Extract<Row, { kind: 'file' }> }) {
    return (
        <div class="list-row todo-file-row" onClick={() => toggleFile(props.row.path)} title={props.row.path}>
            <Codicon name={collapsed().has(props.row.path) ? 'chevron-right' : 'chevron-down'} class="twistie" />
            <FileIcon name={basename(props.row.path)} />
            <span class="todo-file-name">{basename(props.row.rel)}</span>
            <span class="todo-file-dir">{dirname(props.row.rel) === '.' ? '' : dirname(props.row.rel)}</span>
            <span class="badge todo-count">{props.row.count}</span>
        </div>
    );
}

function ItemRow(props: { item: TodoItem }) {
    const open = () => void openFile(props.item.path, { selection: { line: props.item.line, column: props.item.column, endColumn: props.item.column + props.item.tag.length }, preview: true });
    return (
        <div class="list-row todo-item-row" onClick={open} title={`${props.item.rel}:${props.item.line}`}>
            <span class={`todo-tag todo-tag-${props.item.tag.toLowerCase()}`}>{props.item.tag}</span>
            <span class="todo-text">{props.item.text}</span>
            <span class="todo-line">{props.item.line}</span>
        </div>
    );
}

function TagChips() {
    const counts = createMemo(() => Object.groupBy(items(), (item) => item.tag));
    return (
        <div class="todo-chips">
            <For each={TODO_TAGS}>
                {(tag) => (
                    <button
                        type="button"
                        class={`todo-chip todo-tag-${tag.toLowerCase()}`}
                        classList={{ selected: selectedTags().has(tag) }}
                        aria-pressed={selectedTags().has(tag)}
                        onClick={() => toggleTag(tag)}
                        title={selectedTags().has(tag) ? `Stop filtering by ${tag}` : `Show ${tag}`}
                    >
                        {tag}
                        <span class="todo-chip-count">{counts()[tag]?.length ?? 0}</span>
                    </button>
                )}
            </For>
            <Show when={limitHit()}>
                <span class="todo-limit">Showing the first {MAX_RESULTS} matches</span>
            </Show>
            <Show when={interrupted()}>
                <button type="button" class="todo-limit todo-link" onClick={scan}>
                    Another search interrupted the scan. Refresh
                </button>
            </Show>
        </div>
    );
}

function emptyMessage(): string {
    if (!workspaceRoot()) return 'Open a folder to list its TODO comments.';
    if (scanning()) return 'Scanning for TODO comments...';
    if (items().length > 0) return `No ${[...selectedTags()].join(' or ')} comments found.`;
    return 'No TODO, FIXME, HACK, XXX or BUG comments found.';
}

function TodoView() {
    const rows = createMemo<Row[]>(() => {
        const groups = Object.groupBy(visibleItems(), (item) => item.path);
        const hidden = collapsed();
        return Object.entries(groups).flatMap(([path, list = []]) => {
            const header: Row = { kind: 'file', path, rel: list[0]?.rel ?? path, count: list.length };
            return hidden.has(path) ? [header] : [header, ...list.map((item): Row => ({ kind: 'item', item }))];
        });
    });
    return (
        <div class="todo-view" data-context="todoFocus">
            <ProgressBar active={scanning()} />
            <TagChips />
            <Show when={rows().length > 0} fallback={<EmptyState>{emptyMessage()}</EmptyState>}>
                <VirtualList items={rows()} rowHeight={22} class="list todo-list" tabIndex={0} role="tree">
                    {(row) => (row.kind === 'file' ? <FileRow row={row} /> : <ItemRow item={row.item} />)}
                </VirtualList>
            </Show>
        </div>
    );
}

/** Lists the TODO, FIXME, HACK, XXX and BUG comments of the workspace in a panel, like IntelliJ's TODO tool window. */
export function registerTodoPanel(): void {
    listen();
    void loadState<string[]>(SELECTED_KEY, []).then((tags) => setSelectedTags(new Set(tags.filter((tag) => TODO_TAGS.some((known) => known === tag)))));
    registerPanelView({
        id: 'todo',
        title: 'TODO',
        icon: 'checklist',
        order: 4,
        component: TodoView,
        badge: () => visibleItems().length || undefined,
        actions: () => [
            { icon: 'refresh', title: 'Refresh', run: scan },
            { icon: 'collapse-all', title: 'Collapse All', run: () => setCollapsed(new Set(items().map((i) => i.path))) },
            { icon: 'expand-all', title: 'Expand All', run: () => setCollapsed(new Set<string>()) },
        ],
    });
    const markStale = debounce(() => setStale(true), 1000);
    bus.fileSaved.on(() => markStale());
    createRoot(() => {
        createEffect(
            on([() => isViewVisible('todo'), stale, workspaceRoot, scanning], ([visible, isStale, root, busy]) => {
                if (visible && isStale && root && !busy) scan();
            }),
        );
        createEffect(on(workspaceRoot, () => setStale(true), { defer: true }));
    });
}

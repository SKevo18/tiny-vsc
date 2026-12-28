import * as monaco from 'monaco-editor';
import { createMemo, createRoot, createSignal, Show } from 'solid-js';
import { openFile } from '@/editor/editors';
import { basename, dirname, relative, tildify } from '@/lib/paths';
import { appInfo } from '@/lib/platform';
import { Codicon, EmptyState, FileIcon, Highlighted, ProgressBar, VirtualList } from '@/workbench/ui';
import { workspaceRoot } from '@/workspace';
import { workspaceScanRunning } from './scan';
import { type ProblemFile, problemCounts, problemFiles } from './store';

type Row = { kind: 'file'; file: ProblemFile; count: number } | { kind: 'marker'; file: ProblemFile; marker: monaco.editor.IMarker };

const [filter, setFilter] = createSignal('');
const [showErrors, setShowErrors] = createSignal(true);
const [showWarnings, setShowWarnings] = createSignal(true);
const [showInfos, setShowInfos] = createSignal(true);
const [collapsed, setCollapsed] = createSignal<Set<string>>(new Set());
export { setShowErrors, setShowInfos, setShowWarnings, showErrors, showInfos, showWarnings };

export function collapseAllProblems(): void {
    setCollapsed(new Set(problemFiles().map((f) => f.resource.toString())));
}

const SEVERITY_ICON: Record<number, string> = {
    [monaco.MarkerSeverity.Error]: 'error',
    [monaco.MarkerSeverity.Warning]: 'warning',
    [monaco.MarkerSeverity.Info]: 'info',
    [monaco.MarkerSeverity.Hint]: 'info',
};

function severityVisible(severity: monaco.MarkerSeverity): boolean {
    if (severity === monaco.MarkerSeverity.Error) return showErrors();
    if (severity === monaco.MarkerSeverity.Warning) return showWarnings();
    return severity === monaco.MarkerSeverity.Info && showInfos();
}

function codeText(marker: monaco.editor.IMarker): string {
    return typeof marker.code === 'object' ? marker.code.value : (marker.code ?? '');
}

/** Tool and rule of a problem, like `ts(2304)`. */
export function markerOrigin(marker: monaco.editor.IMarker): string {
    const code = codeText(marker);
    return `${marker.source ?? ''}${code ? `(${code})` : ''}`;
}

function matches(file: ProblemFile, marker: monaco.editor.IMarker, query: string): boolean {
    if (!query) return true;
    const negate = query.startsWith('!');
    const needle = (negate ? query.slice(1) : query).toLowerCase();
    if (!needle) return true;
    const hit = [marker.message, marker.source ?? '', codeText(marker), file.path].some((text) => text.toLowerCase().includes(needle));
    return negate ? !hit : hit;
}

const rows = createRoot(() =>
    createMemo<Row[]>(() => {
    const out: Row[] = [];
    const query = filter().trim();
    for (const file of problemFiles()) {
        const markers = file.markers.filter((m) => severityVisible(m.severity) && matches(file, m, query));
        if (markers.length === 0) continue;
        out.push({ kind: 'file', file, count: markers.length });
        if (collapsed().has(file.resource.toString())) continue;
        for (const marker of markers) out.push({ kind: 'marker', file, marker });
    }
    return out;
    }),
);

function toggle(file: ProblemFile, open?: boolean) {
    const key = file.resource.toString();
    const isOpen = !collapsed().has(key);
    const want = open ?? !isOpen;
    if (want === isOpen) return;
    const next = new Set(collapsed());
    if (want) next.delete(key);
    else next.add(key);
    setCollapsed(next);
}

function reveal(row: Row, preserveFocus = false) {
    if (row.kind === 'file') {
        toggle(row.file);
        return;
    }
    if (row.file.resource.scheme !== 'file') return;
    const m = row.marker;
    void openFile(row.file.path, { selection: { line: m.startLineNumber, column: m.startColumn, endLine: m.endLineNumber, endColumn: m.endColumn }, preserveFocus });
}

function folderLabel(path: string): string {
    const root = workspaceRoot();
    const rel = root ? relative(root, dirname(path)) : undefined;
    return rel ?? tildify(dirname(path), appInfo().home);
}

function FileRow(props: { file: ProblemFile; count: number }) {
    return (
        <>
            <Codicon class="problems-twistie" name={collapsed().has(props.file.resource.toString()) ? 'chevron-right' : 'chevron-down'} />
            <FileIcon name={basename(props.file.path)} />
            <span class="problems-file-name">{basename(props.file.path)}</span>
            <span class="problems-description">{folderLabel(props.file.path)}</span>
            <span class="badge problems-count">{props.count}</span>
        </>
    );
}

function MarkerRow(props: { marker: monaco.editor.IMarker }) {
    return (
        <>
            <Codicon class={`problems-severity ${SEVERITY_ICON[props.marker.severity]}`} name={SEVERITY_ICON[props.marker.severity] ?? 'info'} />
            <span class="problems-message" title={props.marker.message}>
                <Highlighted text={props.marker.message.split('\n')[0]} />
            </span>
            <span class="problems-description">{markerOrigin(props.marker)}</span>
            <span class="problems-description">
                [Ln {props.marker.startLineNumber}, Col {props.marker.startColumn}]
            </span>
        </>
    );
}

function onKeyDown(event: KeyboardEvent, focused: () => number, setFocused: (i: number) => void) {
    const list = rows();
    const row = list[focused()];
    if (event.key === 'ArrowDown') setFocused(Math.min(list.length - 1, focused() + 1));
    else if (event.key === 'ArrowUp') setFocused(Math.max(0, focused() - 1));
    else if (event.key === 'Enter' && row) reveal(row);
    else if (event.key === ' ' && row) reveal(row, true);
    else if (event.key === 'ArrowLeft' && row) {
        if (row.kind === 'file') toggle(row.file, false);
        else setFocused(list.findIndex((r) => r.kind === 'file' && r.file === row.file));
    } else if (event.key === 'ArrowRight' && row?.kind === 'file') toggle(row.file, true);
    else return;
    event.preventDefault();
}

export function ProblemsView() {
    const [focused, setFocused] = createSignal(0);
    const total = () => problemCounts().errors + problemCounts().warnings + problemCounts().infos;
    return (
        <div class="problems-view" data-context="problemsFocus">
            <ProgressBar active={workspaceScanRunning()} />
            <div class="problems-filter">
                <input class="input" placeholder="Filter (e.g. text, !exclude)" value={filter()} onInput={(e) => setFilter(e.currentTarget.value)} />
            </div>
            <Show when={rows().length > 0} fallback={<EmptyState>{total() === 0 ? 'No problems have been detected in the workspace.' : 'No results found with provided filter criteria.'}</EmptyState>}>
                <VirtualList items={rows()} rowHeight={22} class="list problems-list" tabIndex={0} role="tree" scrollToIndex={focused()} onKeyDown={(e) => onKeyDown(e, focused, setFocused)}>
                    {(row, index) => (
                        <div
                            class="list-row problems-row"
                            classList={{ selected: index() === focused(), focused: index() === focused(), marker: row.kind === 'marker' }}
                            onClick={() => {
                                setFocused(index());
                                reveal(row, row.kind === 'marker');
                            }}
                            onDblClick={() => reveal(row)}
                        >
                            {row.kind === 'file' ? <FileRow file={row.file} count={row.count} /> : <MarkerRow marker={row.marker} />}
                        </div>
                    )}
                </VirtualList>
            </Show>
        </div>
    );
}

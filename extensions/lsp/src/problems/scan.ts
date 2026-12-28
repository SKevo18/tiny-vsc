import * as monaco from 'monaco-editor';
import { createEffect, createRoot, createSignal, on as onSignal } from 'solid-js';
import { languageForPath } from '@/editor/languages';
import { getExtensionExports } from '@/extensions/registry';
import { registerCommands } from '@/lib/commands';
import { debounce } from '@/lib/emitter';
import { dirname, fileUri, isInside, join, pathFromUri } from '@/lib/paths';
import { call, on } from '@/lib/rpc';
import { setting } from '@/lib/settings';
import { registerSettings } from '@/lib/settings-schema';
import { dismiss, notify, withProgress } from '@/workbench/notifications';
import { workspaceRoot } from '@/workspace';
import type { LanguagesApi } from '@ext/languages/src/index';
import type { LanguageClient } from '../client';
import type { CancellationLike } from '../connection';
import { fromUri, toMarker } from '../convert';
import { setDiagnostics } from '../diagnostics';
import { clientForFile, onDidCreateClient } from '../manager';
import type { Diagnostic, DocumentDiagnosticReport } from '../protocol';
import { lspLanguageId, type ServerSpec, serverSpecs } from '../servers';
import { cachedCount, cachedFiles, cacheProblems, dropCachedFile } from './cache';

const FILE_TIMEOUT_MS = 5000;
/** Servers often publish twice for a new document, a quick syntax pass and then the full check. */
const SETTLE_MS = 750;
const START_TIMEOUT_MS = 30_000;
const WORKSPACE_PULL_TIMEOUT_MS = 120_000;
const CONCURRENCY = 6;
/** Many servers clear a file's diagnostics when it closes. An empty list this soon after a close does not mean the problems are fixed. */
const CLOSE_GRACE_MS = 10_000;
const RECHECK_DELAY_MS = 300;
const MARKDOWN_OWNER = 'markdownlint';

interface Target {
    path: string;
    languageId: string;
    specs: ServerSpec[];
    markdown: boolean;
}

interface WorkspaceReport {
    items: { uri: string; kind: 'full' | 'unchanged'; items?: Diagnostic[] }[];
}

type Job = () => Promise<void>;

const [scanning, setScanning] = createSignal(false);
let controller: AbortController | undefined;
/** Whether closed files show cached problems. A scan turns this on and clearing the cache turns it off. */
let caching = false;
/** When a file last closed, by path. */
const closedAt = new Map<string, number>();
/** Files with cached problems that changed on disk, waiting for a new check. */
const changed = new Set<string>();
let recheck: { controller: AbortController; done: Promise<void> } | undefined;
/** Results a running scan holds back because the cache has more problems for that file. */
const reductions = new Map<string, () => void>();
export { scanning as workspaceScanRunning };

/**
 * Caches what a check found, unless an editor opened the file meanwhile and shows live problems. Servers often report
 * a file in steps, so a scan holds back results with fewer problems until it ends instead of letting the count jump.
 */
function storeResult(owner: string, path: string, markers: monaco.editor.IMarkerData[]) {
    if (!caching || monaco.editor.getModel(monaco.Uri.file(path))) return;
    const key = `${owner} ${path}`;
    if (scanning() && markers.length < cachedCount(owner, path)) {
        reductions.set(key, () => cacheProblems(owner, path, markers));
        return;
    }
    reductions.delete(key);
    cacheProblems(owner, path, markers);
}

/** Moves the live problems of the language servers for one file, or for every closed file, into the cache. */
function cacheLiveProblems(resource?: monaco.Uri) {
    const live = monaco.editor
        .getModelMarkers({ resource })
        .filter((m) => m.owner.startsWith('lsp:') && m.resource.scheme === 'file' && (resource || !monaco.editor.getModel(m.resource)));
    for (const markers of Map.groupBy(live, (m) => `${m.owner} ${m.resource.toString()}`).values()) {
        const [{ owner, resource: file }] = markers;
        cacheProblems(owner, file.fsPath, markers);
        setDiagnostics(owner, fromUri(file), []);
    }
}

export function clearCachedProblems(): void {
    caching = false;
    controller?.abort();
    recheck?.controller.abort();
    changed.clear();
    closedAt.clear();
    reductions.clear();
    for (const path of cachedFiles()) dropCachedFile(path);
}

function tokenFor(signal: AbortSignal): CancellationLike {
    return {
        get isCancellationRequested() {
            return signal.aborted;
        },
        onCancellationRequested(listener) {
            signal.addEventListener('abort', listener, { once: true });
            return { dispose: () => signal.removeEventListener('abort', listener) };
        },
    };
}

/** The files a language server or markdownlint can check. Files with a model already get live diagnostics. */
function targetsFor(paths: string[]): Target[] {
    const lint = getExtensionExports<LanguagesApi>('tiny-vsc.languages')?.lintMarkdown !== undefined;
    const specs = setting<boolean>('lsp.enabled') ? serverSpecs() : [];
    return paths.flatMap((path) => {
        if (monaco.editor.getModel(monaco.Uri.file(path))) return [];
        const languageId = languageForPath(path);
        const matching = specs.filter((spec) => spec.languages.includes(languageId));
        const markdown = lint && languageId === 'markdown';
        return matching.length > 0 || markdown ? [{ path, languageId, specs: matching, markdown }] : [];
    });
}

async function collectTargets(root: string): Promise<Target[] | undefined> {
    const status = await call<{ ready: boolean }>('index.status', { root });
    if (!status.ready) {
        notify.info('The file index is still being built. Try the scan again in a moment.', { source: 'Problems' });
        return undefined;
    }
    const files = await call<string[]>('index.list', { root });
    return targetsFor(files.map((rel) => join(root, rel)));
}

async function whenRunning(client: LanguageClient, signal: AbortSignal): Promise<boolean> {
    if (client.state() !== 'starting') return client.state() === 'running';
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const off = client.onDidChangeCapabilities.on(() => {
        if (client.state() !== 'starting') resolve(client.state() === 'running');
    });
    const timer = setTimeout(() => resolve(false), START_TIMEOUT_MS);
    const abort = () => resolve(false);
    signal.addEventListener('abort', abort, { once: true });
    const running = await promise;
    off();
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    return running;
}

/** Groups targets by the client of each of their servers. Folders share a lookup, since roots come from marker files. */
async function clientsFor(targets: Target[]): Promise<Map<LanguageClient, Target[]>> {
    const lookups = new Map<string, Promise<LanguageClient | undefined>>();
    const pairs = await Promise.all(
        targets.flatMap((target) =>
            target.specs.map(async (spec) => {
                const key = `${spec.name}\u0000${dirname(target.path)}`;
                const lookup = lookups.get(key) ?? clientForFile(spec, target.path).catch(() => undefined);
                lookups.set(key, lookup);
                return [await lookup, target] as const;
            }),
        ),
    );
    const byClient = new Map<LanguageClient, Target[]>();
    for (const [client, target] of pairs) if (client) byClient.set(client, [...(byClient.get(client) ?? []), target]);
    return byClient;
}

/** Asks a server that supports it for the diagnostics of the whole workspace in one request. */
async function pullWorkspace(client: LanguageClient, targets: Target[], signal: AbortSignal): Promise<boolean> {
    const options = client.provider<{ identifier?: string; workspaceDiagnostics?: boolean }>('diagnosticProvider', 'textDocument/diagnostic');
    if (!options?.workspaceDiagnostics) return false;
    const wanted = new Set(targets.map((t) => t.path));
    const token = tokenFor(AbortSignal.any([signal, AbortSignal.timeout(WORKSPACE_PULL_TIMEOUT_MS)]));
    try {
        const report = await client.request<WorkspaceReport>('workspace/diagnostic', { identifier: options.identifier, previousResultIds: [] }, token);
        for (const item of report.items ?? []) {
            const path = pathFromUri(item.uri);
            if (item.kind === 'full' && wanted.has(path)) storeResult(client.owner, path, (item.items ?? []).map(toMarker));
        }
        return true;
    } catch (err) {
        if (signal.aborted) return true;
        client.log(`[Warn] workspace/diagnostic failed, opening files one by one instead: ${err instanceof Error ? err.message : String(err)}`);
        return false;
    }
}

/** Take the diagnostics of the files a check has open. */
const waiters = new Map<string, (diagnostics: Diagnostic[]) => void>();

const waiterKey = (client: LanguageClient, path: string) => `${client.key}\u0000${path}`;

/**
 * Takes the diagnostics of closed files into the cache and returns true to keep them out of the live markers. A slow
 * server still publishes after its file was checked and closed, then clears the file, so those results count and the
 * clearing does not.
 */
function interceptDiagnostics(client: LanguageClient, uri: string, diagnostics: Diagnostic[]): boolean {
    if (!caching || !uri.startsWith('file:')) return false;
    const path = pathFromUri(uri);
    const waiter = waiters.get(waiterKey(client, path));
    waiter?.(diagnostics);
    if (monaco.editor.getModel(monaco.Uri.file(path))) {
        cacheProblems(client.owner, path, []);
        return false;
    }
    if (waiter) return true;
    const justClosed = scanning() || performance.now() - (closedAt.get(path) ?? -Infinity) < CLOSE_GRACE_MS;
    if (diagnostics.length > 0 || !justClosed) storeResult(client.owner, path, diagnostics.map(toMarker));
    return true;
}

/** The last diagnostics a server publishes for a file before it goes quiet or the timeout passes, or undefined when it publishes none. */
function nextPublish(client: LanguageClient, path: string, signal: AbortSignal): Promise<Diagnostic[] | undefined> {
    const key = waiterKey(client, path);
    const { promise, resolve } = Promise.withResolvers<Diagnostic[] | undefined>();
    let latest: Diagnostic[] | undefined;
    let settle: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
        clearTimeout(settle);
        clearTimeout(timeout);
        signal.removeEventListener('abort', done);
        waiters.delete(key);
        resolve(latest);
    };
    const timeout = setTimeout(done, FILE_TIMEOUT_MS);
    signal.addEventListener('abort', done, { once: true });
    waiters.set(key, (diagnostics) => {
        latest = diagnostics;
        clearTimeout(settle);
        settle = setTimeout(done, SETTLE_MS);
    });
    return promise;
}

async function readText(path: string): Promise<string | undefined> {
    const file = await call<{ content: string; binary: boolean }>('fs.readFile', { path });
    return file.binary ? undefined : file.content;
}

/**
 * Opens one file to a server without an editor, collects its diagnostics and closes it again. When the server stays
 * silent, the cached problems remain, unless `edited` says they belong to an older version of the file.
 */
async function scanFile(client: LanguageClient, target: Target, signal: AbortSignal, edited: boolean): Promise<void> {
    const text = await readText(target.path);
    if (text === undefined || signal.aborted || client.state() !== 'running') return;
    const uri = fileUri(target.path);
    const pull = client.provider<{ identifier?: string }>('diagnosticProvider', 'textDocument/diagnostic');
    if (!client.openUnmanaged(uri, lspLanguageId(target.languageId, target.path), text)) return;
    try {
        const diagnostics = pull
            ? await client.request<DocumentDiagnosticReport>('textDocument/diagnostic', { textDocument: { uri }, identifier: pull.identifier }, tokenFor(signal)).then((r) => (r.kind === 'full' ? (r.items ?? []) : []))
            : await nextPublish(client, target.path, signal);
        if (!signal.aborted && (diagnostics || edited)) storeResult(client.owner, target.path, (diagnostics ?? []).map(toMarker));
    } finally {
        closedAt.set(target.path, performance.now());
        client.closeUnmanaged(uri);
    }
}

async function runPool(jobs: Job[], signal: AbortSignal, onDone: () => void): Promise<void> {
    let next = 0;
    const worker = async () => {
        while (next < jobs.length && !signal.aborted) {
            const job = jobs[next];
            next += 1;
            try {
                await job?.();
            } catch (err) {
                // One unreadable file or failed request should not stop the scan of the others.
                console.warn('workspace scan job failed', err);
            }
            onDone();
        }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, worker));
}

/** One job per file and server, or one per server that answers workspace diagnostics in a single request. */
async function planJobs(targets: Target[], signal: AbortSignal, edited: boolean): Promise<Job[]> {
    const lint = getExtensionExports<LanguagesApi>('tiny-vsc.languages')?.lintMarkdown;
    const jobs: Job[] = [];
    if (lint) {
        for (const target of targets.filter((t) => t.markdown)) {
            jobs.push(async () => {
                const text = await readText(target.path);
                if (text !== undefined && !signal.aborted) storeResult(MARKDOWN_OWNER, target.path, await lint(target.path, text));
            });
        }
    }
    const byClient = await clientsFor(targets.filter((t) => t.specs.length > 0));
    for (const [client, list] of byClient) {
        if (!(await whenRunning(client, signal))) continue;
        if (client.provider<{ workspaceDiagnostics?: boolean }>('diagnosticProvider', 'textDocument/diagnostic')?.workspaceDiagnostics) {
            jobs.push(async () => {
                if (!(await pullWorkspace(client, list, signal))) for (const target of list) await scanFile(client, target, signal, edited);
            });
        } else {
            for (const target of list) jobs.push(() => scanFile(client, target, signal, edited));
        }
    }
    return jobs;
}

/** Problems in the scanned files, from the scan and from servers that report unopened files themselves. */
function summarize(targets: Target[], aborted: boolean): string {
    let problems = 0;
    let files = 0;
    for (const target of targets) {
        const count = monaco.editor.getModelMarkers({ resource: monaco.Uri.file(target.path) }).length;
        problems += count;
        if (count > 0) files += 1;
    }
    return `${aborted ? 'Workspace scan cancelled.' : 'Workspace scan finished.'} Found ${problems} problems in ${files} of ${targets.length} files.`;
}

async function runScan(root: string, signal: AbortSignal): Promise<void> {
    const all = await collectTargets(root);
    if (!all || signal.aborted) return;
    if (all.length === 0) {
        notify.info('No file in this workspace has a language server or linter to check it.', { source: 'Problems' });
        return;
    }
    const max = Math.max(1, setting<number>('problems.scanWorkspace.maxFiles'));
    if (all.length > max) notify.warn(`The workspace has ${all.length} files to check. Only the first ${max} are scanned. Raise problems.scanWorkspace.maxFiles to scan more.`, { source: 'Problems' });
    const targets = all.slice(0, max);
    // Earlier results stay until their file is checked again, so a rescan does not empty the list first.
    caching = true;
    cacheLiveProblems();
    const toast = notify.info(`Scanning ${targets.length} files for problems...`, { source: 'Problems', sticky: true, actions: [{ label: 'Cancel', run: cancelWorkspaceScan }] });
    try {
        await withProgress('Scanning workspace for problems', async (report) => {
            report('Starting language servers');
            const jobs = await planJobs(targets, signal, false);
            let done = 0;
            report(`0 of ${jobs.length}`);
            await runPool(jobs, signal, () => report(`${(done += 1)} of ${jobs.length}`));
        });
        if (!signal.aborted) {
            const known = new Set(all.map((t) => t.path));
            for (const path of cachedFiles()) if (!known.has(path) && !monaco.editor.getModel(monaco.Uri.file(path))) dropCachedFile(path);
        }
    } finally {
        for (const apply of reductions.values()) apply();
        reductions.clear();
        dismiss(toast);
    }
    notify.info(summarize(targets, signal.aborted), { source: 'Problems' });
}

export async function scanWorkspace(): Promise<void> {
    const root = workspaceRoot();
    if (!root) {
        notify.info('Open a folder to scan it for problems.');
        return;
    }
    if (controller) {
        notify.info('A workspace scan is already running.', { source: 'Problems' });
        return;
    }
    controller = new AbortController();
    setScanning(true);
    try {
        recheck?.controller.abort();
        await recheck?.done;
        await runScan(root, controller.signal);
    } finally {
        controller = undefined;
        setScanning(false);
        if (changed.size > 0) recheckSoon();
    }
}

export function cancelWorkspaceScan(): void {
    controller?.abort();
}

async function checkChangedFiles(signal: AbortSignal): Promise<void> {
    const paths = [...changed];
    changed.clear();
    const stats = await Promise.all(paths.map((path) => call<unknown>('fs.stat', { path })));
    for (const [i, path] of paths.entries()) if (stats[i] === null) dropCachedFile(path);
    const jobs = await planJobs(targetsFor(paths.filter((_, i) => stats[i] !== null)), signal, true);
    await runPool(jobs, signal, () => undefined);
    // The files an aborted check did not reach stay queued.
    if (signal.aborted && caching) for (const path of paths) changed.add(path);
}

const recheckSoon = debounce(() => {
    // The end of a scan or recheck starts the next one.
    if (controller || recheck) return;
    const run = new AbortController();
    const done = checkChangedFiles(run.signal)
        .catch((err: unknown) => console.warn('cannot check changed files for problems', err))
        .finally(() => {
            recheck = undefined;
            if (changed.size > 0) recheckSoon();
        });
    recheck = { controller: run, done };
}, RECHECK_DELAY_MS);

/** Queues cached files that changed on disk, or whose folder moved or went away. */
function queueChanged(changes: { path: string; kind: string }[], overflow: boolean) {
    const paths = new Set(changes.map((c) => c.path));
    const moved = new Set(changes.filter((c) => c.kind !== 'modify').map((c) => c.path));
    for (const path of cachedFiles()) {
        let affected = overflow || paths.has(path);
        for (let dir = dirname(path); !affected && dir !== dirname(dir); dir = dirname(dir)) affected = moved.has(dir);
        if (affected) changed.add(path);
    }
    if (changed.size > 0) recheckSoon();
}

/** Hands a file's problems from the cache to its editor and back once the editor closes. */
function trackModel(model: monaco.editor.ITextModel) {
    if (model.uri.scheme !== 'file') return;
    const path = model.uri.fsPath;
    for (const key of reductions.keys()) if (key.endsWith(` ${path}`)) reductions.delete(key);
    cacheProblems(MARKDOWN_OWNER, path, []);
    model.onWillDispose(() => {
        const root = workspaceRoot();
        if (!caching || !root || !isInside(root, path)) return;
        closedAt.set(path, performance.now());
        cacheLiveProblems(model.uri);
        // markdownlint clears its markers itself, and unsaved edits make the live problems outdated.
        if (model.getLanguageId() !== 'markdown' && model.getVersionId() === 1) return;
        changed.add(path);
        recheckSoon();
    });
}

/** Keeps cached problems until their file is checked again. */
function trackChanges() {
    on<{ changes: { path: string; kind: string }[]; overflow: boolean }>('fs.changed', ({ changes, overflow }) => queueChanged(changes, overflow));
    for (const model of monaco.editor.getModels()) trackModel(model);
    monaco.editor.onDidCreateModel(trackModel);
    onDidCreateClient((client) => {
        client.interceptDiagnostics = (uri, diagnostics) => interceptDiagnostics(client, uri, diagnostics);
    });
    createRoot(() => createEffect(onSignal(workspaceRoot, clearCachedProblems, { defer: true })));
}

export function registerWorkspaceScan(): void {
    registerSettings({
        'problems.scanWorkspace.maxFiles': { type: 'number', default: 2000, description: 'The most files Scan Workspace for Problems checks. Larger workspaces are cut off with a warning.' },
    });
    registerCommands([
        { id: 'problems.scanWorkspace', title: 'Scan Workspace for Problems...', category: 'Problems', icon: 'checklist', run: scanWorkspace },
        { id: 'problems.clearWorkspaceScan', title: 'Clear Cached Problems', category: 'Problems', icon: 'clear-all', run: clearCachedProblems },
        { id: 'problems.cancelWorkspaceScan', title: 'Cancel Workspace Scan', category: 'Problems', run: cancelWorkspaceScan },
    ]);
    trackChanges();
}

import type * as monaco from 'monaco-editor';
import { type Accessor, createSignal } from 'solid-js';
import { Emitter } from '@/lib/emitter';
import { basename, fileUri, pathFromUri } from '@/lib/paths';
import { call } from '@/lib/rpc';
import { setting } from '@/lib/settings';
import { openFile } from '@/editor/editors';
import { notify } from '@/workbench/notifications';
import { appendOutput } from '@/contrib/output';
import { CLIENT_CAPABILITIES } from './capabilities';
import { configurationSection, pushedSettings } from './config';
import { Connection, type CancellationLike } from './connection';
import { fromUri, toRange } from './convert';
import { clearFiles, setDiagnostics } from './diagnostics';
import { applyWorkspaceEdit } from './edits';
import { clearProgress, reportProgress } from './progress';
import type * as lsp from './protocol';
import { type Candidate, lspLanguageId, type ServerSpec } from './servers';

export type ClientState = 'starting' | 'running' | 'stopped' | 'failed';

interface OpenDocument {
    model: monaco.editor.ITextModel;
    uri: string;
    opened: boolean;
    listener: monaco.IDisposable;
}

export interface FileWatcher {
    globPattern: string | { baseUri: string | { uri: string }; pattern: string };
    kind?: number;
}

const MAX_RESTARTS = 3;

function delay(ms: number): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, ms);
    return promise;
}
const STABLE_MS = 180_000;

/** One running language server for one root folder. */
export class LanguageClient {
    readonly spec: ServerSpec;
    readonly root: string;
    readonly key: string;
    readonly command: Candidate;
    readonly state: Accessor<ClientState>;
    /** Fires when capabilities change through registration, start or stop. */
    readonly onDidChangeCapabilities = new Emitter<void>();
    /** Fires for `workspace/*\/refresh` requests, with the feature name like `semanticTokens`. */
    readonly onRefresh = new Emitter<string>();
    /** Fire after didOpen and after each didChange, for pull diagnostics. */
    readonly onDidOpen = new Emitter<monaco.editor.ITextModel>();
    readonly onDidChange = new Emitter<monaco.editor.ITextModel>();
    readonly documents = new Map<string, OpenDocument>();
    /** Fires after diagnostics of a file were published to the markers. */
    readonly onDidPublishDiagnostics = new Emitter<{ uri: string; diagnostics: lsp.Diagnostic[] }>();
    /** Sees published diagnostics first. Returning true keeps them out of the markers, for files the workspace scan opened. */
    interceptDiagnostics?: (uri: string, diagnostics: lsp.Diagnostic[]) => boolean;
    capabilities: lsp.ServerCapabilities = {};
    watchers: FileWatcher[] = [];
    #setState: (state: ClientState) => void;
    #documentsVersion = createSignal(0);
    #connection?: Connection;
    #dynamic = new Map<string, lsp.Registration>();
    #published = new Set<string>();
    #restarts = 0;
    #startedAt = 0;
    #stopping = false;
    #onFatal: (client: LanguageClient) => void;

    constructor(spec: ServerSpec, root: string, command: Candidate, onFatal: (client: LanguageClient) => void) {
        this.spec = spec;
        this.root = root;
        this.key = `${spec.name}\u0000${root}`;
        this.command = command;
        this.#onFatal = onFatal;
        const [state, setState] = createSignal<ClientState>('starting');
        this.state = state;
        this.#setState = setState;
    }

    get name(): string {
        return this.spec.name;
    }

    get owner(): string {
        return `lsp:${this.spec.name}`;
    }

    log(text: string): void {
        appendOutput(this.spec.name, text);
    }

    /** Options of a provider, from the initialize result or a dynamic registration. */
    provider<T = unknown>(capability: keyof lsp.ServerCapabilities, method: string): T | undefined {
        if (this.state() !== 'running') return undefined;
        for (const registration of this.#dynamic.values()) if (registration.method === method) return (registration.registerOptions ?? {}) as T;
        const value = this.capabilities[capability];
        return value === undefined || value === false || value === null ? undefined : (value as T);
    }

    request<T>(method: string, params: unknown, token?: CancellationLike): Promise<T> {
        if (!this.#connection || this.state() !== 'running') return Promise.reject(new Error(`${this.name} is not running`));
        return this.#connection.request<T>(method, params, token);
    }

    notify(method: string, params?: unknown): void {
        if (this.state() === 'running') this.#connection?.notify(method, params);
    }

    async start(): Promise<void> {
        this.#setState('starting');
        this.#stopping = false;
        this.log(`[Info] Starting ${this.command.command} ${this.command.args.join(' ')} in ${this.root}`);
        try {
            this.#connection = await Connection.start(
                { command: this.command.command, args: this.command.args, cwd: this.root },
                { onLog: (line) => this.log(line), onExit: (code) => this.#exited(code), onTrace: (direction, message) => this.#trace(direction, message) },
            );
            this.#installHandlers(this.#connection);
            await this.#initialize(this.#connection);
        } catch (err) {
            this.log(`[Error] ${this.name} failed to start: ${err instanceof Error ? err.message : String(err)}`);
            this.#setState('failed');
            this.#connection?.kill();
            this.onDidChangeCapabilities.fire();
            return;
        }
        this.#startedAt = Date.now();
        // Documents open before the providers register, so the first requests find them open.
        for (const doc of this.documents.values()) this.#sendOpen(doc);
        this.#setState('running');
        this.onDidChangeCapabilities.fire();
        for (const doc of this.documents.values()) this.onDidOpen.fire(doc.model);
    }

    async #initialize(connection: Connection) {
        const initializationOptions = this.spec.initializationOptions ? await this.spec.initializationOptions(this.root) : undefined;
        const result = await connection.request<{ capabilities: lsp.ServerCapabilities; serverInfo?: { name: string; version?: string } }>('initialize', {
            processId: null,
            clientInfo: { name: 'Tiny VSC', version: '0.1.0' },
            locale: navigator.language,
            rootPath: this.root,
            rootUri: fileUri(this.root),
            workspaceFolders: [{ uri: fileUri(this.root), name: basename(this.root) }],
            capabilities: CLIENT_CAPABILITIES,
            initializationOptions,
            trace: 'off',
        });
        this.capabilities = result.capabilities ?? {};
        const info = result.serverInfo;
        this.log(`[Info] Initialized ${info ? `${info.name} ${info.version ?? ''}`.trim() : this.name}`);
        connection.notify('initialized', {});
        const settings = pushedSettings(this.spec);
        if (Object.keys(settings).length > 0) connection.notify('workspace/didChangeConfiguration', { settings });
    }

    #installHandlers(connection: Connection) {
        connection.onRequest<{ items: { section?: string; scopeUri?: string }[] }>('workspace/configuration', (params) => this.#configuration(params.items));
        connection.onRequest('workspace/workspaceFolders', () => [{ uri: fileUri(this.root), name: basename(this.root) }]);
        connection.onRequest<{ registrations: lsp.Registration[] }>('client/registerCapability', (params) => this.#register(params.registrations));
        connection.onRequest<{ unregisterations: { id: string }[] }>('client/unregisterCapability', (params) => this.#unregister(params.unregisterations));
        connection.onRequest('window/workDoneProgress/create', () => null);
        connection.onRequest<{ edit: lsp.WorkspaceEdit }>('workspace/applyEdit', async (params) => ({ applied: await applyWorkspaceEdit(params.edit) }));
        connection.onRequest<{ type: number; message: string; actions?: lsp.MessageActionItem[] }>('window/showMessageRequest', (params) => this.#showMessageRequest(params));
        connection.onRequest<{ uri: string; external?: boolean; selection?: lsp.Range }>('window/showDocument', (params) => this.#showDocument(params));
        for (const feature of ['semanticTokens', 'codeLens', 'inlayHint', 'diagnostic', 'foldingRange']) {
            connection.onRequest(`workspace/${feature}/refresh`, () => {
                this.onRefresh.fire(feature);
                return null;
            });
        }
        connection.onNotification<{ type: number; message: string }>('window/logMessage', (params) => this.#logMessage(params));
        connection.onNotification<{ type: number; message: string }>('window/showMessage', (params) => this.#showMessage(params));
        connection.onNotification<{ token: string | number; value: lsp.ProgressValue }>('$/progress', ({ token, value }) => {
            if (value && typeof value === 'object' && 'kind' in value) reportProgress(this.key, this.name, token, value);
        });
        connection.onNotification<{ message: string }>('$/logTrace', (params) => this.log(params.message));
        connection.onNotification<{ uri: string; diagnostics: lsp.Diagnostic[] }>('textDocument/publishDiagnostics', ({ uri, diagnostics }) => this.publishDiagnostics(this.owner, uri, diagnostics));
        connection.onNotification('telemetry/event', () => undefined);
    }

    publishDiagnostics(owner: string, uri: string, diagnostics: lsp.Diagnostic[]): void {
        if (this.interceptDiagnostics?.(uri, diagnostics)) return;
        setDiagnostics(owner, uri, diagnostics);
        if (diagnostics.length > 0) this.#published.add(`${owner} ${uri}`);
        else this.#published.delete(`${owner} ${uri}`);
        this.onDidPublishDiagnostics.fire({ uri, diagnostics });
    }

    #configuration(items: { section?: string; scopeUri?: string }[]) {
        return items.map((item) => {
            const doc = item.scopeUri ? this.documents.get(item.scopeUri) : undefined;
            const languageId = doc?.model.getLanguageId();
            if (!item.section) return pushedSettings(this.spec);
            return configurationSection(item.section, this.spec, languageId);
        });
    }

    #register(registrations: lsp.Registration[]) {
        for (const registration of registrations) {
            if (registration.method === 'workspace/didChangeWatchedFiles') {
                const watchers = (registration.registerOptions?.watchers ?? []) as FileWatcher[];
                this.watchers = [...this.watchers, ...watchers];
            }
            this.#dynamic.set(registration.id, registration);
        }
        this.onDidChangeCapabilities.fire();
        return null;
    }

    #unregister(unregistrations: { id: string }[]) {
        for (const { id } of unregistrations ?? []) {
            const registration = this.#dynamic.get(id);
            if (registration?.method === 'workspace/didChangeWatchedFiles') this.watchers = [];
            this.#dynamic.delete(id);
        }
        this.onDidChangeCapabilities.fire();
        return null;
    }

    #logMessage({ type, message }: { type: number; message: string }) {
        const level = ['', 'Error', 'Warn', 'Info', 'Log', 'Debug'][type] ?? 'Log';
        this.log(`[${level} - ${new Date().toLocaleTimeString()}] ${message}`);
    }

    #showMessage({ type, message }: { type: number; message: string }) {
        const show = type === 1 ? notify.error : type === 2 ? notify.warn : notify.info;
        show(message, { source: this.name });
    }

    #showMessageRequest({ type, message, actions }: { type: number; message: string; actions?: lsp.MessageActionItem[] }) {
        const { promise, resolve } = Promise.withResolvers<lsp.MessageActionItem | null>();
        const show = type === 1 ? notify.error : type === 2 ? notify.warn : notify.info;
        show(message, { source: this.name, sticky: true, actions: (actions ?? []).map((action) => ({ label: action.title, run: () => resolve(action) })) });
        if (!actions?.length) resolve(null);
        return promise;
    }

    async #showDocument({ uri, external, selection }: { uri: string; external?: boolean; selection?: lsp.Range }) {
        if (external || !uri.startsWith('file:')) {
            await call('fs.openExternal', { target: uri });
            return { success: true };
        }
        const range = selection ? toRange(selection) : undefined;
        await openFile(pathFromUri(uri), { selection: range ? { line: range.startLineNumber, column: range.startColumn, endLine: range.endLineNumber, endColumn: range.endColumn } : undefined });
        return { success: true };
    }

    #trace(direction: 'send' | 'receive', message: lsp.Message) {
        const level = setting<string>('lsp.trace.server');
        if (level === 'off') return;
        const what = message.method ?? `response ${String(message.id)}`;
        const detail = level === 'verbose' ? `\n${JSON.stringify(message.params ?? message.result ?? message.error ?? null, null, 2)}` : '';
        appendOutput(`${this.name} (trace)`, `[${new Date().toLocaleTimeString()}] ${direction === 'send' ? 'Sending' : 'Received'} ${what}${detail}`);
    }

    /** Starts syncing a model with the server. */
    attach(model: monaco.editor.ITextModel): void {
        const uri = fromUri(model.uri);
        if (this.documents.has(uri)) return;
        const doc: OpenDocument = { model, uri, opened: false, listener: model.onDidChangeContent((e) => this.#sendChange(doc, e)) };
        this.documents.set(uri, doc);
        this.#documentsVersion[1]((v) => v + 1);
        if (this.state() === 'running') {
            this.#sendOpen(doc);
            this.onDidOpen.fire(model);
        }
    }

    detach(model: monaco.editor.ITextModel): void {
        const uri = fromUri(model.uri);
        const doc = this.documents.get(uri);
        if (!doc) return;
        doc.listener.dispose();
        this.documents.delete(uri);
        this.#documentsVersion[1]((v) => v + 1);
        if (doc.opened && this.#syncOpenClose()) this.notify('textDocument/didClose', { textDocument: { uri } });
    }

    /** Whether the model is synced with this server. Reactive. */
    owns(model: monaco.editor.ITextModel): boolean {
        this.#documentsVersion[0]();
        return this.documents.has(fromUri(model.uri));
    }

    #syncKind(): number {
        const sync = this.capabilities.textDocumentSync;
        if (typeof sync === 'number') return sync;
        return sync?.change ?? 0;
    }

    #syncOpenClose(): boolean {
        const sync = this.capabilities.textDocumentSync;
        return typeof sync === 'number' ? sync > 0 : (sync?.openClose ?? false);
    }

    #sendOpen(doc: OpenDocument) {
        if (doc.opened) return;
        doc.opened = true;
        if (!this.#syncOpenClose()) return;
        const languageId = lspLanguageId(doc.model.getLanguageId(), doc.model.uri.path);
        this.#connection?.notify('textDocument/didOpen', { textDocument: { uri: doc.uri, languageId, version: doc.model.getVersionId(), text: doc.model.getValue() } });
    }

    #sendChange(doc: OpenDocument, event: monaco.editor.IModelContentChangedEvent) {
        if (!doc.opened || this.state() !== 'running') return;
        const kind = this.#syncKind();
        if (kind === 0) return;
        const contentChanges =
            kind === 1
                ? [{ text: doc.model.getValue() }]
                : event.changes.map((c) => ({ range: { start: { line: c.range.startLineNumber - 1, character: c.range.startColumn - 1 }, end: { line: c.range.endLineNumber - 1, character: c.range.endColumn - 1 } }, rangeLength: c.rangeLength, text: c.text }));
        this.notify('textDocument/didChange', { textDocument: { uri: doc.uri, version: doc.model.getVersionId() }, contentChanges });
        this.onDidChange.fire(doc.model);
    }

    didSave(model: monaco.editor.ITextModel, text: string): void {
        const doc = this.documents.get(fromUri(model.uri));
        const sync = this.capabilities.textDocumentSync;
        if (!doc?.opened || typeof sync !== 'object' || !sync.save) return;
        const includeText = typeof sync.save === 'object' && sync.save.includeText;
        this.notify('textDocument/didSave', { textDocument: { uri: doc.uri }, ...(includeText ? { text } : {}) });
    }

    /** Opens a file no editor has to the server, for the workspace scan. False when the server does not sync documents. */
    openUnmanaged(uri: string, languageId: string, text: string): boolean {
        if (this.state() !== 'running' || !this.#syncOpenClose() || this.documents.has(uri)) return false;
        this.notify('textDocument/didOpen', { textDocument: { uri, languageId, version: 1, text } });
        return true;
    }

    closeUnmanaged(uri: string): void {
        if (!this.documents.has(uri)) this.notify('textDocument/didClose', { textDocument: { uri } });
    }

    didChangeConfiguration(): void {
        this.notify('workspace/didChangeConfiguration', { settings: pushedSettings(this.spec) });
    }

    async stop(): Promise<void> {
        this.#stopping = true;
        const connection = this.#connection;
        if (!connection || connection.closed) {
            this.#cleanup('stopped');
            return;
        }
        if (this.state() === 'running') {
            await Promise.race([connection.request('shutdown', null).catch(() => null), delay(2000)]);
            connection.notify('exit');
            await delay(300);
        }
        connection.kill();
        this.#cleanup('stopped');
    }

    #cleanup(state: ClientState) {
        for (const doc of this.documents.values()) doc.opened = false;
        for (const entry of this.#published) {
            const [owner, uri] = entry.split(' ');
            clearFiles(owner, [uri]);
        }
        this.#published.clear();
        this.#dynamic.clear();
        this.watchers = [];
        this.capabilities = {};
        clearProgress(this.key);
        this.#setState(state);
        this.onDidChangeCapabilities.fire();
    }

    #exited(code: number | null) {
        if (this.#stopping) return;
        this.log(`[Error] ${this.name} exited with code ${code ?? 'unknown'}`);
        if (Date.now() - this.#startedAt > STABLE_MS) this.#restarts = 0;
        this.#cleanup('failed');
        if (this.#restarts >= MAX_RESTARTS) {
            this.#onFatal(this);
            return;
        }
        const delay = 1000 * 2 ** this.#restarts;
        this.#restarts += 1;
        this.log(`[Info] Restarting ${this.name} in ${delay / 1000}s (attempt ${this.#restarts} of ${MAX_RESTARTS})`);
        setTimeout(() => {
            if (!this.#stopping) void this.start();
        }, delay);
    }

    /** Kills the process right away, for a closing window that cannot wait for the shutdown handshake. */
    kill(): void {
        this.#stopping = true;
        this.#connection?.kill();
    }

    /** Restart requested by the user. Resets the crash counter. */
    async restart(): Promise<void> {
        await this.stop();
        this.#restarts = 0;
        await this.start();
    }
}

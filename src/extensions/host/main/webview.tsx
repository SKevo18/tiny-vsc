import { createEffect, createRoot, onCleanup, onMount } from 'solid-js';
import { executeCommand } from '../../../lib/commands';
import { bridgeAddress, call, launch } from '../../../lib/rpc';
import { notify } from '../../../workbench/notifications';
import { decodeWebviewMessage, encodeWebviewMessage } from '../runtime/webview-binary';
import type { WebviewOptionsDto } from '../runtime/webview-dto';
import type { HostConnection } from './connection';
import { webviewDocument, webviewTheme } from './webview-content';
import './webview.css';

/** Desktop webviews use an isolated loopback server, never the Wails origin. */
export function webviewRoot(): string {
    if (launch) return launch.webviewBase.replace(/\/$/, '');
    const bridge = bridgeAddress();
    return `${bridge.url}/webview/${encodeURIComponent(bridge.views)}`;
}

/** What the owner of a webview, a view or a panel, hears from it. */
export interface WebviewOwner {
    onVisible?(visible: boolean): void;
    onFocus?(): void;
    onState?(state: unknown): void;
}

interface WebviewRecord {
    readonly id: string;
    readonly connection: HostConnection;
    readonly retain: boolean;
    readonly owner: WebviewOwner;
    html: string;
    options: WebviewOptionsDto;
    state: unknown;
    frame: HTMLIFrameElement | undefined;
    port: MessagePort | undefined;
    handshake?: string;
    /** Messages for the page while its frame loads. */
    queue: unknown[];
    /** Set once a hidden webview without `retainContextWhenHidden` dropped its frame. Messages are dropped until it shows again. */
    released: boolean;
    anchor: HTMLElement | undefined;
    visible: boolean;
    geometry: string;
    version: number;
    loadQueued: boolean;
}

const records = new Map<string, WebviewRecord>();
let layer: HTMLDivElement | undefined;
let tickRequest = 0;
let started = false;

/** Creates the window side of a webview. It gets a frame once a {@link WebviewSurface} shows it. */
export function createWebview(id: string, connection: HostConnection, options: WebviewOptionsDto, retain: boolean, owner: WebviewOwner, state?: unknown): void {
    start();
    records.set(id, { id, connection, retain, owner, html: '', options, state, frame: undefined, port: undefined, queue: [], released: false, anchor: undefined, visible: false, geometry: '', version: 0, loadQueued: false });
}

export function disposeWebview(id: string): void {
    const record = records.get(id);
    if (!record) return;
    records.delete(id);
    dropFrame(record);
    void call('webview.forget', { id }).catch((err: unknown) => console.debug(`cannot forget webview ${id}`, err));
}

export function webviewState(id: string): unknown {
    return records.get(id)?.state;
}

export function webviewOptions(id: string): WebviewOptionsDto | undefined {
    return records.get(id)?.options;
}

/** Moves focus into a webview, as `reveal` and `show` do without `preserveFocus`. */
export function focusWebview(id: string): void {
    const record = records.get(id);
    record?.frame?.focus();
    record?.port?.postMessage({ type: 'focus' });
}

function sandbox(options: WebviewOptionsDto): string {
    // Keep an opaque origin even after navigation, so scripts cannot reach the editor or another webview.
    const flags = ['allow-downloads', 'allow-pointer-lock'];
    if (options.enableScripts) flags.push('allow-scripts');
    if (options.enableForms) flags.push('allow-forms');
    return flags.join(' ');
}

/** Registers the HTML with the shell and points the frame at it. The document carries the current state, so every load sends it again. */
async function load(record: WebviewRecord) {
    const version = ++record.version;
    record.port?.close();
    record.port = undefined;
    record.handshake = undefined;
    const handshake = record.options.enableScripts ? crypto.getRandomValues(new Uint32Array(4)).join('-') : undefined;
    const html = webviewDocument(record.html, handshake, record.state);
    try {
        await call('webview.update', { id: record.id, html, roots: record.options.roots });
    } catch (err) {
        notify.error(err);
        return;
    }
    if (version !== record.version || !record.frame) return;
    record.handshake = handshake;
    record.frame.sandbox.value = sandbox(record.options);
    record.frame.src = `${webviewRoot()}/${record.id}/?v=${version}`;
}

/** Loads the frame again after the messages that arrived with this one, so HTML and options set together load it once. */
function reload(record: WebviewRecord) {
    if (record.loadQueued) return;
    record.loadQueued = true;
    setTimeout(() => {
        record.loadQueued = false;
        if (record.frame) void load(record);
    });
}

export function setWebviewHtml(id: string, html: string): void {
    const record = records.get(id);
    if (!record) return;
    record.html = html;
    reload(record);
}

export function setWebviewOptions(id: string, options: WebviewOptionsDto): void {
    const record = records.get(id);
    if (!record) return;
    record.options = options;
    reload(record);
}

function postToWebview(id: string, message: unknown): boolean {
    const record = records.get(id);
    if (!record || record.released) return false;
    const data = decodeWebviewMessage(message);
    if (record.port) record.port.postMessage({ type: 'message', data });
    else record.queue.push(data);
    return true;
}

function createFrame(record: WebviewRecord) {
    if (!layer) {
        layer = document.createElement('div');
        layer.className = 'webview-layer';
        document.body.append(layer);
    }
    const frame = document.createElement('iframe');
    frame.className = 'webview-frame';
    frame.referrerPolicy = 'no-referrer';
    frame.setAttribute('allow', 'autoplay');
    frame.title = 'Webview';
    layer.append(frame);
    record.frame = frame;
    record.released = false;
    record.geometry = '';
    reload(record);
}

function dropFrame(record: WebviewRecord) {
    record.version++;
    record.port?.close();
    record.port = undefined;
    record.frame?.remove();
    record.frame = undefined;
    record.handshake = undefined;
    record.queue = [];
}

function setVisible(record: WebviewRecord, visible: boolean) {
    if (record.visible === visible) return;
    record.visible = visible;
    if (visible && !record.frame) createFrame(record);
    else if (!visible && record.frame) {
        if (record.retain) {
            record.frame.style.display = 'none';
            record.geometry = '';
        } else {
            dropFrame(record);
            record.released = true;
        }
    }
    record.owner.onVisible?.(visible);
}

/** The part of `rect` its scrolling ancestors leave visible, as a `clip-path`, so a scrolled view does not cover its neighbors. */
function clipPath(anchor: HTMLElement, rect: DOMRect): string {
    let top = rect.top;
    let left = rect.left;
    let bottom = rect.bottom;
    let right = rect.right;
    for (let parent = anchor.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        if (getComputedStyle(parent).overflow === 'visible') continue;
        const box = parent.getBoundingClientRect();
        top = Math.max(top, box.top);
        left = Math.max(left, box.left);
        bottom = Math.min(bottom, box.bottom);
        right = Math.min(right, box.right);
    }
    if (top === rect.top && left === rect.left && bottom === rect.bottom && right === rect.right) return '';
    return `inset(${top - rect.top}px ${rect.right - right}px ${rect.bottom - bottom}px ${left - rect.left}px)`;
}

function position(record: WebviewRecord, anchor: HTMLElement) {
    const rect = anchor.getBoundingClientRect();
    setVisible(record, anchor.isConnected && rect.width > 0 && rect.height > 0);
    if (!record.visible || !record.frame) return;
    const geometry = `${rect.left},${rect.top},${rect.width},${rect.height}`;
    if (geometry === record.geometry) return;
    record.geometry = geometry;
    Object.assign(record.frame.style, { display: 'block', left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`, clipPath: clipPath(anchor, rect) });
}

/** Keeps every frame over its surface. Frames live in one layer, because moving an iframe in the DOM reloads it. */
function tick() {
    tickRequest = 0;
    let anchored = false;
    for (const record of records.values()) {
        if (!record.anchor) continue;
        anchored = true;
        position(record, record.anchor);
    }
    if (anchored) tickRequest = requestAnimationFrame(tick);
}

/** The place a webview shows. Its frame covers the element while the element is visible. */
export function WebviewSurface(props: { id: string }) {
    let anchor!: HTMLDivElement;
    onMount(() => {
        const record = records.get(props.id);
        if (!record) return;
        record.anchor = anchor;
        if (!tickRequest) tickRequest = requestAnimationFrame(tick);
    });
    onCleanup(() => {
        const record = records.get(props.id);
        if (record?.anchor !== anchor) return;
        record.anchor = undefined;
        setVisible(record, false);
    });
    return <div class="webview-surface" ref={anchor} />;
}

/** Opens a link the page followed. Web links open in the browser and `command:` links run when the webview allows them. */
function openLink(record: WebviewRecord, href: string) {
    if (/^(https?|mailto):/i.test(href)) {
        void call('fs.openExternal', { target: href }).catch((err: unknown) => notify.error(err));
        return;
    }
    if (!href.startsWith('command:')) return;
    const [command, query] = href.slice('command:'.length).split('?', 2) as [string, string | undefined];
    const allowed = record.options.enableCommandUris === true || (Array.isArray(record.options.enableCommandUris) && record.options.enableCommandUris.includes(command));
    if (!allowed) return;
    let args: unknown[] = [];
    try {
        const parsed: unknown = query ? JSON.parse(decodeURIComponent(query)) : [];
        args = Array.isArray(parsed) ? parsed : [parsed];
    } catch (err) {
        // VS Code also runs a command link whose arguments are not JSON, without arguments.
        console.debug(`ignoring malformed arguments of ${href}`, err);
    }
    void executeCommand(command, ...args).catch((err: unknown) => notify.error(err));
}

type FrameMessage = { type: 'message' | 'state'; data: unknown } | { type: 'keydown'; init: KeyboardEventInit } | { type: 'link'; href: string } | { type: 'focus' };

function onFrameMessage(record: WebviewRecord, message: FrameMessage) {
    switch (message.type) {
        case 'message':
            record.connection.rpc.notify('$webviewMessage', record.id, encodeWebviewMessage(message.data));
            break;
        case 'state':
            record.state = message.data;
            record.owner.onState?.(message.data);
            break;
        case 'keydown':
            record.frame?.dispatchEvent(new KeyboardEvent('keydown', { ...message.init, bubbles: true, cancelable: true }));
            break;
        case 'link':
            openLink(record, message.href);
            break;
        case 'focus':
            record.owner.onFocus?.();
            break;
    }
}

/** Answers a frame's `ready` with the port the page and the window talk over, then sends what queued up. */
function onWindowMessage(event: MessageEvent) {
    const data = event.data as { __tinyVscWebview?: string; id?: string } | null;
    if (event.origin !== 'null' || data?.__tinyVscWebview !== 'ready' || !data.id || !event.source) return;
    // An opaque origin requires '*'. Authenticate the frame and the current document before transferring the port.
    for (const record of records.values()) {
        if (record.handshake !== data.id || record.frame?.contentWindow !== event.source) continue;
        record.handshake = undefined;
        const channel = new MessageChannel();
        record.port = channel.port1;
        channel.port1.onmessage = (e: MessageEvent<FrameMessage>) => onFrameMessage(record, e.data);
        record.frame.contentWindow.postMessage({ __tinyVscWebview: 'port' }, '*', [channel.port2]);
        for (const message of record.queue.splice(0)) channel.port1.postMessage({ type: 'message', data: message });
        return;
    }
}

function start() {
    if (started) return;
    started = true;
    window.addEventListener('message', onWindowMessage);
    createRoot(() =>
        createEffect(() => {
            const theme = webviewTheme();
            for (const record of records.values()) {
                if (record.port) record.port.postMessage({ type: 'theme', theme });
                else if (record.frame && !record.options.enableScripts) reload(record);
            }
        }),
    );
}

export function installWebviews(connection: HostConnection): void {
    connection.rpc.handle('$webviewSetHtml', (id: string, html: string) => setWebviewHtml(id, html));
    connection.rpc.handle('$webviewSetOptions', (id: string, options: WebviewOptionsDto) => setWebviewOptions(id, options));
    connection.rpc.handle('$webviewPostMessage', (id: string, message: unknown) => postToWebview(id, message));
    connection.onDispose(() => {
        for (const record of [...records.values()]) if (record.connection === connection) disposeWebview(record.id);
    });
}

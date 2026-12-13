import type * as Wails from '@wailsio/runtime';
import { recordCall } from './perf';

export class RpcError extends Error {
    readonly code: string;

    constructor(code: string, message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = 'RpcError';
        this.code = code;
    }
}

declare global {
    interface Window {
        __TINY_VSC_INIT__?: { label: string; folder?: string | null; openFiles?: boolean; webviewBase: string };
    }
}

export const launch = typeof window === 'undefined' || window.top !== window ? undefined : window.__TINY_VSC_INIT__;
export const isDesktop = launch !== undefined;

type Listener = (payload: unknown) => void;
const listeners = new Map<string, Set<Listener>>();
let runtime: typeof Wails | undefined;

// Modules may subscribe or issue RPCs during evaluation. Bind those topics before letting any call through.
export const desktopReady = isDesktop
    ? import('@wailsio/runtime').then((wails) => {
          runtime = wails;
          for (const topic of listeners.keys()) subscribe(topic);
      })
    : undefined;

export function desktop() {
    if (!runtime) throw new Error('Desktop runtime is not ready');
    return runtime;
}

function subscribe(topic: string) {
    desktop().Events.On(topic, (event) => dispatch(topic, event.data));
}

function dispatch(topic: string, payload: unknown) {
    const set = listeners.get(topic);
    if (!set) return;
    for (const listener of set) {
        try {
            listener(payload);
        } catch (err) {
            // One broken listener must not starve the others, so report it and continue.
            console.error(`listener for ${topic} failed`, err);
        }
    }
}

function toRpcError(err: unknown): RpcError {
    if (err instanceof RpcError) return err;
    if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        return new RpcError(String(err.code), String(err.message));
    }
    return new RpcError('failed', String(err), { cause: err });
}

/** The browser bridge and its separate socket and webview credentials persist across workspace reloads. */
function bridgeConfig() {
    if (isDesktop || typeof location === 'undefined' || typeof sessionStorage === 'undefined') return { url: '', token: '', views: '' };
    const query = new URLSearchParams(location.search);
    for (const key of ['bridge', 'token', 'views']) {
        const value = query.get(key);
        if (value) sessionStorage.setItem(`tiny-vsc.${key}`, value);
    }
    return {
        url: sessionStorage.getItem('tiny-vsc.bridge') ?? 'http://127.0.0.1:7071',
        token: sessionStorage.getItem('tiny-vsc.token') ?? '',
        views: sessionStorage.getItem('tiny-vsc.views') ?? '',
    };
}

const { url: bridgeUrl, token: bridgeToken, views } = bridgeConfig();

/** Never give a webview the socket credential that grants access to the editor. */
export function bridgeAddress(): { url: string; views: string } {
    return { url: bridgeUrl, views };
}

interface Reply<T> {
    ok?: T;
    err?: { code: string; message: string };
}

type SocketMessage = ({ id: number } & Reply<unknown>) | { topic: string; payload: unknown };

interface PendingCall {
    resolve: (value: unknown) => void;
    reject: (err: RpcError) => void;
}

const pendingCalls = new Map<number, PendingCall>();
let nextCallId = 1;
let socket: Promise<WebSocket> | undefined;

function receive(message: SocketMessage) {
    if (!('id' in message)) return dispatch(message.topic, message.payload);
    const pending = pendingCalls.get(message.id);
    pendingCalls.delete(message.id);
    if (message.err) pending?.reject(new RpcError(message.err.code, message.err.message));
    else pending?.resolve(message.ok);
}

/**
 * The bridge's single WebSocket, which carries calls and events. Calls share it, so slow ones never
 * queue the rest behind the browser's limit of six connections per host.
 */
function bridgeSocket(): Promise<WebSocket> {
    socket ??= new Promise((resolve, reject) => {
        const ws = new WebSocket(`${bridgeUrl.replace(/^http/, 'ws')}/socket?token=${encodeURIComponent(bridgeToken)}`);
        ws.onopen = () => resolve(ws);
        ws.onmessage = (event) => receive(JSON.parse(String(event.data)) as SocketMessage);
        ws.onclose = () => {
            socket = undefined;
            reject(new RpcError('bridge', 'cannot connect to the tiny-vsc-web bridge'));
            for (const pending of pendingCalls.values()) pending.reject(new RpcError('bridge', 'the connection to the tiny-vsc-web bridge closed'));
            pendingCalls.clear();
            if (listeners.size > 0) setTimeout(reconnect, 1000);
        };
    });
    return socket;
}

/** Brings the event stream back after the bridge restarts. */
function reconnect() {
    bridgeSocket().catch(() => {
        // A failed attempt closes the socket, and closing schedules the next attempt.
    });
}

async function webCall<T>(method: string, params: unknown): Promise<T> {
    const ws = await bridgeSocket();
    if (ws.readyState !== WebSocket.OPEN) throw new RpcError('bridge', 'the connection to the tiny-vsc-web bridge closed');
    const id = nextCallId++;
    const reply = new Promise<unknown>((resolve, reject) => pendingCalls.set(id, { resolve, reject }));
    ws.send(JSON.stringify({ id, method, params }));
    // The core is the only producer of each method's result, so its type is part of the method contract.
    return (await reply) as T;
}

async function desktopCall<T>(binding: 'main.Editor.Call' | 'main.Editor.Window', method: string, params: object): Promise<T> {
    if (!runtime) await desktopReady;
    const reply: Reply<T> = await desktop().Call.ByName(binding, method, params);
    if (reply.err) throw new RpcError(reply.err.code, reply.err.message);
    return reply.ok as T;
}

/** Calls the desktop shell in the context of the calling window. */
export function windowCommand<T = void>(command: string, params: object = {}): Promise<T> {
    return desktopCall<T>('main.Editor.Window', command, params);
}

/** Calls a core method such as `fs.readDir`. Rejects with an {@link RpcError}. */
export async function call<T = unknown>(method: string, params: object = {}): Promise<T> {
    const started = performance.now();
    try {
        return isDesktop ? await desktopCall<T>('main.Editor.Call', method, params) : await webCall<T>(method, params);
    } catch (err) {
        throw toRpcError(err);
    } finally {
        recordCall(method, started);
    }
}

/** Subscribes to a core event topic. Returns an unsubscribe function. */
export function on<T>(topic: string, listener: (payload: T) => void): () => void {
    let set = listeners.get(topic);
    if (!set) {
        set = new Set();
        listeners.set(topic, set);
        if (runtime) subscribe(topic);
        else if (!isDesktop) reconnect();
    }
    // The core is the only producer of each topic, so the payload type is part of the topic contract.
    const untyped = listener as Listener;
    set.add(untyped);
    return () => set.delete(untyped);
}

/** Only the desktop shell targets events, such as native menu commands, at a particular window. */
export function onWindowEvent<T>(name: string, listener: (payload: T) => void): void {
    if (isDesktop) on(name, listener);
}

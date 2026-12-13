import type { ExtensionInfo } from '../dto';
import { EventEmitter } from './events';
import { initData, reportIgnored, rpc } from './host';
import { Uri } from './uri';
import { decodeWebviewMessage, encodeWebviewMessage } from './webview-binary';
import type { WebviewOptionsDto } from './webview-dto';
import { workspaceFolders } from './workspace';

/** VS Code's `WebviewOptions`. */
export interface WebviewOptions {
    readonly enableScripts?: boolean;
    readonly enableForms?: boolean;
    readonly enableCommandUris?: boolean | readonly string[];
    readonly localResourceRoots?: readonly Uri[];
    readonly portMapping?: readonly { readonly webviewPort: number; readonly extensionHostPort: number }[];
}

const webviews = new Map<string, Webview>();
let handlersInstalled = false;

/** Installs the handlers webviews share the first time an extension makes one, so hosts without webviews skip them. */
export function ensureWebviewHandlers(): void {
    if (handlersInstalled) return;
    handlersInstalled = true;
    rpc().handle('$webviewMessage', (id: string, message: unknown) => webviews.get(id)?.receive(decodeWebviewMessage(message)));
}

/** The options as the window applies them. Without `localResourceRoots` a webview loads from its extension's folder and the workspace folders. */
export function optionsDto(extension: ExtensionInfo, options: WebviewOptions): WebviewOptionsDto {
    if (options.portMapping?.some((m) => m.webviewPort !== m.extensionHostPort)) reportIgnored(extension.id, 'WebviewOptions.portMapping');
    const enableScripts = options.enableScripts === true;
    const roots = options.localResourceRoots ? options.localResourceRoots.filter((root) => Uri.revive(root).scheme === 'file').map((root) => Uri.revive(root).fsPath) : [extension.path, ...(workspaceFolders() ?? []).map((folder) => folder.uri.fsPath)];
    const commands = options.enableCommandUris;
    return { enableScripts, enableForms: options.enableForms ?? enableScripts, enableCommandUris: Array.isArray(commands) ? [...commands] : commands === true, roots };
}

/** The URI the shell or browser bridge serves webview HTML and files under. */
function resourceRoot(): Uri {
    return Uri.parse(initData().webviewRoot);
}

/**
 * VS Code's `Webview`. The window shows it in an iframe and serves files from `localResourceRoots` under
 * the webview's id, so `asWebviewUri` only rewrites the URI.
 */
export class Webview {
    readonly #id: string;
    readonly #extension: ExtensionInfo;
    readonly #received = new EventEmitter<unknown>();
    #html = '';
    #options: WebviewOptions;
    #disposed = false;
    readonly onDidReceiveMessage = this.#received.event;

    constructor(id: string, extension: ExtensionInfo, options: WebviewOptions) {
        this.#id = id;
        this.#extension = extension;
        this.#options = options;
        webviews.set(id, this);
        ensureWebviewHandlers();
    }

    get id(): string {
        return this.#id;
    }

    get html(): string {
        return this.#html;
    }

    set html(value: string) {
        if (this.#disposed) throw new Error('Webview is disposed');
        this.#html = value;
        rpc().notify('$webviewSetHtml', this.#id, value);
    }

    get options(): WebviewOptions {
        return this.#options;
    }

    set options(value: WebviewOptions) {
        if (this.#disposed) throw new Error('Webview is disposed');
        this.#options = value;
        rpc().notify('$webviewSetOptions', this.#id, optionsDto(this.#extension, value));
    }

    get cspSource(): string {
        const root = resourceRoot();
        return `${root.scheme}://${root.authority}`;
    }

    asWebviewUri(resource: Uri): Uri {
        if (resource.scheme !== 'file') return resource;
        const root = resourceRoot();
        return Uri.from({ scheme: root.scheme, authority: root.authority, path: `${root.path.replace(/\/$/, '')}/${this.#id}${resource.path}`, query: resource.query, fragment: resource.fragment });
    }

    async postMessage(message: unknown): Promise<boolean> {
        if (this.#disposed) return false;
        return rpc().request<boolean>('$webviewPostMessage', this.#id, encodeWebviewMessage(message));
    }

    receive(message: unknown): void {
        this.#received.fire(message);
    }

    dispose(): void {
        if (this.#disposed) return;
        this.#disposed = true;
        webviews.delete(this.#id);
        this.#received.dispose();
    }
}

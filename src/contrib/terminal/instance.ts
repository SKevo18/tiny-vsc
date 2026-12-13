import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import { type ITerminalOptions, Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { type Accessor, createSignal } from 'solid-js';
import { copyToClipboard } from '../../lib/clipboard';
import { setContext } from '../../lib/context';
import { errorMessage } from '../../lib/format';
import { call, isDesktop, on, windowCommand } from '../../lib/rpc';
import { setting } from '../../lib/settings';
import { CommandMarks } from './commandMarks';
import { terminalOptions } from './config';
import { FileLinkProvider } from './links';

export interface TerminalLaunch {
    cwd: string;
    name: string;
    shell?: string;
    /** Arguments for `shell`. Without them the core starts a login shell. */
    args?: string[];
    env?: Record<string, string>;
    /** Typed into the shell once it printed its first output. */
    command?: string;
    /** Folders that relative file links resolve against, after `cwd`. */
    linkRoots: string[];
    /** Runs the terminal through an extension's Pseudoterminal instead of a process. */
    pseudo?: PseudoBackend;
}

/** The extension side of a Pseudoterminal. Its output reaches the terminal through `receive` and `processExited`. */
export interface PseudoBackend {
    open(cols: number, rows: number): void;
    input(data: string): void;
    resize(cols: number, rows: number): void;
    close(): void;
}

export interface TerminalHooks {
    onFocus: (instance: TerminalInstance) => void;
    /** The user pressed a key after the process exited. */
    onClose: (instance: TerminalInstance) => void;
}

const byPty = new Map<number, TerminalInstance>();
const early = new Map<number, { data: string; exit?: number | null }>();
let spawning = 0;

/** Routes `pty.*` events to their terminals. Events that arrive before `pty.spawn` returns wait in `early`. */
export function installPtyRouting(): void {
    on<{ id: number; data: string }>('pty.data', ({ id, data }) => {
        const instance = byPty.get(id);
        if (instance) instance.receive(data);
        else if (spawning > 0) early.set(id, { data: (early.get(id)?.data ?? '') + data });
    });
    on<{ id: number; code: number | null }>('pty.exit', ({ id, code }) => {
        const instance = byPty.get(id);
        if (instance) instance.processExited(code);
        else if (spawning > 0) early.set(id, { data: early.get(id)?.data ?? '', exit: code });
    });
}

let nextKey = 1;

export class TerminalInstance {
    readonly key = nextKey++;
    readonly host = document.createElement('div');
    readonly term: Terminal;
    readonly search = new SearchAddon({ highlightLimit: 1000 });
    launch: TerminalLaunch;
    readonly name: Accessor<string>;
    readonly setName: (name: string) => void;
    readonly exited: Accessor<boolean>;
    readonly findOpen: Accessor<boolean>;
    readonly setFindOpen: (open: boolean) => void;
    /** Relative width within a split group. */
    readonly weight: Accessor<number>;
    readonly setWeight: (weight: number) => void;
    #setExited: (exited: boolean) => void;
    #hooks: TerminalHooks;
    #fit = new FitAddon();
    readonly #marks: CommandMarks;
    #ptyId: number | undefined;
    #started = false;
    #disposed = false;
    #incoming = '';
    #frameQueued = false;
    #timerQueued = false;
    #rangAt = Number.NEGATIVE_INFINITY;
    #outgoing = '';
    #writing = false;
    #fitQueued = false;
    #focusOnAttach = false;
    #command: string | undefined;
    readonly #exitListeners = new Set<(code: number | null) => void>();
    readonly #outputListeners = new Set<(data: string) => void>();

    constructor(launch: TerminalLaunch, hooks: TerminalHooks) {
        this.launch = launch;
        this.#hooks = hooks;
        this.#command = launch.command;
        [this.name, this.setName] = createSignal(launch.name);
        [this.exited, this.#setExited] = createSignal(false);
        [this.findOpen, this.setFindOpen] = createSignal(false);
        [this.weight, this.setWeight] = createSignal(1);
        this.host.className = 'terminal-host';
        this.term = new Terminal({ ...terminalOptions(), allowProposedApi: true });
        this.#marks = new CommandMarks(this.term);
        this.#loadAddons();
        this.#listen();
    }

    get ptyId(): number | undefined {
        return this.#ptyId;
    }

    #loadAddons() {
        const term = this.term;
        term.loadAddon(this.#fit);
        term.loadAddon(this.search);
        term.loadAddon(new Unicode11Addon());
        term.unicode.activeVersion = '11';
        term.loadAddon(new WebLinksAddon((_event, uri) => void call('fs.openExternal', { target: uri })));
        term.registerLinkProvider(new FileLinkProvider(term, () => [this.launch.cwd, ...this.launch.linkRoots]));
    }

    #listen() {
        const term = this.term;
        term.onData((data) => {
            if (this.exited()) this.#hooks.onClose(this);
            else this.send(data);
        });
        term.onSelectionChange(() => {
            const selected = term.hasSelection();
            if (this.host.contains(document.activeElement)) setContext('terminalTextSelected', selected);
            if (selected && setting<boolean>('terminal.integrated.copyOnSelection')) void this.copySelection();
        });
        this.host.addEventListener('focusin', () => {
            setContext('terminalTextSelected', term.hasSelection());
            this.#hooks.onFocus(this);
        });
        term.onBell(() => this.#ring());
    }

    /**
     * Tells the shell the bell rang, which badges the Dock icon like Terminal while the window is in the background. The
     * shell knows whether it is. A terminal that keeps ringing tells it once a second at most.
     */
    #ring() {
        if (!isDesktop) return;
        const now = performance.now();
        if (now - this.#rangAt < 1000) return;
        this.#rangAt = now;
        windowCommand('ring_bell', { terminal: this.key }).catch((err: unknown) => console.debug('cannot badge the Dock icon', err));
    }

    #loadRenderer() {
        try {
            const webgl = new WebglAddon();
            webgl.onContextLoss(() => webgl.dispose());
            this.term.loadAddon(webgl);
        } catch {
            // WebGL is unavailable here, so xterm keeps rendering with its DOM renderer.
        }
    }

    /** Opens xterm into its host the first time the host is in the DOM, then starts the shell. */
    attach(): void {
        if (this.#disposed) return;
        if (!this.term.element) {
            this.term.open(this.host);
            this.#loadRenderer();
            void document.fonts.ready.then(() => !this.#disposed && this.term.clearTextureAtlas());
        }
        this.fitNow();
        if (!this.#started) void this.#spawn();
        if (this.#focusOnAttach) {
            this.#focusOnAttach = false;
            this.term.focus();
        }
    }

    async #spawn() {
        this.#started = true;
        if (this.launch.pseudo) {
            this.launch.pseudo.open(this.term.cols, this.term.rows);
            return;
        }
        spawning += 1;
        const { cols, rows } = this.term;
        try {
            const { shell, args, env, cwd } = this.launch;
            const shellIntegration = setting<boolean>('terminal.integrated.shellIntegration.enabled');
            const { id } = await call<{ id: number }>('pty.spawn', { cwd, cols, rows, shell, args, env, shellIntegration });
            this.#ptyId = id;
            if (this.#disposed) {
                void this.#kill();
                return;
            }
            byPty.set(id, this);
            this.#drainEarly(id);
            if (this.term.cols !== cols || this.term.rows !== rows) this.#resizePty();
            void this.#drain();
        } catch (err) {
            this.term.write(`\x1b[31m${errorMessage(err)}\x1b[0m\r\n`);
            this.processExited(null);
        } finally {
            spawning -= 1;
        }
    }

    #drainEarly(id: number) {
        const pending = early.get(id);
        if (!pending) return;
        early.delete(id);
        if (pending.data) this.receive(pending.data);
        if (pending.exit !== undefined) this.processExited(pending.exit);
    }

    /** Queues shell output. Writes reach xterm once per animation frame. */
    receive(data: string): void {
        this.#incoming += data;
        for (const listener of this.#outputListeners) listener(data);
        if (this.#command !== undefined) {
            const command = this.#command;
            this.#command = undefined;
            this.send(`${command}\r`);
        }
        this.#scheduleFlush();
    }

    /** A minimized or covered window gets no animation frames, and its output still has to reach xterm, which rings the bell. */
    #scheduleFlush() {
        if (document.hidden) {
            if (this.#timerQueued) return;
            this.#timerQueued = true;
            setTimeout(() => {
                this.#timerQueued = false;
                this.#flush();
            }, 100);
        } else if (!this.#frameQueued) {
            this.#frameQueued = true;
            requestAnimationFrame(() => {
                this.#frameQueued = false;
                this.#flush();
            });
        }
    }

    #flush() {
        if (this.#disposed || !this.#incoming) return;
        this.term.write(this.#incoming);
        this.#incoming = '';
    }

    processExited(code: number | null): void {
        if (this.exited()) return;
        this.#flush();
        this.#setExited(true);
        if (this.#ptyId !== undefined) byPty.delete(this.#ptyId);
        this.term.write(`\r\n\x1b[0m[Process completed with exit code ${code ?? 'unknown'}]\r\n`);
        this.term.options.cursorBlink = false;
        for (const listener of this.#exitListeners) listener(code);
        this.#exitListeners.clear();
    }

    /** Calls `listener` once when the process exits or the terminal is disposed while it runs. */
    onExit(listener: (code: number | null) => void): () => void {
        this.#exitListeners.add(listener);
        return () => this.#exitListeners.delete(listener);
    }

    /** Calls `listener` with every chunk of output, for tasks that scan it for problems. */
    onOutput(listener: (data: string) => void): () => void {
        this.#outputListeners.add(listener);
        return () => this.#outputListeners.delete(listener);
    }

    /** Starts a new process in a terminal whose process exited, the way tasks reuse their terminal. */
    relaunch(launch: Partial<TerminalLaunch>, clear: boolean): void {
        if (!this.exited() || this.#disposed) return;
        this.launch = { ...this.launch, ...launch };
        this.#command = this.launch.command;
        this.#ptyId = undefined;
        this.#started = false;
        this.#outgoing = '';
        if (clear) this.term.reset();
        this.setName(this.launch.name);
        this.#setExited(false);
        this.applyOptions(terminalOptions());
        if (this.term.element && this.host.isConnected) void this.#spawn();
    }

    /** Starts the process before the terminal is shown, at the default size until it is attached and fitted. */
    start(): void {
        if (!this.#started && !this.#disposed) void this.#spawn();
    }

    /** Ends the process and keeps the terminal with its output. */
    kill(): void {
        void this.#kill();
    }

    /** Sends input to the shell. Writes go out one at a time so keystrokes keep their order. */
    send(data: string): void {
        if (this.exited()) return;
        if (this.launch.pseudo) {
            this.launch.pseudo.input(data);
            return;
        }
        this.#outgoing += data;
        void this.#drain();
    }

    async #drain() {
        if (this.#writing || this.#ptyId === undefined) return;
        this.#writing = true;
        while (this.#outgoing && !this.exited()) {
            const data = this.#outgoing;
            this.#outgoing = '';
            try {
                await call('pty.write', { id: this.#ptyId, data });
            } catch {
                // The shell exited between the keystroke and the write, and pty.exit reports that.
                break;
            }
        }
        this.#writing = false;
    }

    /** Fits on the next frame. Several resize observations collapse into one fit. */
    scheduleFit(): void {
        if (this.#fitQueued) return;
        this.#fitQueued = true;
        requestAnimationFrame(() => {
            this.#fitQueued = false;
            this.fitNow();
        });
    }

    fitNow(): void {
        if (this.#disposed || !this.term.element || !this.host.isConnected) return;
        const dims = this.#fit.proposeDimensions();
        if (!dims || !Number.isFinite(dims.cols) || !Number.isFinite(dims.rows) || dims.cols < 2 || dims.rows < 1) return;
        if (dims.cols === this.term.cols && dims.rows === this.term.rows) return;
        this.term.resize(dims.cols, dims.rows);
        this.#resizePty();
    }

    #resizePty() {
        if (this.exited()) return;
        if (this.launch.pseudo) {
            if (this.#started) this.launch.pseudo.resize(this.term.cols, this.term.rows);
            return;
        }
        if (this.#ptyId === undefined) return;
        call('pty.resize', { id: this.#ptyId, cols: this.term.cols, rows: this.term.rows }).catch((err: unknown) => {
            // A resize racing with the exit of the shell fails harmlessly, so it is only logged.
            console.debug('terminal resize failed', err);
        });
    }

    applyOptions(options: ITerminalOptions): void {
        this.term.options = this.exited() ? { ...options, cursorBlink: false } : options;
        this.#marks.recolor();
        this.scheduleFit();
    }

    focus(): void {
        if (this.term.element && this.host.isConnected) this.term.focus();
        else this.#focusOnAttach = true;
    }

    hasFocus(): boolean {
        return this.host.contains(document.activeElement);
    }

    async copySelection(): Promise<void> {
        const text = this.term.getSelection();
        if (text) await copyToClipboard(text);
    }

    async #kill() {
        if (this.exited()) return;
        if (this.launch.pseudo) {
            this.launch.pseudo.close();
            // VS Code ends a Pseudoterminal when it closes it, whether or not the extension fires onDidClose.
            if (!this.#disposed) this.processExited(null);
            return;
        }
        if (this.#ptyId === undefined) return;
        try {
            await call('pty.kill', { id: this.#ptyId });
        } catch (err) {
            // The process may already be gone, which is the state we want anyway.
            console.debug('terminal kill failed', err);
        }
    }

    dispose(): void {
        if (this.#disposed) return;
        this.#disposed = true;
        void this.#kill();
        if (!this.exited()) for (const listener of this.#exitListeners) listener(null);
        this.#exitListeners.clear();
        if (this.#ptyId !== undefined) byPty.delete(this.#ptyId);
        this.term.dispose();
        this.host.remove();
    }
}

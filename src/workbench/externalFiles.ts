import { onCleanup } from 'solid-js';
import { openFile } from '../editor/editors';
import { errorMessage } from '../lib/format';
import { basename, filePathsFromUriList } from '../lib/paths';
import { isMac } from '../lib/platform';
import { call, isDesktop, onWindowEvent, windowCommand } from '../lib/rpc';
import { openFolderInNewWindow } from '../workspace';
import { notify } from './notifications';

/** Explorer entries dragged within the window, as a JSON list of paths. On macOS they drag as real files instead. */
export const FILES_MIME = 'application/x-tiny-vsc-files';

/** File tabs offer a path to terminals, but must not act like movable Explorer entries. */
export const TAB_PATH_MIME = 'application/x-tiny-vsc-tab-path';

const nativeTargets = new Map<string, (paths: string[]) => void>();
let nextTarget = 1;

/** Wails snapshots this attribute on the closest target at drop time, before the window event comes back. */
export function nativeDropTarget(drop: (paths: string[]) => void): string | undefined {
    if (!isDesktop) return undefined;
    const id = String(nextTarget++);
    nativeTargets.set(id, drop);
    onCleanup(() => nativeTargets.delete(id));
    return id;
}

/** Desktop file drops belong to Wails, including the DOM events WebView2 uses to resolve paths. */
export function carriesFiles(event: DragEvent): boolean {
    return !isDesktop && (event.dataTransfer?.types.includes('Files') ?? false);
}

/**
 * Takes a file drag over a drop target. The drop offers copying, since a file dragged out of the explorer only allows
 * that, and each target decides what the files do.
 */
export function acceptFiles(event: DragEvent): boolean {
    if (!carriesFiles(event) || !event.dataTransfer) return false;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    return true;
}

/** Browser mode only has absolute paths when the drag includes file URLs. */
export function droppedPaths(event: DragEvent): string[] {
    return filePathsFromUriList(event.dataTransfer?.getData('text/uri-list') ?? '');
}

/** Takes a drag of explorer entries or of files from outside, for targets that take their paths. */
export function acceptPaths(event: DragEvent): boolean {
    if (acceptFiles(event)) return true;
    if (!event.dataTransfer?.types.includes(FILES_MIME)) return false;
    event.preventDefault();
    return true;
}

/** Opens dropped files as editors in `groupId`, or the active group, and dropped folders in new windows. */
export async function openDropped(paths: string[], groupId?: number): Promise<void> {
    if (paths.length === 0) {
        notify.warn('Tiny VSC cannot tell where the dropped files are, so it cannot open them.');
        return;
    }
    for (const path of paths) {
        try {
            const stat = await call<{ kind: string } | null>('fs.stat', { path });
            if (stat?.kind === 'dir') await openFolderInNewWindow(path);
            else await openFile(path, { groupId });
        } catch (err) {
            notify.error(`Cannot open '${basename(path)}': ${errorMessage(err)}`);
        }
    }
}

/** Only macOS supports dragging Explorer entries out to other apps. */
export const nativeFileDrag = isDesktop && isMac;

/** A label like a selected list row, as PNG bytes at the screen's pixel density. */
function dragImage(label: string): { png: number[]; scale: number } | undefined {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    if (!context) return undefined;
    const style = getComputedStyle(document.body);
    const font = `${style.fontSize} ${style.fontFamily}`;
    const scale = window.devicePixelRatio || 1;
    context.font = font;
    const width = Math.ceil(context.measureText(label).width) + 16;
    const height = 22;
    canvas.width = width * scale;
    canvas.height = height * scale;
    // Resizing the canvas resets its state, so the scale and font follow the size.
    context.scale(scale, scale);
    context.font = font;
    context.fillStyle = style.getPropertyValue('--vscode-list-activeSelectionBackground').trim() || '#04395e';
    context.beginPath();
    context.roundRect(0, 0, width, height, 4);
    context.fill();
    context.fillStyle = style.getPropertyValue('--vscode-list-activeSelectionForeground').trim() || '#ffffff';
    context.textBaseline = 'middle';
    context.fillText(label, 8, height / 2);
    const bytes = atob(canvas.toDataURL('image/png').split(',')[1] ?? '');
    return { png: Array.from(bytes, (char) => char.charCodeAt(0)), scale };
}

/** Drags explorer entries out of the window as files. Other apps copy them, and the explorer moves them. */
export function startFileDrag(paths: string[]): void {
    const image = dragImage(paths.length === 1 ? basename(paths[0]) : `${paths.length} files`);
    if (!image) return;
    windowCommand('start_drag', { paths, image: image.png, scale: image.scale }).catch((err: unknown) => notify.error(`Cannot drag the files: ${errorMessage(err)}`));
}

function editable(target: EventTarget | null): boolean {
    return target instanceof HTMLElement && (target.isContentEditable || target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement);
}

/**
 * Keeps drops from replacing the app, since WebKit loads a dropped file or link in place of the page. Files dropped
 * where no view takes them open in the active group. Other drops go nowhere unless a text field takes them.
 */
export function installDropGuard(): void {
    if (isDesktop) {
        // The root takes drops outside a view. Never redirect a drop if its original view has since closed.
        document.documentElement.dataset.fileDropTarget = '';
        onWindowEvent<{ target: string; paths: string[] }>('files-dropped', ({ target, paths }) => {
            if (target === '') void openDropped(paths);
            else nativeTargets.get(target)?.(paths);
        });
    }
    window.addEventListener('dragover', (event) => {
        if (event.defaultPrevented || !event.dataTransfer || acceptFiles(event) || editable(event.target)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'none';
    });
    window.addEventListener('drop', (event) => {
        if (event.defaultPrevented) return;
        if (carriesFiles(event)) {
            event.preventDefault();
            void openDropped(droppedPaths(event));
        } else if (!editable(event.target)) {
            event.preventDefault();
        }
    });
}

async function openRequestedFiles(): Promise<void> {
    for (const path of await windowCommand<string[]>('take_open_files')) {
        try {
            await openFile(path);
        } catch (err) {
            notify.error(`Cannot open '${basename(path)}': ${errorMessage(err)}`);
        }
    }
}

/**
 * Opens the files the shell asks this window to open, like files from Finder's Open With, and tells the shell the
 * window's folder, so files from that folder come here.
 */
export function acceptOpenRequests(root: string | undefined): void {
    if (!isDesktop) return;
    void windowCommand('set_window_root', { root: root ?? null });
    onWindowEvent('open-files', () => void openRequestedFiles());
    void openRequestedFiles();
}

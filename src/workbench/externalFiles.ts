import { openFile } from '../editor/editors';
import { errorMessage } from '../lib/format';
import { basename, filePathsFromUriList } from '../lib/paths';
import { isMac } from '../lib/platform';
import { call, isDesktop, onWindowEvent, windowCommand } from '../lib/rpc';
import { openFolderInNewWindow } from '../workspace';
import { notify } from './notifications';

/** Explorer entries dragged within the window, as a JSON list of paths. On macOS they drag as real files instead. */
export const FILES_MIME = 'application/x-tiny-vsc-files';

/** Whether a drag carries files, from Finder or dragged out of the explorer. */
export function carriesFiles(event: DragEvent): boolean {
    return event.dataTransfer?.types.includes('Files') ?? false;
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

/**
 * The paths of the files dropped in `event`. WebKit hands the page dropped files without their paths, so they come
 * from the drop's URI list or, on macOS, from the drag pasteboard. The event's data is gone once its handler
 * returns, so call this in the drop handler before anything else awaits.
 */
export function droppedPaths(event: DragEvent): Promise<string[]> {
    const listed = filePathsFromUriList(event.dataTransfer?.getData('text/uri-list') ?? '');
    if (listed.length > 0 || !isDesktop) return Promise.resolve(listed);
    return windowCommand<string[]>('dropped_paths');
}

/** Takes a drag of explorer entries or of files from outside, for targets that take their paths. */
export function acceptPaths(event: DragEvent): boolean {
    if (acceptFiles(event)) return true;
    if (!event.dataTransfer?.types.includes(FILES_MIME)) return false;
    event.preventDefault();
    return true;
}

/** The paths of the explorer entries or files dropped in `event`. Like {@link droppedPaths}, call it before anything awaits. */
export function draggedPaths(event: DragEvent): Promise<string[]> {
    const entries = event.dataTransfer?.getData(FILES_MIME);
    return entries ? Promise.resolve(JSON.parse(entries) as string[]) : droppedPaths(event);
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

/**
 * Whether dragging explorer entries makes a real file drag, which other apps can take. A drag back into the window
 * then arrives as a file drop, and only macOS tells the page where dropped files are.
 */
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
    window.addEventListener('dragover', (event) => {
        if (event.defaultPrevented || !event.dataTransfer || acceptFiles(event) || editable(event.target)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'none';
    });
    window.addEventListener('drop', (event) => {
        if (event.defaultPrevented) return;
        if (carriesFiles(event)) {
            event.preventDefault();
            void droppedPaths(event).then((paths) => openDropped(paths));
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

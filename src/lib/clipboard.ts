import { isWindows } from './platform';
import { desktop, isDesktop, windowCommand } from './rpc';

/** Native clipboard access also works after asynchronous commands have consumed WebKit's user gesture. */
export function copyToClipboard(text: string): Promise<void> {
    return isDesktop ? desktop().Clipboard.SetText(text) : navigator.clipboard.writeText(text);
}

export function readClipboard(): Promise<string> {
    return isDesktop ? desktop().Clipboard.Text() : navigator.clipboard.readText();
}

export async function copyImageToClipboard(image: HTMLImageElement): Promise<void> {
    // WebKit's wails:// pages cannot rely on the secure-context Clipboard API.
    const native = isDesktop && !isWindows;
    const prefix = 'data:image/png;base64,';
    const { src, naturalWidth: width, naturalHeight: height } = image;
    let png: Promise<Blob>;
    if (src.startsWith(prefix)) {
        if (native) return windowCommand('copy_image', { image: src.slice(prefix.length) });
        png = fetch(src).then((response) => response.blob());
    } else {
        const canvas = native ? Object.assign(document.createElement('canvas'), { width, height }) : new OffscreenCanvas(width, height);
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Cannot create an image canvas');
        context.drawImage(image, 0, 0);
        if (canvas instanceof HTMLCanvasElement) {
            const url = canvas.toDataURL('image/png');
            if (!url.startsWith(prefix)) throw new Error('Cannot encode image as PNG');
            return windowCommand('copy_image', { image: url.slice(prefix.length) });
        }
        png = canvas.convertToBlob();
    }
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
}

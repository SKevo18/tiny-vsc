import { desktop, isDesktop } from './rpc';

/** Native clipboard access also works after asynchronous commands have consumed WebKit's user gesture. */
export function copyToClipboard(text: string): Promise<void> {
    return isDesktop ? desktop().Clipboard.SetText(text) : navigator.clipboard.writeText(text);
}

export function readClipboard(): Promise<string> {
    return isDesktop ? desktop().Clipboard.Text() : navigator.clipboard.readText();
}

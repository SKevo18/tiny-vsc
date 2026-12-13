import { call, desktop } from './rpc';

/** VS Code dialog options. The extension host passes defaultUri as a native path. */
export interface FileDialogOptions {
    defaultUri?: string;
    canSelectFiles?: boolean;
    canSelectFolders?: boolean;
    canSelectMany?: boolean;
    title?: string;
    openLabel?: string;
    saveLabel?: string;
    filters?: Record<string, string[]>;
}

/** Wails takes the starting directory and suggested filename separately. Keep the separator on drive roots. */
async function initialLocation(path?: string) {
    if (!path) return {};
    if ((await call<{ kind: string } | null>('fs.stat', { path }))?.kind === 'dir') return { Directory: path };
    const split = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1;
    return { Directory: path.slice(0, split) || undefined, Filename: path.slice(split) };
}

/** Native open/save dialogs return an empty string or empty list on cancellation. */
export async function nativeFileDialog(kind: 'open' | 'save', options: FileDialogOptions): Promise<string[] | null> {
    const { Directory, Filename } = await initialLocation(options.defaultUri);
    const Filters = options.filters && Object.entries(options.filters).map(([DisplayName, extensions]) => ({ DisplayName, Pattern: extensions.map((extension) => `*.${extension}`).join(';') }));
    const shared = { Title: options.title, Directory, Filters, CanCreateDirectories: true };
    const { Dialogs } = desktop();
    if (kind === 'save') {
        const path = await Dialogs.SaveFile({ ...shared, Filename, ButtonText: options.saveLabel });
        return path ? [path] : null;
    }
    const picked = await Dialogs.OpenFile({
        ...shared,
        ButtonText: options.openLabel,
        CanChooseDirectories: options.canSelectFolders === true,
        CanChooseFiles: options.canSelectFiles ?? !options.canSelectFolders,
        AllowsMultipleSelection: options.canSelectMany === true,
    });
    if (!picked?.length) return null;
    return Array.isArray(picked) ? picked : [picked];
}

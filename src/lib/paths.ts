/** Path helpers that accept both `/` and `\` separators. Paths are kept in native form. */

export function isAbsolute(path: string): boolean {
    return path.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(path) || path.startsWith('\\\\');
}

export function sep(path: string): string {
    return path.includes('\\') && !path.includes('/') ? '\\' : '/';
}

export function basename(path: string): string {
    const trimmed = path.replace(/[\\/]+$/, '');
    const index = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
    return index === -1 ? trimmed : trimmed.slice(index + 1);
}

export function dirname(path: string): string {
    const trimmed = path.replace(/[\\/]+$/, '');
    const index = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
    if (index === -1) return '.';
    if (index === 0) return trimmed.slice(0, 1);
    return trimmed.slice(0, index);
}

export function join(base: string, ...parts: string[]): string {
    const separator = sep(base);
    let out = base.replace(/[\\/]+$/, '');
    for (const part of parts) {
        if (!part) continue;
        const clean = part.replaceAll(/^[\\/]+|[\\/]+$/g, '');
        out = `${out}${separator}${separator === '\\' ? clean.replaceAll('/', '\\') : clean}`;
    }
    return out;
}

/** File extension without the dot, lowercased. `.gitignore` has no extension. */
export function extname(path: string): string {
    const name = basename(path);
    const dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** Relative path from `root` with `/` separators, or undefined when `path` is outside `root`. */
export function relative(root: string, path: string): string | undefined {
    const norm = (p: string) => p.replaceAll('\\', '/').replace(/\/+$/, '');
    const r = norm(root);
    const p = norm(path);
    if (p === r) return '';
    if (!p.startsWith(`${r}/`)) return undefined;
    return p.slice(r.length + 1);
}

export function isInside(root: string, path: string): boolean {
    return relative(root, path) !== undefined;
}

/** Converts a `/`-separated relative path under `root` to a native absolute path. */
export function resolve(root: string, rel: string): string {
    return join(root, ...rel.split('/'));
}

/** Shortens the home directory to `~` for display. */
export function tildify(path: string, home: string | null): string {
    if (home && (path === home || path.startsWith(`${home}/`) || path.startsWith(`${home}\\`))) {
        return `~${path.slice(home.length)}`;
    }
    return path;
}

export function fileUri(path: string): string {
    const normalized = path.replaceAll('\\', '/');
    const withSlash = normalized.startsWith('/') ? normalized : `/${normalized}`;
    return `file://${encodeURI(withSlash).replaceAll('#', '%23').replaceAll('?', '%3F')}`;
}

export function pathFromUri(uri: string): string {
    const decoded = decodeURIComponent(uri.replace(/^file:\/\//, ''));
    return /^\/[A-Za-z]:/.test(decoded) ? decoded.slice(1).replaceAll('/', '\\') : decoded;
}

/** The file paths in a `text/uri-list`, which some platforms and apps put on file drags. */
export function filePathsFromUriList(list: string): string[] {
    return list.split(/\r?\n/).flatMap((line) => {
        const text = line.trim();
        if (!text.startsWith('file://')) return [];
        try {
            return [pathFromUri(text)];
        } catch {
            // A line with a broken escape names no file, and the other lines still count.
            return [];
        }
    });
}

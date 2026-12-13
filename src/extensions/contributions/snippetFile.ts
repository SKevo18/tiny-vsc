import { isRecord } from './parse';

export interface Snippet {
    name: string;
    prefixes: string[];
    body: string;
    description?: string;
    /** Language ids the snippet applies to. Undefined means every language. */
    languages?: string[];
}

/**
 * How much text to replace before the cursor. A prefix can span punctuation (e.g. `markdownlint-d`),
 * but must cover the whole current word. Only offer all snippets at line start or after whitespace.
 */
export function snippetPrefixLength(before: string, wordLength: number, prefix: string): number | undefined {
    if (!before || /\s$/.test(before)) return 0;
    const min = Math.max(1, wordLength);
    const lower = prefix.toLowerCase();
    for (let length = Math.min(before.length, prefix.length); length >= min; length--) {
        if (lower.startsWith(before.slice(-length).toLowerCase())) return length;
    }
    return undefined;
}

function lines(value: unknown): string | undefined {
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) return value.filter((line) => typeof line === 'string').join('\n');
    return undefined;
}

/**
 * Reads a VS Code snippet file. A file contributed for one language applies to it alone, otherwise each
 * snippet's comma separated `scope` decides and snippets without one apply everywhere.
 */
export function parseSnippets(json: unknown, language?: string): Snippet[] {
    if (!isRecord(json)) return [];
    const out: Snippet[] = [];
    for (const [name, entry] of Object.entries(json)) {
        if (!isRecord(entry)) continue;
        const body = lines(entry.body);
        const prefix = entry.prefix ?? name;
        const prefixes = (Array.isArray(prefix) ? prefix : [prefix]).filter((p): p is string => typeof p === 'string' && p !== '');
        if (body === undefined || prefixes.length === 0) continue;
        const scope = typeof entry.scope === 'string' ? entry.scope.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
        const description = lines(entry.description);
        out.push({ name, prefixes, body, description, languages: language ? [language] : scope?.length ? scope : undefined });
    }
    return out;
}

import * as monaco from 'monaco-editor';
import { createSignal } from 'solid-js';
import { setFileMarkers } from '../diagnostics';

/** Owners with cached problems, per file path. Monaco holds the markers themselves. */
const cached = new Map<string, Set<string>>();
const [hasCached, setHasCached] = createSignal(false);
export { hasCached as hasCachedProblems };

/**
 * Replaces the cached problems one owner reported for a file. They live under an owner of their own, so a server
 * that clears a file once it closes does not remove them.
 */
export function cacheProblems(owner: string, path: string, markers: monaco.editor.IMarkerData[]): void {
    const owners = cached.get(path) ?? new Set<string>();
    if (markers.length === 0 && !owners.has(owner)) return;
    setFileMarkers(`scan:${owner}`, monaco.Uri.file(path), markers);
    if (markers.length > 0) owners.add(owner);
    else owners.delete(owner);
    if (owners.size > 0) cached.set(path, owners);
    else cached.delete(path);
    setHasCached(cached.size > 0);
}

export function cachedCount(owner: string, path: string): number {
    return monaco.editor.getModelMarkers({ owner: `scan:${owner}`, resource: monaco.Uri.file(path) }).length;
}

export function dropCachedFile(path: string): void {
    for (const owner of [...(cached.get(path) ?? [])]) cacheProblems(owner, path, []);
}

export function cachedFiles(): string[] {
    return [...cached.keys()];
}

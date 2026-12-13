import * as monaco from 'monaco-editor';
import { createEffect, createSignal, on, onCleanup, onMount, Show } from 'solid-js';
import { bus } from '../lib/bus';
import { call } from '../lib/rpc';
import { setting } from '../lib/settings';
import { Toolbar, type ToolbarAction } from '../workbench/ui';
import { acquireDocument, releaseDocument } from './documents';
import type { DiffSide, EditorInput } from './editors';
import { ensureHighlighting } from './highlight';
import { languageForPath } from './languages';
import { editorOptions } from './options';
import { acquireVirtualDocument, releaseVirtualDocument } from './virtualDocuments';

type DiffInput = Extract<EditorInput, { kind: 'diff' }>;

interface ResolvedSide {
    model: monaco.editor.ITextModel;
    editable: boolean;
    release: () => void;
}

export interface DiffEditorAction {
    icon: string;
    title: string;
    when: (input: DiffInput) => boolean;
    run: (input: DiffInput, editor: monaco.editor.IStandaloneDiffEditor) => unknown;
}

const actions: DiffEditorAction[] = [];

/** Adds a button to the diff editor toolbar, such as Stage Selected Ranges. */
export function registerDiffEditorAction(action: DiffEditorAction): void {
    actions.push(action);
}

let modelCounter = 0;

function sideName(side: DiffSide): string {
    switch (side.type) {
        case 'file':
        case 'history':
        case 'git':
            return side.path;
        case 'text':
        case 'virtual':
            return side.name;
        case 'empty':
            return side.name ?? 'empty';
    }
}

function scratchModel(content: string, path: string, language?: string): monaco.editor.ITextModel {
    modelCounter += 1;
    return monaco.editor.createModel(content, language ?? languageForPath(path), monaco.Uri.from({ scheme: 'tiny-vsc-diff', path: `/${modelCounter}/${path}` }));
}

async function resolveSide(side: DiffSide, languageHint: string): Promise<ResolvedSide> {
    if (side.type === 'virtual') {
        const model = await acquireVirtualDocument(side.uri);
        return { model, editable: false, release: () => releaseVirtualDocument(side.uri) };
    }
    if (side.type === 'file') {
        const doc = await acquireDocument(side.path);
        return { model: doc.model, editable: !doc.readonly, release: () => releaseDocument(side.path) };
    }
    let content = '';
    if (side.type === 'git') {
        const shown = await call<{ exists: boolean; binary: boolean; content: string }>('git.show', { repo: side.repo, rev: side.rev, path: side.path });
        content = shown.binary ? '(binary file)' : shown.content;
    } else if (side.type === 'history') {
        content = await call<string>('history.read', { path: side.path, id: side.id });
    } else if (side.type === 'text') {
        content = side.content;
    }
    const language = side.type === 'text' && side.language ? side.language : languageHint;
    const model = scratchModel(content, sideName(side), language);
    return { model, editable: false, release: () => model.dispose() };
}

function diffOptions(languageId?: string): monaco.editor.IDiffEditorConstructionOptions {
    return {
        ...editorOptions(languageId),
        renderSideBySide: setting<boolean>('diffEditor.renderSideBySide'),
        ignoreTrimWhitespace: setting<boolean>('diffEditor.ignoreTrimWhitespace'),
        hideUnchangedRegions: { enabled: setting<boolean>('diffEditor.hideUnchangedRegions.enabled') },
        originalEditable: false,
        renderOverviewRuler: true,
        enableSplitViewResizing: true,
        useInlineViewWhenSpaceIsLimited: true,
    };
}

function watchDiffOptions(editor: monaco.editor.IStandaloneDiffEditor, inline: () => boolean) {
    const modified = editor.getModifiedEditor();
    const update = () => editor.updateOptions({ ...diffOptions(modified.getModel()?.getLanguageId()), renderSideBySide: !inline() });
    modified.onDidChangeModel(update);
    modified.onDidChangeModelLanguage(update);
    return bus.configChanged.on(update);
}

export function DiffEditorView(props: { input: DiffInput; visible: boolean }) {
    let container!: HTMLDivElement;
    let editor: monaco.editor.IStandaloneDiffEditor | undefined;
    let sides: ResolvedSide[] = [];
    const [inline, setInline] = createSignal(!setting<boolean>('diffEditor.renderSideBySide'));
    const [ready, setReady] = createSignal(false);

    const releaseSides = () => {
        for (const side of sides) side.release();
        sides = [];
    };

    onMount(() => {
        editor = monaco.editor.createDiffEditor(container, diffOptions());
        const offConfig = watchDiffOptions(editor, inline);
        onCleanup(() => {
            offConfig();
            editor?.setModel(null);
            editor?.dispose();
            releaseSides();
        });
    });

    createEffect(
        on(
            () => props.input.id,
            async () => {
                const input = props.input;
                const languageHint = languageForPath(input.path ?? sideName(input.modified));
                await ensureHighlighting(languageHint);
                const [original, modified] = await Promise.all([resolveSide(input.original, languageHint), resolveSide(input.modified, languageHint)]);
                if (input.id !== props.input.id || !editor) {
                    original.release();
                    modified.release();
                    return;
                }
                editor.setModel({ original: original.model, modified: modified.model });
                editor.getModifiedEditor().updateOptions({ readOnly: !modified.editable });
                releaseSides();
                sides = [original, modified];
                setReady(true);
            },
        ),
    );

    createEffect(() => {
        if (props.visible) editor?.layout();
    });

    const toolbar = (): ToolbarAction[] => [
        ...actions
            .filter((a) => a.when(props.input))
            .map((a) => ({
                icon: a.icon,
                title: a.title,
                run: () => {
                    if (editor) void a.run(props.input, editor);
                },
            })),
        { icon: 'arrow-up', title: 'Previous Change', run: () => editor?.goToDiff('previous') },
        { icon: 'arrow-down', title: 'Next Change', run: () => editor?.goToDiff('next') },
        {
            icon: 'diff-single',
            title: 'Toggle Inline View',
            checked: inline,
            run: () => {
                setInline(!inline());
                editor?.updateOptions({ renderSideBySide: !inline() });
            },
        },
    ];

    return (
        <div class="diff-editor-view" style={{ display: props.visible ? 'flex' : 'none' }}>
            <div class="diff-editor-header">
                <span class="diff-editor-side">{props.input.description ?? sideName(props.input.original)}</span>
                <Show when={ready()}>
                    <Toolbar actions={toolbar()} />
                </Show>
            </div>
            <div class="diff-editor-host" ref={container} />
        </div>
    );
}

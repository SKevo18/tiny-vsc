import type * as monaco from 'monaco-editor';
import { setting } from '../lib/settings';

/** Monaco editor options from the user's `editor.*` settings, optionally for one language. */
export function editorOptions(languageId?: string): monaco.editor.IEditorOptions {
    const get = <T>(key: string) => setting<T>(key, languageId);
    const lineHeight = get<number>('editor.lineHeight');
    const options: monaco.editor.IEditorOptions = {
        fontFamily: get<string>('editor.fontFamily'),
        fontSize: get<number>('editor.fontSize'),
        fontWeight: get<string>('editor.fontWeight'),
        lineHeight: lineHeight > 0 ? lineHeight : 0,
        // Standard ligatures (`liga`) join f+l into one cell-wide glyph in Menlo and Monaco, which moves every later
        // character off the column Monaco puts the cursor at. Code ligatures (Cascadia Code, Fira Code) live in `calt`.
        fontLigatures: get<boolean>('editor.fontLigatures') ? '"liga" off, "calt" on' : false,
        wordWrap: get<'off' | 'on' | 'wordWrapColumn' | 'bounded'>('editor.wordWrap'),
        wordWrapColumn: get<number>('editor.wordWrapColumn'),
        minimap: { enabled: get<boolean>('editor.minimap.enabled') },
        renderWhitespace: get<'none' | 'boundary' | 'selection' | 'trailing' | 'all'>('editor.renderWhitespace'),
        rulers: get<number[]>('editor.rulers'),
        cursorBlinking: get<'blink' | 'smooth' | 'phase' | 'expand' | 'solid'>('editor.cursorBlinking'),
        cursorStyle: get<'line' | 'block' | 'underline' | 'line-thin' | 'block-outline' | 'underline-thin'>('editor.cursorStyle'),
        cursorSmoothCaretAnimation: get<'off' | 'explicit' | 'on'>('editor.cursorSmoothCaretAnimation'),
        smoothScrolling: get<boolean>('editor.smoothScrolling'),
        lineNumbers: get<'on' | 'off' | 'relative' | 'interval'>('editor.lineNumbers'),
        renderLineHighlight: get<'none' | 'gutter' | 'line' | 'all'>('editor.renderLineHighlight'),
        bracketPairColorization: { enabled: get<boolean>('editor.bracketPairColorization.enabled') },
        guides: { bracketPairs: get<boolean>('editor.guides.bracketPairs'), indentation: get<boolean>('editor.guides.indentation') },
        stickyScroll: { enabled: get<boolean>('editor.stickyScroll.enabled') },
        unicodeHighlight: {
            ambiguousCharacters: get<boolean>('editor.unicodeHighlight.ambiguousCharacters'),
            invisibleCharacters: get<boolean>('editor.unicodeHighlight.invisibleCharacters'),
        },
        quickSuggestions: get<monaco.editor.IQuickSuggestionsOptions>('editor.quickSuggestions'),
        snippetSuggestions: get<'top' | 'bottom' | 'inline' | 'none'>('editor.snippetSuggestions'),
        suggest: {
            insertMode: get<'insert' | 'replace'>('editor.suggest.insertMode'),
            showSnippets: get<boolean>('editor.suggest.showSnippets'),
        },
        inlayHints: { enabled: get<'on' | 'off' | 'onUnlessPressed' | 'offUnlessPressed'>('editor.inlayHints.enabled') },
        linkedEditing: get<boolean>('editor.linkedEditing'),
        scrollBeyondLastLine: get<boolean>('editor.scrollBeyondLastLine'),
        mouseWheelZoom: get<boolean>('editor.mouseWheelZoom'),
        codeLens: get<boolean>('editor.codeLens'),
        folding: get<boolean>('editor.folding'),
        formatOnType: get<boolean>('editor.formatOnType'),
        formatOnPaste: get<boolean>('editor.formatOnPaste'),
        acceptSuggestionOnEnter: get<'on' | 'smart' | 'off'>('editor.acceptSuggestionOnEnter'),
        automaticLayout: true,
        fixedOverflowWidgets: true,
        scrollbar: { verticalScrollbarSize: 14, horizontalScrollbarSize: 12, useShadows: false },
        overviewRulerBorder: false,
        padding: { top: 0 },
        contextmenu: true,
        renderValidationDecorations: 'on',
        hover: { delay: 300 },
    };
    // Monaco reads these keys from its configuration service, which also takes keys the option types do not declare.
    return Object.assign(options, {
        'semanticHighlighting.enabled': get<boolean>('editor.semanticHighlighting.enabled'),
        'editor.wordBasedSuggestions': get<string>('editor.wordBasedSuggestions'),
    });
}

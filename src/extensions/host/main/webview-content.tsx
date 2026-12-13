import { setting } from '../../../lib/settings';
import { isMac } from '../../../lib/platform';
import { currentTheme } from '../../../theme/theme';
import shimSource from './webview-shim.js?raw';

/** The theme as a webview sees it, as `--vscode-*` variables and the body class VS Code sets. */
export interface WebviewTheme {
    vars: Record<string, string>;
    kind: 'vscode-light' | 'vscode-dark' | 'vscode-high-contrast' | 'vscode-high-contrast-light';
    name: string;
}

const KINDS: Record<string, WebviewTheme['kind']> = { vs: 'vscode-light', 'vs-dark': 'vscode-dark', 'hc-black': 'vscode-high-contrast', 'hc-light': 'vscode-high-contrast-light' };

const MONOSPACE = '"SF Mono", Monaco, Menlo, Consolas, "Ubuntu Mono", "Liberation Mono", "DejaVu Sans Mono", "Courier New", monospace';

/** VS Code's default webview styles, which extensions rely on for fonts, links, code and scroll bars. */
const DEFAULT_STYLES = `
body { overscroll-behavior-x: none; background-color: transparent; color: var(--vscode-editor-foreground); font-family: var(--vscode-font-family); font-weight: var(--vscode-font-weight); font-size: var(--vscode-font-size); margin: 0; padding: 0 20px; }
img, video { max-width: 100%; max-height: 100%; }
a, a code { color: var(--vscode-textLink-foreground); }
p > a { text-decoration: var(--text-link-decoration); }
a:hover { color: var(--vscode-textLink-activeForeground); }
a:focus, input:focus, select:focus, textarea:focus { outline: 1px solid -webkit-focus-ring-color; outline-offset: -1px; }
code { font-family: var(--monaco-monospace-font); color: var(--vscode-textPreformat-foreground); background-color: var(--vscode-textPreformat-background); padding: 1px 3px; border-radius: 4px; }
pre code { padding: 0; }
blockquote { background: var(--vscode-textBlockQuote-background); border-color: var(--vscode-textBlockQuote-border); }
kbd { background-color: var(--vscode-keybindingLabel-background); color: var(--vscode-keybindingLabel-foreground); border: 1px solid var(--vscode-keybindingLabel-border); border-bottom-color: var(--vscode-keybindingLabel-bottomBorder); border-radius: 3px; box-shadow: inset 0 -1px 0 var(--vscode-widget-shadow); vertical-align: middle; padding: 1px 3px; }
::-webkit-scrollbar { width: 10px; height: 10px; }
::-webkit-scrollbar-corner { background-color: var(--vscode-editor-background); }
::-webkit-scrollbar-thumb { background-color: var(--vscode-scrollbarSlider-background); }
::-webkit-scrollbar-thumb:hover { background-color: var(--vscode-scrollbarSlider-hoverBackground); }
::-webkit-scrollbar-thumb:active { background-color: var(--vscode-scrollbarSlider-activeBackground); }
::highlight(find-highlight) { background-color: var(--vscode-editor-findMatchHighlightBackground); }
::highlight(current-find-highlight) { background-color: var(--vscode-editor-findMatchBackground); }`;

/** The current theme for webviews. Reactive, so an effect resends it when the theme or the fonts change. */
export function webviewTheme(): WebviewTheme {
    const theme = currentTheme();
    const vars: Record<string, string> = {};
    for (const [key, value] of Object.entries(theme.colors)) vars[`--vscode-${key.replaceAll('.', '-')}`] = value;
    vars['--vscode-font-family'] = getComputedStyle(document.body).fontFamily;
    vars['--vscode-font-weight'] = 'normal';
    vars['--vscode-font-size'] = '13px';
    vars['--vscode-editor-font-family'] = setting<string>('editor.fontFamily') || MONOSPACE;
    vars['--vscode-editor-font-weight'] = String(setting<string | number>('editor.fontWeight') || 'normal');
    vars['--vscode-editor-font-size'] = `${setting<number>('editor.fontSize') || 13}px`;
    vars['--monaco-monospace-font'] = MONOSPACE;
    return { vars, kind: KINDS[theme.uiTheme] ?? (theme.kind === 'light' ? 'vscode-light' : 'vscode-dark'), name: setting<string>('workbench.colorTheme') ?? '' };
}

function escapeAttribute(text: string): string {
    return text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
}

/**
 * Inserts `content` at the start of the head, before the extension's own Content-Security-Policy meta tag,
 * so the policy does not block the injected script and styles.
 */
function prependToHead(html: string, content: string): string {
    const head = /<head(\s[^>]*)?>/i.exec(html);
    if (head) return html.slice(0, head.index + head[0].length) + content + html.slice(head.index + head[0].length);
    const root = /<html(\s[^>]*)?>/i.exec(html) ?? /^\s*<!doctype[^>]*>/i.exec(html);
    const at = root ? root.index + root[0].length : 0;
    return `${html.slice(0, at)}<head>${content}</head>${html.slice(at)}`;
}

/** The document an iframe loads, the extension's HTML with the `acquireVsCodeApi` shim, the theme and the default styles. */
export function webviewDocument(html: string, handshake: string | undefined, state: unknown): string {
    const theme = webviewTheme();
    const vars = Object.entries(theme.vars)
        .map(([name, value]) => `${name}: ${value};`)
        .join(' ');
    const scheme = theme.kind === 'vscode-light' || theme.kind === 'vscode-high-contrast-light' ? 'light' : 'dark';
    let injected = `<style id="_defaultStyles">html { ${vars} color-scheme: ${scheme}; }${DEFAULT_STYLES}</style>`;
    if (handshake) {
        const config = escapeAttribute(JSON.stringify({ id: handshake, state, theme, isMac }));
        injected = `<script id="_vscodeApiScript" data-config="${config}">${shimSource}</script>${injected}`;
    }
    return prependToHead(html, injected);
}

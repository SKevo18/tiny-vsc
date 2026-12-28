import * as monaco from 'monaco-editor';
import { activeCodeEditor, openFile } from '@/editor/editors';
import { registerCommands } from '@/lib/commands';
import { setting } from '@/lib/settings';
import { registerDecorationProvider } from '@/workbench/decorations';
import { registerStatusItem } from '@/workbench/statusbar';
import { registerPanelView } from '@/workbench/views';
import { collapseAllProblems, ProblemsView, setShowErrors, setShowInfos, setShowWarnings, showErrors, showInfos, showWarnings } from './Problems';
import { hasCachedProblems } from './cache';
import { cancelWorkspaceScan, clearCachedProblems, registerWorkspaceScan, scanWorkspace, workspaceScanRunning } from './scan';
import { installMarkerTracking, problemCounts, problemFiles, problemSeverity } from './store';

function navigable(): { path: string; marker: monaco.editor.IMarker }[] {
    return problemFiles()
        .filter((f) => f.resource.scheme === 'file')
        .flatMap((f) =>
            f.markers
                .filter((m) => m.severity >= monaco.MarkerSeverity.Info)
                .toSorted((a, b) => a.startLineNumber - b.startLineNumber || a.startColumn - b.startColumn)
                .map((marker) => ({ path: f.path, marker })),
        );
}

/** Jumps to the next or previous problem across files, like F8 in VS Code, and shows it inline. */
async function jumpToMarker(forward: boolean) {
    const list = navigable();
    if (list.length === 0) return;
    const editor = activeCodeEditor();
    const model = editor?.getModel();
    const current = model?.uri.scheme === 'file' ? model.uri.fsPath : '';
    const position = editor?.getPosition() ?? new monaco.Position(1, 1);
    const compare = (entry: { path: string; marker: monaco.editor.IMarker }) =>
        entry.path.localeCompare(current) || entry.marker.startLineNumber - position.lineNumber || entry.marker.startColumn - position.column;
    const target = forward ? (list.find((e) => compare(e) > 0) ?? list[0]) : (list.findLast((e) => compare(e) < 0) ?? list.at(-1));
    if (!target) return;
    const m = target.marker;
    await openFile(target.path, { selection: { line: m.startLineNumber, column: m.startColumn } });
    const opened = activeCodeEditor();
    opened?.setPosition({ lineNumber: m.startLineNumber, column: m.startColumn });
    // Monaco's own marker widget shows the message under the line, starting from the marker at the cursor.
    opened?.trigger('problems', 'editor.action.marker.next', null);
}

function registerDecorations() {
    registerDecorationProvider((path, isFolder) => {
        if (!setting<boolean>('problems.decorations.enabled')) return undefined;
        const { files, folders } = problemSeverity();
        const severity = isFolder ? folders.get(path) : files.get(path)?.severity;
        if (severity === undefined) return undefined;
        const error = severity === monaco.MarkerSeverity.Error;
        const count = files.get(path)?.count ?? 0;
        return {
            color: error ? 'var(--vscode-list-errorForeground)' : 'var(--vscode-list-warningForeground)',
            badge: isFolder ? undefined : count > 9 ? '9+' : String(count),
            tooltip: isFolder ? 'Contains emphasized items' : `${count} problem${count === 1 ? '' : 's'} in this file`,
        };
    });
}

export function registerProblems(): void {
    installMarkerTracking();
    registerWorkspaceScan();
    registerPanelView({
        id: 'problems',
        title: 'Problems',
        icon: 'warning',
        order: 0,
        component: ProblemsView,
        badge: () => {
            const counts = problemCounts();
            return counts.errors + counts.warnings + counts.infos || undefined;
        },
        actions: () => [
            { icon: 'error', title: 'Show Errors', checked: showErrors, run: () => setShowErrors(!showErrors()) },
            { icon: 'warning', title: 'Show Warnings', checked: showWarnings, run: () => setShowWarnings(!showWarnings()) },
            { icon: 'info', title: 'Show Infos', checked: showInfos, run: () => setShowInfos(!showInfos()) },
            {
                icon: hasCachedProblems() ? 'refresh' : 'checklist',
                title: hasCachedProblems() ? 'Rescan Workspace for Problems' : 'Scan Workspace for Problems...',
                hidden: workspaceScanRunning,
                run: () => void scanWorkspace(),
            },
            { icon: 'debug-stop', title: 'Cancel Workspace Scan', hidden: () => !workspaceScanRunning(), run: cancelWorkspaceScan },
            { icon: 'clear-all', title: 'Clear Cached Problems', hidden: () => !hasCachedProblems(), run: clearCachedProblems },
            { icon: 'collapse-all', title: 'Collapse All', run: collapseAllProblems },
        ],
    });
    registerStatusItem({
        id: 'problems',
        alignment: 'left',
        priority: 50,
        text: () => `$(error) ${problemCounts().errors} $(warning) ${problemCounts().warnings}${problemCounts().infos > 0 ? ` $(info) ${problemCounts().infos}` : ''}`,
        tooltip: () => `Errors: ${problemCounts().errors}, Warnings: ${problemCounts().warnings}, Infos: ${problemCounts().infos}`,
        command: 'workbench.actions.view.problems',
    });
    registerCommands([
        { id: 'editor.action.marker.nextInFiles', title: 'Go to Next Problem in Files (Error, Warning, Info)', category: 'Go', run: () => jumpToMarker(true) },
        { id: 'editor.action.marker.prevInFiles', title: 'Go to Previous Problem in Files (Error, Warning, Info)', category: 'Go', run: () => jumpToMarker(false) },
    ]);
    registerDecorations();
}

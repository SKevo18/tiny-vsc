import { createMemo, createRoot } from 'solid-js';
import { activeCodeEditor } from '@/editor/editors';
import { copyToClipboard } from '@/lib/clipboard';
import { executeCommand } from '@/lib/commands';
import { showQuickPick } from '@/workbench/quickinput';
import { registerStatusItem } from '@/workbench/statusbar';
import { clientList, missingServers } from './manager';
import { progressText, serverProgress } from './progress';
import { serverSpecs } from './servers';
import { showOutput } from '@/contrib/output';

const STATE_ICONS = { starting: '$(sync~spin)', running: '$(check)', failed: '$(error)', stopped: '$(circle-slash)' };

async function offerInstall(server: string, install: string) {
    const picked = await showQuickPick({
        title: `${server} is not installed`,
        items: [
            { label: 'Install in Terminal', description: install, icon: 'terminal' },
            { label: 'Copy Install Command', description: install, icon: 'copy' },
        ],
    });
    if (picked?.icon === 'terminal') await executeCommand('workbench.action.terminal.new', { command: install, name: `Install ${server}` });
    else if (picked?.icon === 'copy') await copyToClipboard(install);
}

/** The language status item. It shows the server state for the active editor, its progress, or a hint for a missing server. */
export function registerLanguageStatus(): void {
    const status = createRoot(() =>
        createMemo(() => {
            const model = activeCodeEditor()?.getModel();
            if (!model) return undefined;
            const order = serverSpecs().map((s) => s.name);
            const clients = clientList()
                .filter((c) => c.owns(model))
                .toSorted((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
            const keys = new Set(clients.map((c) => c.key));
            const progress = serverProgress().findLast((p) => keys.has(p.owner));
            const missing = missingServers()[model.getLanguageId()];
            return { clients, progress, missing };
        }),
    );
    registerStatusItem({
        id: 'lsp.status',
        alignment: 'right',
        priority: 90,
        text: () => {
            const current = status();
            if (!current) return '';
            if (current.progress) return `$(sync~spin) ${progressText(current.progress)}`;
            if (current.clients.length > 0) return current.clients.map((c) => `${STATE_ICONS[c.state()]} ${c.name}`).join('  ');
            return current.missing ? `$(warning) ${current.missing.server}` : '';
        },
        tooltip: () => {
            const current = status();
            if (current?.missing && current.clients.length === 0) return `${current.missing.server} is not installed. Install it with: ${current.missing.install}`;
            return current?.clients.map((c) => `${c.name} (${c.state()}) in ${c.root}`).join('\n');
        },
        command: () => {
            const current = status();
            if (current?.missing && current.clients.length === 0) void offerInstall(current.missing.server, current.missing.install);
            else if (current?.clients[0]) showOutput(current.clients[0].name);
        },
    });
}

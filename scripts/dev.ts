import { createServer } from 'vite';

const [, , target, folder] = process.argv;
const desktop = target === 'desktop';
if (!desktop && target !== 'web') throw new Error('usage: bun scripts/dev.ts desktop [folder] | web');

// Wails proxies over IPv4. The browser bridge checks the localhost origin.
const host = desktop ? '127.0.0.1' : 'localhost';
const port = 1420;
const server = await createServer({
    server: {
        host,
        port,
        strictPort: true,
        hmr: desktop ? { protocol: 'ws', host, clientPort: port } : undefined,
    },
});
try {
    await server.listen();
    const args = desktop ? ['.', ...(folder ? [folder] : [])] : ['./cmd/web'];
    // The bridge prints the complete authenticated URL, including its separate webview token.
    const child = Bun.spawn(['go', 'run', ...args], {
        env: desktop ? { ...process.env, FRONTEND_DEVSERVER_URL: `http://${host}:${port}` } : process.env,
        stdin: 'inherit',
        stdout: 'inherit',
        stderr: 'inherit',
    });
    process.exitCode = await child.exited;
} finally {
    await server.close();
}

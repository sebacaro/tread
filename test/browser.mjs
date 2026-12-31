// Renders a real component in headless Chrome, driven over the DevTools protocol (no extra dependencies).
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

export const chromePath = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((path) => path && existsSync(path));

const root = fileURLToPath(new URL('..', import.meta.url));

async function bundle(component, exportName, props) {
  const result = await build({
    stdin: {
      contents: `
        import { createElement } from 'react';
        import { createRoot } from 'react-dom/client';
        import { ${exportName} } from './${component}';
        createRoot(document.getElementById('app')).render(createElement(${exportName}, ${JSON.stringify(props)}));
      `,
      resolveDir: root,
      loader: 'js',
    },
    bundle: true,
    write: false,
    outdir: 'out',
    format: 'iife',
    jsx: 'automatic',
    loader: { '.css': 'empty' },
    // Shared styles live next to next/link, which reads other process.env values in the browser.
    define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' },
  });
  return result.outputFiles.find((file) => file.path.endsWith('.js')).text;
}

/**
 * Without a component, routes['/'] is the page. routes: { '/path': { type, body } }. handle(request,
 * response) serves any other path and returns false when it has none. Returns { evaluate, waitFor,
 * send, close, origin }.
 */
export async function renderInChrome({ component, exportName, props, routes = {}, handle }) {
  const script = component ? await bundle(component, exportName, props) : '';
  const server = createServer(async (request, response) => {
    const path = request.url.split('?')[0];
    if (!Object.hasOwn(routes, path) && handle) {
      try { if (await handle(request, response)) return; } catch (error) { if (!response.headersSent) response.writeHead(500).end(String(error)); return; }
    }
    const route = routes[path] ?? (path === '/' ? { type: 'text/html', body: '<!doctype html><meta charset="utf-8"><div id="app"></div><script src="/app.js"></script>' }
      : path === '/app.js' ? { type: 'text/javascript', body: script } : null);
    if (!route) { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'content-type': route.type }).end(route.body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  const profile = mkdtempSync(join(tmpdir(), 'tread-chrome-'));
  const chrome = spawn(chromePath, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--window-size=1200,900', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let socket;
  async function close() {
    socket?.close();
    server.close();
    if (chrome.exitCode === null && chrome.signalCode === null) {
      const exited = new Promise((resolve) => chrome.once('exit', resolve));
      chrome.kill();
      await exited;
    }
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  try {
    const port = await new Promise((resolve, reject) => {
      let log = '';
      const timer = setTimeout(() => reject(new Error('Chrome did not start')), 20000);
      chrome.stderr.on('data', (data) => {
        log += data;
        const match = log.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
        if (match) { clearTimeout(timer); resolve(match[1]); }
      });
      chrome.once('error', reject);
    });
    const url = `http://127.0.0.1:${server.address().port}/`;
    const target = await (await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })).json();
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    const pending = new Map();
    let nextId = 0;
    socket.onclose = () => {
      for (const resolve of pending.values()) resolve({ error: { message: 'Chrome disconnected' } });
      pending.clear();
    };
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    };
    async function send(method, params) {
      if (socket.readyState !== WebSocket.OPEN) throw new Error('Chrome disconnected');
      const id = ++nextId;
      const reply = new Promise((resolve) => pending.set(id, resolve));
      socket.send(JSON.stringify({ id, method, params }));
      const { result, error } = await reply;
      if (error) throw new Error(error.message);
      return result;
    }
    async function evaluate(expression) {
      const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? 'evaluation failed');
      return result.value;
    }
    async function waitFor(expression, timeout = 10000) {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        const value = await evaluate(expression).catch(() => false);
        if (value) return value;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(`Timed out waiting for: ${expression}`);
    }
    return { evaluate, waitFor, send, close, origin: url.slice(0, -1) };
  } catch (error) {
    await close();
    throw error;
  }
}

import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { compile } from '@tailwindcss/node';

const base = fileURLToPath(new URL('../../', import.meta.url));
const output = await mkdtemp(join(tmpdir(), 'tread-replay-layout-'));
const paths = ['app/(dashboard)/layout.tsx', 'app/(dashboard)/projects/[id]/sessions/[sid]/page.tsx', 'components/replay-player.tsx', 'test/fixtures/replay-player-layout.jsx'];
const [layout, page, ...sources] = await Promise.all(paths.map((path) => readFile(join(base, path), 'utf8')));
await build({
  entryPoints: [join(base, paths[3])], outfile: join(output, 'player.js'),
  bundle: true, format: 'iife', target: 'es2022', jsx: 'automatic',
  define: {
    'process.env.NODE_ENV': '"production"',
    DASHBOARD_FRAME_CLASS: JSON.stringify(layout.match(/<div className="([^"]+)"/)[1]),
    DASHBOARD_ASIDE_CLASS: JSON.stringify(layout.match(/<aside className="([^"]+)"/)[1]),
    DASHBOARD_MAIN_CLASS: JSON.stringify(layout.match(/<main className="([^"]+)"/)[1]),
    REPLAY_PAGE_CLASS: JSON.stringify(page.match(/<div className="([^"]+)"/)[1]),
    REPLAY_SECTION_CLASS: JSON.stringify(page.match(/<section[^>]*className="([^"]+)"/)[1]),
  },
});
const candidates = [layout, page, ...sources].join(' ').split(/[\s"'`{}]+/);
const css = await compile(await readFile(join(base, 'app/globals.css'), 'utf8'), { base, onDependency() {} });
await writeFile(join(output, 'utilities.css'), css.build(candidates));
await writeFile(join(output, 'index.html'), '<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Replay layout — local</title><link rel="stylesheet" href="utilities.css"><link rel="stylesheet" href="player.css"><div id="app"></div><script src="player.js"></script></html>');
console.log(join(output, 'index.html'));

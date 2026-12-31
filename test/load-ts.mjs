import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

// The SQL text of a drizzle query, without its parameters.
export const sqlText = (query) => (query?.queryChunks ?? []).map((chunk) => chunk?.queryChunks ? sqlText(chunk) : Array.isArray(chunk?.value) ? chunk.value.join('') : '').join('');

export function loadTs(path, stubs = {}, globals = {}) {
  const url = new URL(path, import.meta.url);
  if (!existsSync(url)) return {};
  const loaded = { exports: {} };
  const require = createRequire(url);
  const source = ts.transpileModule(readFileSync(url, 'utf8'), {
    fileName: url.pathname,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  runInNewContext(source, {
    exports: loaded.exports, module: loaded, Error, Buffer, Date, URL, URLSearchParams, Request, Response, ReadableStream, TextEncoder, AbortSignal,
    process: { env: {} }, console, ...globals,
    require: (name) => {
      if (Object.hasOwn(stubs, name)) return stubs[name];
      if (name.startsWith('.')) {
        const resolved = new URL(name, url);
        // Plain ES modules (scripts/*.mjs) run as they are.
        if (resolved.pathname.endsWith('.mjs')) return require(resolved.pathname);
        const file = [resolved.pathname, resolved.pathname + '.ts', resolved.pathname + '.tsx'].find((candidate) => existsSync(candidate));
        if (file) return loadTs(file, stubs, globals);
      }
      if (name === '@/lib/invitation-token') return loadTs('../lib/invitation-token.ts', stubs, globals);
      if (name === '@/lib/replay-invitations') return loadTs('../lib/replay-invitations.ts', {
        '@/db/schema': loadTs('../db/schema.ts'),
        '@/lib/db': { db: { select: () => ({ from: () => ({ where: async () => [{digest:null}] }) }) } },
        ...stubs,
      }, globals);
      // The real adapter, sharing the caller's stubs (e.g. '@vercel/blob') and env.
      if (name === '@/lib/public-project') return loadTs('../lib/public-project.ts', { ...stubs, '@/lib/ratelimit': { invalidTokenRatelimit: { limit: async () => ({ success: true }) }, ...stubs['@/lib/ratelimit'] } }, globals);
      if (name === '@/lib/public-ratelimit') return loadTs('../lib/public-ratelimit.ts', stubs, globals);
      if (name === '@/lib/storage') return loadTs('../lib/storage.ts', stubs, globals);
      if (name === '@/components/research/ui') return loadTs('../components/research/ui.tsx', { ...stubs, './shared': loadTs('../components/research/shared.ts', stubs, globals) }, globals);
      if (name === '@/components/brand-mark') return loadTs('../components/brand-mark.tsx', stubs, globals);
      // The real permission checks, over whatever '@/auth' the caller stubbed.
      if (/^@\/lib\/(ingest-schema|ingest-budget|analytics-retention)$/.test(name)) return loadTs(`../lib/${name.split('/').at(-1)}.ts`, stubs, globals);
      // Route tests model a deployment behind a trusted proxy, unless they set TRUST_PROXY themselves.
      if (name === '@/lib/client-ip') {
        const env = globals.process?.env ?? {};
        return loadTs('../lib/client-ip.ts', stubs, { ...globals, process: { ...globals.process, env: 'TRUST_PROXY' in env ? env : { ...env, TRUST_PROXY: 'true' } } });
      }
      if (name === '@/lib/google-auth' || name === '@/lib/demo' || name === '@/lib/auth-secret') return loadTs(`../lib/${name.slice(6)}.ts`, stubs, globals);
      // The real guest refusal over the caller's '@/auth'; a test that stubs no sign-in has no guest.
      if (name === '@/lib/guest-request') {
        return Object.hasOwn(stubs, '@/auth') ? loadTs('../lib/guest-request.ts', stubs, globals) : { fromGuest: async () => false, refuseGuest: async () => null };
      }
      // The seed marks are SQL fragments: built with the real query builder even when a test stubs it.
      if (name === '@/lib/demo-seed') {
        const { 'drizzle-orm': _builder, ...rest } = stubs;
        return loadTs('../lib/demo-seed.ts', rest, globals);
      }
      if (name === '@/lib/screen-catalog') return loadTs('../lib/screen-catalog.ts', stubs, globals);
      if (name === '@/lib/image-metadata') return loadTs('../lib/image-metadata.ts', stubs, globals);
      if (['@/lib/prototype-url', '@/lib/participant-return', '@/lib/bounded-body'].includes(name)) return loadTs(`../lib/${name.slice(6)}.ts`, stubs, globals);
      // The real queue. A caller that stubs no database gets one that accepts every write (an upload
      // hold, say) and finds nothing; the Postgres tests run these statements for real.
      if (name === '@/lib/storage-deletions') return loadTs('../lib/storage-deletions.ts', { '@/lib/db': { db: { execute: async (query) => ({ rows: /app\.hold(_replay)?_file\(/.test(sqlText(query)) ? [{ token: '00000000-0000-4000-8000-000000000000' }] : [] }) } }, ...stubs }, globals);
      // Second-factor modules; a test replaces the database-facing one ('@/lib/mfa/store') by stubbing it.
      const mfa = name.match(/^@\/lib\/mfa\/([a-z-]+)$/);
      if (mfa) return loadTs(`../lib/mfa/${mfa[1]}.ts`, stubs, globals);
      const access = name.match(/^@\/lib\/(roles|access|page-access|demo)$/);
      if (access) return loadTs(`../lib/${access[1]}.ts`, stubs, globals);
      if (name === '@/lib/study-version') return loadTs('../lib/study-version.ts', stubs, globals);
      if (name === '@/lib/read-json') return loadTs('../lib/read-json.ts', stubs, globals);
      if (name === '@/lib/research/errors') return stubs['@/lib/research/service']?.ResearchError ? { ResearchError: stubs['@/lib/research/service'].ResearchError } : loadTs('../lib/research/errors.ts', stubs, globals);
      // Pure research modules, loaded with the caller's stubs.
      const pure = name.match(/^@\/lib\/research\/(tasks|task-results|settings|i18n|scores|filters)$/);
      if (pure) return loadTs(`../lib/research/${pure[1]}.ts`, stubs, globals);
      return require(name);
    },
  });
  return loaded.exports;
}

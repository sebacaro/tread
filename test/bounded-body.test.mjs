// Request bodies are read with a limit that holds before the body is in memory, whether or not
// the client declared a Content-Length (lib/bounded-body.ts).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import test from 'node:test';
import { loadTs } from './load-ts.mjs';

const bounded = loadTs('../lib/bounded-body.ts');

/** A chunked body of count chunks of size bytes; pulled counts the chunks the server asked for. */
function streamed(count, size, type) {
  const state = { pulled: 0, cancelled: false };
  const body = new ReadableStream({
    pull(controller) {
      if (state.pulled === count) return controller.close();
      state.pulled++;
      controller.enqueue(new Uint8Array(size).fill(0x61));
    },
    cancel() { state.cancelled = true; },
  }, { highWaterMark: 0 });
  const headers = type ? { 'content-type': type } : {};
  return { state, request: new Request('http://local/upload', { method: 'POST', body, duplex: 'half', headers }) };
}

test('a body without Content-Length is cut as soon as it passes the limit', async () => {
  const { state, request } = streamed(1000, 1024);
  assert.equal(request.headers.get('content-length'), null);
  await assert.rejects(bounded.readBoundedBytes(request, 3 * 1024), (error) => error instanceof bounded.BodyTooLarge);
  assert.ok(state.pulled <= 5, `read ${state.pulled} KiB of a 1000 KiB body`);
  assert.equal(state.cancelled, true);
  const small = streamed(3, 1024);
  assert.equal((await bounded.readBoundedBytes(small.request, 3 * 1024)).length, 3 * 1024);
});

test('a declared Content-Length over the limit is refused unread', async () => {
  let read = false;
  const body = new ReadableStream({ pull() { read = true; } });
  const request = new Request('http://local/upload', { method: 'POST', body, duplex: 'half', headers: { 'content-length': '999999' } });
  await assert.rejects(bounded.readBoundedBytes(request, 1000), (error) => error instanceof bounded.BodyTooLarge);
  assert.equal(read, false);
});

test('a form within the limit parses; one past it never reaches the multipart parser', async () => {
  const form = new FormData();
  form.append('image', new File([new Uint8Array(10)], 'x.png', { type: 'image/png' }));
  const ok = new Request('http://local/upload', { method: 'POST', body: form });
  const parsed = await bounded.readBoundedForm(ok, 64 * 1024);
  assert.equal(parsed.get('image').size, 10);
  const { state, request } = streamed(100_000, 1024, 'multipart/form-data; boundary=x');
  await assert.rejects(bounded.readBoundedForm(request, 64 * 1024), (error) => error instanceof bounded.BodyTooLarge);
  assert.ok(state.pulled <= 66);
});

const multipart = (count) => streamed(count, 64 * 1024, 'multipart/form-data; boundary=x');

test('the screenshot route answers 413 to an oversized chunked upload after reading only the limit', async () => {
  const route = loadTs('../app/api/projects/[id]/screenshot/route.ts', {
    '@/lib/access': { apiAccess: async () => ({ id: 'editor' }) },
    '@/lib/projects': { getProjectById: async (id) => ({ id }), updateProjectScreenshot: async () => assert.fail('nothing stored'), upsertScreenScreenshot: async () => assert.fail('nothing stored') },
  });
  const storage = loadTs('../lib/storage.ts');
  const { state, request } = multipart(10_000);
  const response = await route.POST(request, { params: Promise.resolve({ id: 'p' }) });
  assert.equal(response.status, 413);
  assert.match((await response.json()).error, /4\.5 MB or smaller/);
  assert.ok(state.pulled * 64 * 1024 <= storage.MAX_SCREENSHOT_BYTES + 2 * 64 * 1024, `pulled ${state.pulled} chunks`);
});

test('the research image route answers 413 the same way', async () => {
  const errors = loadTs('../lib/research/errors.ts');
  const route = loadTs('../app/api/research/studies/[id]/images/route.ts', {
    '@/lib/research/http': { requireRole: async () => {}, researchResponse: (error) => Response.json({ error: error.message }, { status: error.status ?? 500 }) },
    '@/lib/research/images': { MAX_IMAGE_BYTES: 1024 * 1024, saveImage: async () => assert.fail('nothing stored') },
    '@/lib/research/service': { getStudy: async () => ({}), ResearchError: errors.ResearchError },
  });
  const { state, request } = multipart(10_000);
  const response = await route.POST(request, { params: Promise.resolve({ id: '00000000-0000-4000-8000-000000000000' }) });
  assert.equal(response.status, 413);
  assert.equal((await response.json()).error, 'image_too_large');
  assert.ok(state.pulled <= 18, `pulled ${state.pulled} chunks`);
});

test('a JSON body over the limit is a 413 without Content-Length too', async () => {
  const { readJsonBody, MAX_BODY_BYTES } = loadTs('../lib/read-json.ts', { '@/lib/research/errors': loadTs('../lib/research/errors.ts') });
  const { state, request } = streamed(1000, 1024, 'application/json');
  const response = await readJsonBody(request);
  assert.ok(response instanceof Response);
  assert.equal(response.status, 413);
  assert.ok(state.pulled * 1024 <= MAX_BODY_BYTES + 1024);
});

test('no route or library reads a request body except through the bounded readers', () => {
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = `${dir}/${name}`;
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.tsx?$/.test(name)) files.push(path);
    }
  };
  for (const dir of ['app', 'lib']) walk(new URL(`../${dir}`, import.meta.url).pathname);
  const offenders = files.filter((path) => !path.endsWith('/lib/bounded-body.ts'))
    .filter((path) => /\b(request|req)\.(json|formData|arrayBuffer|text|blob)\(\)|\b(request|req)\.body\b/.test(readFileSync(path, 'utf8')));
  assert.deepEqual(offenders, []);
});

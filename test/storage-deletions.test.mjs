// The error a reference to a deleted file raises (db/migrations/0031) is recognized through the
// driver's wrapping, and a study route answers it as a conflict the dashboard can explain.
import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTs } from './load-ts.mjs';

const deletions = loadTs('../lib/storage-deletions.ts', { '@/lib/db': { db: {} } });

test('a reference to a deleted file is recognized however the driver wraps it', () => {
  const cause = Object.assign(new Error('storage_file_deleted'), { code: 'TR001' });
  assert.equal(deletions.isDeletedFileError(new Error('query failed', { cause })), true);
  assert.equal(deletions.isDeletedFileError(Object.assign(new Error('failed'), { code: 'TR001' })), true);
  assert.equal(deletions.isDeletedFileError(new Error('duplicate key', { cause: Object.assign(new Error('x'), { code: '23505' }) })), false);
  assert.equal(deletions.isDeletedFileError('storage_file_deleted'), false);
});

test('a study that names a deleted image is answered 409 image_deleted, with a Spanish text', async () => {
  class ResearchError extends Error { constructor(message, status) { super(message); this.status = status; } }
  const http = loadTs('../lib/research/http.ts', {
    '@/lib/research/service': { ResearchError },
    '@/lib/storage-deletions': deletions,
    '@/lib/read-json': {}, '@/lib/access': {}, '@/lib/api-tokens': {}, '@/lib/ratelimit': {}, '@/lib/client-ip': {}, '@/lib/roles': {},
  }, { console: { error() {} } });
  const response = http.researchResponse(new Error('query failed', { cause: Object.assign(new Error('storage_file_deleted'), { code: 'TR001' }) }));
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: 'image_deleted' });
  // The dashboard's request helper shows the Spanish text for it.
  const fetch = async () => Response.json({ error: 'image_deleted' }, { status: 409 });
  const shared = loadTs('../components/research/shared.ts', {}, { fetch, FormData });
  await assert.rejects(shared.api('/api/research/studies/x/settings', 'PUT', {}), { message: 'Esa imagen se borró. Súbela de nuevo.' });
});

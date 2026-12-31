import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { loadTs } from './load-ts.mjs';

const project = { ingestToken: 'participant-token', status: 'active', prototypeUrl: 'https://prototype.example/task?existing=1#screen' };

async function destination(returnTo, researchUrl = 'https://research.example:8443/base') {
  let destination;
  const page = loadTs('../app/share/[slug]/page.tsx', {
    'next/headers': { headers: async () => new Headers() },
    '@/lib/projects': { getProjectBySlug: async () => project },
    'next/navigation': { redirect: (value) => { destination = value; }, notFound: () => assert.fail('valid participant link') },
  }, { process: { env: researchUrl === null ? {} : { PARTICIPANT_RETURN_URL: researchUrl } } });
  await page.default({ params: Promise.resolve({ slug: 'study' }), searchParams: Promise.resolve({ pt: project.ingestToken, ref: 'participant-1', return_to: returnTo }) });
  return new URL(destination);
}

test('share forwards a valid HTTP(S) return_to only for the configured exact origin', async () => {
  for (const [returnTo, researchUrl] of [
    ['https://research.example:8443/complete?run=1#result', 'https://research.example:8443/base'],
    ['https://RESEARCH.example:443/complete', 'https://research.example/base'],
    ['http://localhost:8000/complete', 'http://localhost:8000'],
  ]) {
    const target = await destination(returnTo, researchUrl);
    assert.equal(target.searchParams.get('return_to'), new URL(returnTo).toString());
    assert.equal(target.searchParams.get('ref'), 'participant-1');
    assert.equal(target.searchParams.get('existing'), '1');
    assert.equal(target.hash, '#screen');
  }
});

test('share silently ignores malformed, repeated, non-HTTP or foreign-origin return URLs', async () => {
  for (const returnTo of [
    undefined, '', '/relative', '//research.example:8443/path', 'not a URL', ['https://research.example:8443/complete'],
    'javascript:alert(1)', 'data:text/html,hello', 'ftp://research.example:8443/complete',
    'https://evil.example/complete', 'https://research.example.evil/complete',
    'https://research.example:8443@evil.example/complete', 'http://research.example:8443/complete',
    'https://research.example:9443/complete', 'https://sub.research.example:8443/complete',
    // The right origin, but with credentials that would travel to the return page.
    'https://user:secret@research.example:8443/complete', 'https://:secret@research.example:8443/complete',
  ]) {
    const target = await destination(returnTo);
    assert.equal(target.searchParams.has('return_to'), false);
    assert.equal(target.searchParams.get('ref'), 'participant-1');
    assert.equal(target.origin, 'https://prototype.example');
  }
});

test('share keeps its normal redirect when PARTICIPANT_RETURN_URL is missing or invalid', async () => {
  for (const researchUrl of [undefined, '', 'not a URL']) {
    const target = await destination('https://research.example:8443/complete', researchUrl === undefined ? null : researchUrl);
    assert.equal(target.searchParams.has('return_to'), false);
    assert.equal(target.searchParams.get('ref'), 'participant-1');
  }
});

test('share sends nobody to a stored prototype address that breaks the rule, and the session answer gives the return origin', async () => {
  for (const prototypeUrl of ['https://user:secret@prototype.example/', 'javascript:alert(1)', 'ftp://prototype.example/', 'not a URL']) {
    let redirected = null;
    const page = loadTs('../app/share/[slug]/page.tsx', {
      'next/headers': { headers: async () => new Headers() },
      '@/lib/projects': { getProjectBySlug: async () => ({ ...project, prototypeUrl }) },
      'next/navigation': { redirect: (value) => { redirected = value; }, notFound: () => assert.fail('valid participant link') },
    }, { process: { env: {} } });
    const element = await page.default({ params: Promise.resolve({ slug: 'study' }), searchParams: Promise.resolve({ pt: project.ingestToken }) });
    assert.equal(redirected, null, prototypeUrl);
    assert.equal(element.props.title, 'Prototipo no configurado');
  }
  const { returnOrigin, allowedReturn } = loadTs('../lib/participant-return.ts');
  assert.equal(returnOrigin({ PARTICIPANT_RETURN_URL: 'https://research.example:8443/base' }), 'https://research.example:8443');
  for (const value of [undefined, '', 'not a URL', 'ftp://research.example', 'https://user:pw@research.example']) assert.equal(returnOrigin({ PARTICIPANT_RETURN_URL: value }), null);
  assert.equal(allowedReturn('https://research.example/done', {}), null);
  const route = readFileSync(new URL('../app/api/sessions/route.ts', import.meta.url), 'utf8');
  assert.match(route, /returnOrigin: returnOrigin\(\)/);
});

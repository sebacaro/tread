import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadTs } from './load-ts.mjs';

const states = (login, second) => {
  let call = 0;
  return { ...React, useActionState: () => [[login, second][call++ % 2], '/action', false] };
};
const loginForm = (login, second) => loadTs('../app/login/login-form.tsx', {
  react: states(login, second), 'next/image': { default: () => null },
  './actions': { loginAction() {}, mfaLoginAction() {}, googleLoginAction() {} },
}).default;

test('the login form asks for a code only after the password step returned a challenge', () => {
  const password = renderToStaticMarkup(React.createElement(loginForm(undefined, undefined)));
  assert.match(password, /name="password"/);
  assert.doesNotMatch(password, /name="code"|name="challenge"/);

  const code = renderToStaticMarkup(React.createElement(loginForm({ challenge: 'v1.token.mac' }, undefined)));
  assert.match(code, /<input type="hidden" name="challenge" value="v1\.token\.mac"/);
  assert.match(code, /name="code"[^>]*autoComplete="one-time-code"|autoComplete="one-time-code"[^>]*name="code"/i);
  assert.doesNotMatch(code, /name="password"|name="email"|Continuar con Google/, 'the password form is gone while a code is pending');
  assert.doesNotMatch(code, /role="alert"/);

  const failed = renderToStaticMarkup(React.createElement(loginForm({ challenge: 'a.b.c' }, { challenge: 'a.b.c', error: 'Código incorrecto o vencido.' })));
  assert.match(failed, /role="alert"[^>]*>Código incorrecto o vencido\./);
  assert.match(failed, /value="a\.b\.c"/);
});

test('the enrollment form shows recovery codes once, with a warning, after activation', () => {
  const { EnrollForm } = loadTs('../app/(dashboard)/admin/security/enroll-form.tsx', {
    react: { ...React, useActionState: () => [{ recoveryCodes: ['AAAA-BBBB-CCCC-DDDD', 'EEEE-FFFF-GGGG-HHHH'] }, '/action', false] },
    'next/navigation': { useRouter: () => ({ refresh() {} }) }, './actions': { confirmEnrollmentAction() {} },
  });
  const html = renderToStaticMarkup(React.createElement(EnrollForm, { qr: null, secret: 'ABCDEFGH' }));
  assert.match(html, /AAAA-BBBB-CCCC-DDDD/);
  assert.match(html, /no se vuelven a mostrar/);
  assert.match(html, /se cierra esta sesión[\s\S]*Google deja de servir/);
  assert.doesNotMatch(html, /ABCD EFGH/, 'the key is not repeated once enrolled');
});

test('before activation the form shows the QR, the key in groups and a code field', () => {
  const { EnrollForm } = loadTs('../app/(dashboard)/admin/security/enroll-form.tsx', {
    react: { ...React, useActionState: () => [{ error: 'Código incorrecto o vencido.' }, '/action', false] },
    'next/navigation': { useRouter: () => ({ refresh() {} }) }, './actions': { confirmEnrollmentAction() {} },
  });
  const html = renderToStaticMarkup(React.createElement(EnrollForm, { qr: React.createElement('svg', { id: 'qr' }), secret: 'ABCDEFGHIJKLMNOP' }));
  assert.match(html, /<svg id="qr"/);
  assert.match(html, /ABCD EFGH IJKL MNOP/);
  assert.match(html, /name="code"/);
  assert.match(html, /role="alert"[^>]*>Código incorrecto o vencido\./);
});

test('the QR is drawn locally from the otpauth URI, and left out (not faked) when it cannot fit', () => {
  const { QrCode } = loadTs('../app/(dashboard)/admin/security/qr-code.tsx');
  const drawn = renderToStaticMarkup(React.createElement(QrCode, { text: 'otpauth://totp/Tread:a%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Tread' }));
  assert.match(drawn, /<svg[^>]*role="img"[^>]*viewBox="0 0 \d+ \d+"[\s\S]*<path d="M\d+ \d+h\d+v1h-\d+z/);
  assert.doesNotMatch(drawn, /http|href|<image/, 'nothing is fetched from anywhere');
  assert.equal(renderToStaticMarkup(React.createElement(QrCode, { text: 'x'.repeat(400) })), '');
});

test('the security page warns that enrolling stops Google sign-in for the account, before and after', async () => {
  const page = (row) => loadTs('../app/(dashboard)/admin/security/page.tsx', {
    'next/server': { connection: async () => {} },
    '@/lib/mfa/crypto': { loadEncryptionKey() {} },
    '@/lib/page-access': { requirePageRole: async () => ({ id: 'owner-id', email: 'owner@example.com' }) },
    '@/lib/mfa/service': { mfaForcedForOwners: () => false, pendingEnrollment: async () => null },
    '@/lib/mfa/store': { getMfa: async () => row },
    './actions': { disableMfaAction() {}, startEnrollmentAction() {} },
    './enroll-form': { EnrollForm: () => null },
    './qr-code': { QrCode: () => null },
  }).default;
  const render = async (row) => renderToStaticMarkup(await page(row)({ searchParams: Promise.resolve({}) }));
  const before = await render(undefined);
  assert.match(before, /role="note"[^>]*>Al activarla, esta cuenta deja de poder ingresar con Google/);
  assert.match(before, /npm run create-admin/, 'an account added without a password learns how to get one first');
  const after = await render({ enabledAt: new Date('2026-01-01T00:00:00Z'), recoveryHashes: [] });
  assert.match(after, /Mientras esté activa, esta cuenta no puede ingresar con Google/);
  // The rule the warning describes.
  const auth = (await import('node:fs')).readFileSync(new URL('../auth.ts', import.meta.url), 'utf8');
  assert.match(auth, /if \(await isMfaEnabled\(admin\.id\)\) return '\/login\?error=GoogleMfaRequired';/);
});

'use server';

import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { auth } from '@/auth';
import { loadEncryptionKey } from '@/lib/mfa/crypto';
import { allowMfaIp, allowMfaUser, clientIp } from '@/lib/mfa/limits';
import { beginEnrollment, confirmEnrollment, disableMfa, isMfaEnabled, verifySecondFactor } from '@/lib/mfa/service';

export type EnrollState = { error?: string; recoveryCodes?: string[] };

// One message for any reason a code is refused: wrong, reused, expired, or out of attempts.
const CODE_ERROR = 'Código incorrecto o vencido.';

async function requireOwner() {
  const session = await auth();
  if (!session?.user) redirect('/login');
  if (session.user.role !== 'owner') redirect('/');
  return session.user;
}

/** Same budgets as the login second step: per address first, then per account. Fail closed. */
async function withinLimits(adminId: string) {
  return (await allowMfaIp(clientIp(await headers()))) && (await allowMfaUser(adminId));
}

/** A current code (or a recovery code) from the person who already has MFA. Spent on success. */
async function proveCurrentFactor(adminId: string, formData: FormData) {
  const code = formData.get('code');
  if (typeof code !== 'string' || code.length > 64 || !(await withinLimits(adminId))) return false;
  try {
    return await verifySecondFactor(adminId, code);
  } catch {
    return false;
  }
}

function requireKey() {
  try {
    loadEncryptionKey();
  } catch {
    redirect('/admin/security?error=config');
  }
}

/** Starts an enrollment, or a re-enrollment: that one needs a current code, and the old factor stays active until the new one is confirmed. */
export async function startEnrollmentAction(formData: FormData) {
  const owner = await requireOwner();
  requireKey();
  if (await isMfaEnabled(owner.id) && !await proveCurrentFactor(owner.id, formData)) redirect('/admin/security?error=code');
  await beginEnrollment(owner.id);
  redirect('/admin/security');
}

export async function disableMfaAction(formData: FormData) {
  const owner = await requireOwner();
  if (!await isMfaEnabled(owner.id)) redirect('/admin/security');
  if (!await proveCurrentFactor(owner.id, formData)) redirect('/admin/security?error=code');
  await disableMfa(owner.id);
  redirect('/admin/security?success=disabled');
}

/** First code of the new secret. Returns the recovery codes, shown once; the page is not refreshed here so they stay on screen. */
export async function confirmEnrollmentAction(_prev: EnrollState | undefined, formData: FormData): Promise<EnrollState> {
  const owner = await requireOwner();
  const code = formData.get('code');
  if (typeof code !== 'string' || code.length > 64 || !(await withinLimits(owner.id))) return { error: CODE_ERROR };
  try {
    const recoveryCodes = await confirmEnrollment(owner.id, code);
    return recoveryCodes ? { recoveryCodes } : { error: CODE_ERROR };
  } catch {
    return { error: CODE_ERROR };
  }
}

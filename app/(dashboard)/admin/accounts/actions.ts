'use server';

import { and, eq, sql } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { auth } from '@/auth';
import { admins } from '@/db/schema';
import { db } from '@/lib/db';
import { revokeTokensOf } from '@/lib/api-tokens';
import { ROLES } from '@/lib/roles';
import { isGuestEmail } from '@/lib/demo';

async function requireOwner() {
  const session = await auth();
  if (!session?.user) redirect('/login');
  if (session.user.role !== 'owner') redirect('/');
  return session.user;
}

const isLastOwner = (error: unknown) => {
  for (let cause = error as { message?: string; cause?: unknown } | undefined; cause; cause = cause.cause as typeof cause) {
    if (cause.message === 'last_owner') return true;
  }
  return false;
};

export async function addAdminAction(formData: FormData) {
  await requireOwner();
  const email = z.string().trim().toLowerCase().max(254).pipe(z.email()).safeParse(formData.get('email'));
  const role = z.enum(ROLES).safeParse(formData.get('role'));
  if (!email.success || !role.success || isGuestEmail(email.data)) redirect('/admin/accounts?error=invalid');

  // Drizzle's conflict builder only accepts columns, not expression indexes.
  const result = await db.execute(sql`
    insert into app.admins (email, password_hash, role, is_active)
    values (${email.data}, '', ${role.data}, true)
    on conflict (lower(btrim(email))) do update set is_active = true, role = excluded.role
    where app.admins.is_active = false
    returning id
  `);
  if (!result.rows.length) redirect('/admin/accounts?error=duplicate');
  revalidatePath('/admin/accounts');
  redirect('/admin/accounts?success=added');
}

export async function updateAdminAction(formData: FormData) {
  const owner = await requireOwner();
  const input = z.object({ id: z.uuid().toLowerCase(), operation: z.enum([...ROLES, 'remove']) })
    .safeParse({ id: formData.get('id'), operation: formData.get('operation') });
  if (!input.success) redirect('/admin/accounts?error=invalid');
  const { id, operation } = input.data;
  if (id === owner.id) redirect('/admin/accounts?error=self');
  const [target] = await db.select({ email: admins.email }).from(admins).where(eq(admins.id, id)).limit(1);
  if (target && isGuestEmail(target.email)) redirect('/admin/accounts?error=invalid');

  // The database refuses to leave the team without an owner, also when two owners act at once.
  const rows = await db.update(admins)
    .set(operation === 'remove' ? { isActive: false } : { role: operation })
    .where(and(eq(admins.id, id), eq(admins.isActive, true)))
    .returning({ id: admins.id })
    .catch((error: unknown) => {
      if (isLastOwner(error)) return null;
      throw error;
    });
  if (!rows) redirect('/admin/accounts?error=last_owner');
  if (!rows.length) redirect('/admin/accounts?error=missing');
  if (operation === 'remove') await revokeTokensOf(id);
  revalidatePath('/admin/accounts');
  redirect('/admin/accounts?success=updated');
}

// Every admin route asks here who is calling before it reads or writes anything.
import { auth } from '@/auth';
import { isGuestEmail, mayReadProject, mayReadStudy } from '@/lib/demo';
import { can, normalizeRole, type Role } from '@/lib/roles';

/** guest: the demo account, which reads only the seeded demo rows and never writes. */
export type Access = { id: string; role: Role; guest?: boolean; email?: string };

export async function currentAccess(): Promise<Access | null> {
  const user = (await auth())?.user;
  if (!user?.id) return null;
  const guest = isGuestEmail(user.email);
  // The guest is a viewer whatever the stored role says.
  return { id: user.id, role: guest ? 'viewer' : normalizeRole(user.role), guest, email: user.email ?? undefined };
}

/** For the dashboard API: the caller, or the response that turns them away. */
export async function apiAccess(needed: Role): Promise<Access | Response> {
  const access = await currentAccess();
  if (!access) return Response.json({ error: 'unauthorized' }, { status: 401 });
  if (!can(access.role, needed)) return Response.json({ error: 'forbidden' }, { status: 403 });
  return access;
}

const notFound = () => Response.json({ error: 'not found' }, { status: 404 });

/** Null when the caller may read this project; otherwise the 404 a guest gets for anything outside the demo. */
export function projectOutOfScope(access: Access, projectId: string): Response | null {
  return mayReadProject(access, projectId) ? null : notFound();
}

export function studyOutOfScope(access: Access, studyId: string): Response | null {
  return mayReadStudy(access, studyId) ? null : notFound();
}

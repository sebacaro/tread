import { notFound, redirect } from 'next/navigation';
import { currentAccess, type Access } from '@/lib/access';
import { mayReadProject, mayReadStudy } from '@/lib/demo';
import { can, type Role } from '@/lib/roles';

// The layout also redirects, but a page renders independently of it: check where the data is read.
export async function requirePageRole(needed: Role, otherwise = '/'): Promise<Access> {
  const access = await currentAccess();
  if (!access) redirect('/login');
  if (!can(access.role, needed)) redirect(otherwise);
  return access;
}

/** A guest gets a 404 for any project or study outside the seeded demo. */
export function requireProjectScope(access: Access, projectId: string) {
  if (!mayReadProject(access, projectId)) notFound();
}

export function requireStudyScope(access: Access, studyId: string) {
  if (!mayReadStudy(access, studyId)) notFound();
}

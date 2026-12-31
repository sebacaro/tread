// Who may do what. Pure, so server and client share it; the server is what enforces it.
export const ROLES = ['viewer', 'editor', 'owner'] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = { owner: 'Propietario', editor: 'Editor', viewer: 'Lector' };

/**
 * 'member' predates roles and could do everything but manage accounts, which is an editor.
 * Anything unknown can only read.
 */
export function normalizeRole(value: unknown): Role {
  if (value === 'member') return 'editor';
  return ROLES.find((role) => role === value) ?? 'viewer';
}

export const can = (role: Role, needed: Role) => ROLES.indexOf(role) >= ROLES.indexOf(needed);
export const canEdit = (role: Role) => can(role, 'editor');
/** The weaker of two roles: what a token keeps after its creator changes role. */
export const lower = (a: Role, b: Role): Role => can(a, b) ? b : a;

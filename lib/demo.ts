// Guest demo stays off unless the operator sets the server flag.
// The public flag only shows the login button; sign-in requires both.
export const GUEST_EMAIL = 'guest@example.com';

// Fixed rows written by npm run db:seed:demo. A guest reads these and nothing else.
export const DEMO_GUEST_ID = '11111111-1111-4111-8111-111111111111';
export const DEMO_NORTHWIND_STUDY_ID = '22222222-2222-4222-8222-222222222222';
export const DEMO_KORA_STUDY_ID = '33333333-3333-4333-8333-333333333333';
export const DEMO_PROJECT_ID = '44444444-4444-4444-8444-444444444444';
export const DEMO_PROJECT_SLUG = 'kora-cafe-demo';
export const DEMO_NORTHWIND_SLUG = 'a1a1a1a1a1a1a1a1a1a1a1a1';
export const DEMO_KORA_SLUG = 'b2b2b2b2b2b2b2b2b2b2b2b2';
export const DEMO_REPORT_TOKEN = 'northwindDemoReportToken0000000000000000001';

export const DEMO_PROJECT_IDS: readonly string[] = [DEMO_PROJECT_ID];

/**
 * The public values the demo reserves, each bound to the seeded row it was made for. A restored or
 * imported row that holds one of them under another id is never reached through it, whether or
 * not the demo is on.
 */
const RESERVED = new Map<string, string>([
  [`report:${DEMO_REPORT_TOKEN}`, DEMO_NORTHWIND_STUDY_ID],
  [`study:${DEMO_NORTHWIND_SLUG}`, DEMO_NORTHWIND_STUDY_ID],
  [`study:${DEMO_KORA_SLUG}`, DEMO_KORA_STUDY_ID],
  [`project:${DEMO_PROJECT_SLUG}`, DEMO_PROJECT_ID],
  [`account:${GUEST_EMAIL}`, DEMO_GUEST_ID],
]);
export type ReservedKind = 'report' | 'study' | 'project' | 'account';
const reservedKey = (kind: ReservedKind, value: string) => `${kind}:${kind === 'account' ? value.trim().toLowerCase() : value}`;
/** The seeded row a reserved value belongs to, or null when the value is not reserved. */
export const reservedOwner = (kind: ReservedKind, value: string) => RESERVED.get(reservedKey(kind, value)) ?? null;
/** False when the value is reserved for another row: a report token, a study or project slug, the guest's email. */
export function boundToSeed(kind: ReservedKind, value: string | null | undefined, id: string | null | undefined) {
  if (typeof value !== 'string') return true;
  const owner = reservedOwner(kind, value);
  return owner === null || owner === id;
}
export const DEMO_STUDY_IDS: readonly string[] = [DEMO_NORTHWIND_STUDY_ID, DEMO_KORA_STUDY_ID];

type Env = Record<string, string | undefined>;

export function demoMode(env: Env = process.env) {
  return env.DEMO_MODE === 'true';
}

export function demoGuestEnabled(env: Env = process.env) {
  return demoMode(env) && env.NEXT_PUBLIC_DEMO_MODE === 'true';
}

export function isGuestEmail(email: string | null | undefined) {
  return typeof email === 'string' && email.trim().toLowerCase() === GUEST_EMAIL;
}

export const isDemoProject = (id: string | null | undefined) => typeof id === 'string' && DEMO_PROJECT_IDS.includes(id);
export const isDemoStudy = (id: string | null | undefined) => typeof id === 'string' && DEMO_STUDY_IDS.includes(id);

/**
 * Public demo links (/demo/kora, the demo studies, the demo report and the demo project's
 * tracker token) are served only while both demo flags are on.
 */
export const demoProjectServed = (id: string | null | undefined, env: Env = process.env) => !isDemoProject(id) || demoGuestEnabled(env);
export const demoStudyServed = (id: string | null | undefined, env: Env = process.env) => !isDemoStudy(id) || demoGuestEnabled(env);

type Caller = { guest?: boolean } | null | undefined;

/** The project ids a caller may read, or null for every project. */
export const projectScope = (caller: Caller) => caller?.guest ? DEMO_PROJECT_IDS : null;
/** The study ids a caller may read, or null for every study. */
export const studyScope = (caller: Caller) => caller?.guest ? DEMO_STUDY_IDS : null;
export const mayReadProject = (caller: Caller, id: string) => !caller?.guest || isDemoProject(id);
export const mayReadStudy = (caller: Caller, id: string) => !caller?.guest || isDemoStudy(id);

/** Editable fields of the seeded project. Its prototype is always on this origin. */
export const demoProject = {
  id: DEMO_PROJECT_ID, slug: DEMO_PROJECT_SLUG, name: 'Kora Cafe', createdBy: DEMO_GUEST_ID,
  status: 'active' as const, studyType: 'task' as const, integration: 'vercel', allowedOrigin: null,
  prototypeUrl: '/demo/kora', screenshotUrl: null, taskProtocol: null, screenCatalog: ['home', 'menu', 'pago'],
  hotspotCatalog: [], replayEnabled: false, replaySampleRate: '1.000', replayRetentionDays: 14,
  replayMasking: { maskAllInputs: true as const, maskTextSelector: null, blockSelector: null },
  replayStorageCapMb: 50, replayBytesUsed: 0,
};

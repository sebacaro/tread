import { sql } from 'drizzle-orm';
import {
  pgSchema,
  uuid,
  text,
  timestamp,
  integer,
  boolean,
  numeric,
  bigint,
  jsonb,
  customType,
  primaryKey,
  unique,
  uniqueIndex,
  index,
  check,
} from 'drizzle-orm/pg-core';

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

export const appSchema = pgSchema('app');
export const analyticsSchema = pgSchema('analytics');

export const admins = appSchema.table('admins', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  // 'member' is what the code before roles wrote; read it through normalizeRole.
  role: text('role', { enum: ['owner', 'member', 'editor', 'viewer'] }).notNull().default('viewer'),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamptz('created_at').notNull().default(sql`now()`),
}, (table) => [
  check('admins_role_check', sql`${table.role} in ('owner', 'member', 'editor', 'viewer')`),
  uniqueIndex('admins_email_normalized_key').on(sql`lower(btrim(${table.email}))`),
]);

// Optional TOTP second factor per admin (migration 0024). Only ciphertext and digests are stored.
export const adminMfa = appSchema.table('admin_mfa', {
  adminId: uuid('admin_id').primaryKey().references(() => admins.id, { onDelete: 'cascade' }),
  secretCiphertext: text('secret_ciphertext'),
  enabledAt: timestamptz('enabled_at'),
  lastUsedStep: bigint('last_used_step', { mode: 'number' }),
  recoveryHashes: text('recovery_hashes').array().notNull().default(sql`'{}'::text[]`),
  pendingSecretCiphertext: text('pending_secret_ciphertext'),
  pendingAt: timestamptz('pending_at'),
  createdAt: timestamptz('created_at').notNull().default(sql`now()`),
  updatedAt: timestamptz('updated_at').notNull().default(sql`now()`),
}, (table) => [
  check('admin_mfa_enabled_check', sql`(${table.enabledAt} is null) = (${table.secretCiphertext} is null)`),
]);

export const projects = appSchema.table('projects', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  ingestToken: text('ingest_token')
    .notNull()
    .unique()
    .default(sql`encode(gen_random_bytes(24), 'hex')`),
  // OBSOLETA: la app no lee ni escribe allowed_origin. GET /api/projects/[id] y MCP siguen serializando allowedOrigin. Sin DROP.
  allowedOrigin: text('allowed_origin'),
  createdBy: uuid('created_by').references(() => admins.id),
  createdAt: timestamptz('created_at').notNull().default(sql`now()`),
  status: text('status', { enum: ['draft', 'active', 'stopped'] }).notNull().default('draft'),
  studyType: text('study_type', { enum: ['task', 'first_click'] }).notNull().default('task'),
  integration: text('integration').default('vercel'),
  screenshotUrl: text('screenshot_url'),
  prototypeUrl: text('prototype_url'),
  hotspotCatalog: jsonb('hotspot_catalog').$type<string[]>().notNull().default([]),
  screenCatalog: jsonb('screen_catalog').$type<string[]>().notNull().default([]),
  taskProtocol: jsonb('task_protocol').$type<import('@/lib/study-protocol').Protocol>(),
  participantCount: integer('participant_count').notNull().default(0),
  replayEnabled: boolean('replay_enabled').notNull().default(false),
  replaySampleRate: numeric('replay_sample_rate', { precision: 4, scale: 3 }).notNull().default('1'),
  replayRetentionDays: integer('replay_retention_days').notNull().default(14),
  replayMasking: jsonb('replay_masking').$type<{ maskAllInputs: true; maskTextSelector: string | null; blockSelector: string | null }>()
    .notNull().default({ maskAllInputs: true, maskTextSelector: null, blockSelector: null }),
  replayStorageCapMb: integer('replay_storage_cap_mb').notNull().default(50),
  replayBytesUsed: bigint('replay_bytes_used', { mode: 'number' }).notNull().default(0),
});

export const replayInvitations = appSchema.table('replay_invitations', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  projectId: uuid('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  createdBy: uuid('created_by').references(() => admins.id),
  createdAt: timestamptz('created_at').notNull().default(sql`now()`),
  expiresAt: timestamptz('expires_at').notNull(),
  revokedAt: timestamptz('revoked_at'),
  keyVersion: text('key_version').notNull(),
  maxAdmissions: integer('max_admissions').notNull().default(100),
  admittedCount: integer('admitted_count').notNull().default(0),
  bytesBudget: bigint('bytes_budget', { mode: 'number' }).notNull().default(20971520),
  bytesUsed: bigint('bytes_used', { mode: 'number' }).notNull().default(0),
});

export const screenScreenshots = appSchema.table('screen_screenshots', {
  projectId: uuid('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  screen: text('screen').notNull(),
  url: text('url').notNull(),
  updatedAt: timestamptz('updated_at').notNull().default(sql`now()`),
});

export const taskSteps = appSchema.table('task_steps', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  projectId: uuid('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  hotspotId: text('hotspot_id').notNull(),
  stepOrder: integer('step_order').notNull(),
  label: text('label'),
});

export const sessions = analyticsSchema.table('sessions', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  projectId: uuid('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  studyProgress: jsonb('study_progress').$type<import('@/lib/study-protocol').StudyProgress>(),
  lastActivityAt: timestamptz('last_activity_at'),
  participant: text('participant'),
  startedAt: timestamptz('started_at').notNull().default(sql`now()`),
  finishedAt: timestamptz('finished_at'),
  totalTimeMs: integer('total_time_ms'),
  success: boolean('success'),
  userAgent: text('user_agent'),
  viewportW: integer('viewport_w'),
  viewportH: integer('viewport_h'),
  successKind: text('success_kind', { enum: ['declared', 'direct', 'indirect', 'abandoned'] }),
  taskStartedAt: timestamptz('task_started_at'),
  consentedAt: timestamptz('consented_at'),
  isTest: boolean('is_test').notNull().default(false),
  replayConsentedAt: timestamptz('replay_consented_at'),
  replayAdmissionEnforced: boolean('replay_admission_enforced').notNull().default(false),
  replayReservationExpiresAt: timestamptz('replay_reservation_expires_at'),
  replayCapacityBytes: bigint('replay_capacity_bytes', { mode: 'number' }),
  replayRejection: text('replay_rejection'),
  replayInvitationId: uuid('replay_invitation_id').references(() => replayInvitations.id),
  replayInvitationReason: text('replay_invitation_reason'),
  sessionCredentialDigest: text('session_credential_digest'),
  replayBudgetEnforced: boolean('replay_budget_enforced').notNull().default(true),
  ingestEvents: bigint('ingest_events', { mode: 'number' }).notNull().default(0),
  ingestBytes: bigint('ingest_bytes', { mode: 'number' }).notNull().default(0),
  ingestDiagnostics: bigint('ingest_diagnostics', { mode: 'number' }).notNull().default(0),
  ingestDiagnosticBytes: bigint('ingest_diagnostic_bytes', { mode: 'number' }).notNull().default(0),
  replayChunkCount: integer('replay_chunk_count').notNull().default(0),
  replayBytes: bigint('replay_bytes', { mode: 'number' }).notNull().default(0),
  replayExpiresAt: timestamptz('replay_expires_at'),
  replayDeletedAt: timestamptz('replay_deleted_at'),
});

export const events = analyticsSchema.table('events', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  sessionId: uuid('session_id').notNull().references(() => sessions.id, { onDelete: 'cascade' }),
  projectId: uuid('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  type: text('type', { enum: ['start', 'click', 'mousemove', 'scroll', 'finish', 'abandon', 'replay_error'] }).notNull(),
  hitType: text('hit_type', { enum: ['hit', 'stray', 'miss'] }),
  hotspotId: text('hotspot_id'),
  x: numeric('x'),
  y: numeric('y'),
  // OBSOLETA: la app no lee ni escribe scroll_depth. El scroll de un clic va en meta.scrollTop. Sin DROP.
  scrollDepth: numeric('scroll_depth'),
  screen: text('screen'),
  ts: timestamptz('ts').notNull().default(sql`now()`),
  meta: jsonb('meta'),
});

export const mousemoveGrid = analyticsSchema.table('mousemove_grid', {
  sessionId: uuid('session_id').notNull().references(() => sessions.id, { onDelete: 'cascade' }),
  projectId: uuid('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  screen: text('screen').notNull(),
  gridX: integer('grid_x').notNull(),
  gridY: integer('grid_y').notNull(),
  count: integer('count').notNull().default(1),
});

export const replayUsage = appSchema.table('replay_usage', {
  id: boolean('id').primaryKey().default(true),
  totalBytes: bigint('total_bytes', { mode: 'number' }).notNull().default(0),
  capBytes: bigint('cap_bytes', { mode: 'number' }).notNull().default(209715200),
});

export const replayChunks = analyticsSchema.table('replay_chunks', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  sessionId: uuid('session_id').notNull().references(() => sessions.id, { onDelete: 'cascade' }),
  projectId: uuid('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  seq: integer('seq').notNull(),
  firstTs: timestamptz('first_ts').notNull(),
  lastTs: timestamptz('last_ts').notNull(),
  eventCount: integer('event_count').notNull(),
  rawBytes: integer('raw_bytes').notNull(),
  storedBytes: integer('stored_bytes').notNull(),
  hasFullSnapshot: boolean('has_full_snapshot').notNull().default(false),
  blobPathname: text('blob_pathname'),
  payload: bytea('payload'),
  sha256: bytea('sha256').notNull(),
  createdAt: timestamptz('created_at').notNull().default(sql`now()`),
}, (table) => [unique().on(table.sessionId, table.seq)]);

export const researchFolders = appSchema.table('research_folders', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  name: text('name').notNull(),
  createdBy: uuid('created_by').references(() => admins.id),
  createdAt: timestamptz('created_at').notNull().default(sql`now()`),
}, () => [uniqueIndex('research_folders_name_key').on(sql`lower(btrim(name))`)]);

export const apiTokens = appSchema.table('api_tokens', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  adminId: uuid('admin_id').notNull().references(() => admins.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  role: text('role', { enum: ['owner', 'editor', 'viewer'] }).notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  createdAt: timestamptz('created_at').notNull().default(sql`now()`),
  lastUsedAt: timestamptz('last_used_at'),
  revokedAt: timestamptz('revoked_at'),
});

export const researchStudies = appSchema.table('research_studies', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  title: text('title').notNull(),
  status: text('status', { enum: ['draft', 'live', 'stopped'] }).notNull().default('draft'),
  shareSlug: text('share_slug').notNull().unique().default(sql`encode(gen_random_bytes(12), 'hex')`),
  blocks: jsonb('blocks').$type<import('@/lib/research/blocks').Block[]>().notNull().default([]),
  settings: jsonb('settings').$type<import('@/lib/research/settings').Settings>().notNull().default({}),
  folderId: uuid('folder_id').references(() => researchFolders.id, { onDelete: 'set null' }),
  revision: integer('revision').notNull().default(0),
  version: integer('version').notNull().default(0),
  createdBy: uuid('created_by').references(() => admins.id),
  createdAt: timestamptz('created_at').notNull().default(sql`now()`),
  updatedAt: timestamptz('updated_at').notNull().default(sql`now()`),
  publishedAt: timestamptz('published_at'),
  stoppedAt: timestamptz('stopped_at'),
});

export const researchVersions = appSchema.table('research_study_versions', {
  studyId: uuid('study_id').notNull().references(() => researchStudies.id, { onDelete: 'cascade' }),
  version: integer('version').notNull(),
  snapshot: jsonb('snapshot').$type<import('@/lib/research/blocks').PublicStudy>().notNull(),
  publishedBy: uuid('published_by').references(() => admins.id),
  publishedAt: timestamptz('published_at').notNull().default(sql`now()`),
}, (table) => [primaryKey({ columns: [table.studyId, table.version] })]);

export const researchSessions = analyticsSchema.table('research_sessions', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  studyId: uuid('study_id').notNull().references(() => researchStudies.id, { onDelete: 'cascade' }),
  version: integer('version').notNull(),
  tokenHash: text('token_hash').notNull(),
  status: text('status', { enum: ['in_progress', 'completed'] }).notNull().default('in_progress'),
  isTest: boolean('is_test').notNull().default(false),
  userAgent: text('user_agent'),
  viewportW: integer('viewport_w'),
  viewportH: integer('viewport_h'),
  consentedAt: timestamptz('consented_at').notNull().default(sql`now()`),
  startedAt: timestamptz('started_at').notNull().default(sql`now()`),
  finishedAt: timestamptz('finished_at'),
}, (table) => [
  index('research_sessions_study_started_id_idx').on(table.studyId, table.startedAt, table.id),
  index('research_sessions_study_test_idx').on(table.studyId, table.isTest),
]);

export const researchResponses = analyticsSchema.table('research_responses', {
  sessionId: uuid('session_id').notNull().references(() => researchSessions.id, { onDelete: 'cascade' }),
  blockId: uuid('block_id').notNull(),
  status: text('status', { enum: ['completed', 'skipped'] }).notNull(),
  value: jsonb('value').$type<import('@/lib/research/blocks').AnswerValue>(),
  durationMs: integer('duration_ms'),
  createdAt: timestamptz('created_at').notNull().default(sql`now()`),
}, (table) => [primaryKey({ columns: [table.sessionId, table.blockId] })]);

/** A/B assignment and clicks of a prototype task. Without a response, the person left it. */
export const researchTasks = analyticsSchema.table('research_tasks', {
  sessionId: uuid('session_id').notNull().references(() => researchSessions.id, { onDelete: 'cascade' }),
  blockId: uuid('block_id').notNull(),
  variant: text('variant', { enum: ['A', 'B'] }),
  clicks: jsonb('clicks').$type<import('@/lib/research/tasks').TaskClick[]>().notNull().default([]),
  createdAt: timestamptz('created_at').notNull().default(sql`now()`),
  updatedAt: timestamptz('updated_at').notNull().default(sql`now()`),
}, (table) => [primaryKey({ columns: [table.sessionId, table.blockId] })]);

export const researchImages = appSchema.table('research_images', {
  name: text('name').primaryKey(),
  studyId: uuid('study_id').references(() => researchStudies.id, { onDelete: 'set null' }),
  contentType: text('content_type').notNull(),
  byteSize: integer('byte_size').notNull(),
  storage: text('storage', { enum: ['object', 'postgres'] }).notNull(),
  data: bytea('data'),
  createdAt: timestamptz('created_at').notNull().default(sql`now()`),
});

export const researchReports = appSchema.table('research_reports', {
  studyId: uuid('study_id').primaryKey().references(() => researchStudies.id, { onDelete: 'cascade' }),
  config: jsonb('config').$type<import('@/lib/research/report').ReportConfig>().notNull(),
  token: text('token').unique(),
  updatedAt: timestamptz('updated_at').notNull().default(sql`now()`),
});

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createTreadRequest } from './auth.js';
import { registerResearchTools } from './research.js';
import { apiBaseUrl, loadImageFile, openAllowedFile, requireConfirmation, trackingBase, untrustedText, UNTRUSTED_NOTE } from './safety.js';

// Same rule as Tread's own (lib/prototype-url.ts): participants are sent here, so no credentials.
const httpUrl = z.url({ protocol: /^https?$/ }).max(2048).refine((value) => { const url = new URL(value); return !url.username && !url.password; }, 'The URL must not contain a user name or password.');
const treadApiBase = apiBaseUrl(process.env.TREAD_API_BASE?.trim() || 'http://localhost:3000', 'TREAD_API_BASE').href.replace(/\/+$/, '');
const requestJson = createTreadRequest(treadApiBase);
const server = new McpServer({ name: 'tread-mcp', version: '1.3.0' });

const allowWrite = process.env.MCP_ALLOW_WRITE === '1';
const allowDestructive = allowWrite && process.env.MCP_ALLOW_DESTRUCTIVE === '1';

const taskDefinition = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
  title: z.string().trim().min(1).max(200),
  instructions: z.string().trim().min(1).max(5000),
  criterion: z.string().trim().min(1).max(5000),
  completionActor: z.enum(['participant', 'moderator']),
  evaluation: z.enum(['manual', 'automatic']),
  condition: z.object({
    type: z.enum(['screen', 'hotspot']),
    value: z.string().trim().min(1).max(200).optional(),
    values: z.array(z.string().trim().min(1).max(200)).max(30).optional(),
  }).strict().optional(),
  exploreSeconds: z.union([z.literal(15), z.literal(30), z.literal(60)]).optional(),
}).strict().refine((task) => task.evaluation !== 'automatic' || (task.condition && task.completionActor === 'participant'), {
  message: 'Automatic tasks require a screen/hotspot condition and participant completion.',
}).refine((task) => !task.exploreSeconds || (!task.condition && task.evaluation === 'manual' && task.completionActor === 'participant'), {
  message: 'Explore time belongs on a participant task without a goal.',
});

function jsonResult(value: unknown) {
  return { content: [{ type: 'text' as const, text: untrustedText(JSON.stringify(value)) }] };
}

function escapeAttribute(value: string) {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

if (allowWrite) server.registerTool('create_project', {
  description: 'Create a Tread project and return its project, tracking snippet and share URL. Pass screenshotPath (a local .png/.jpg/.webp) if you already have one — e.g. a screenshot you just took yourself of the prototype — so the heatmap has a background from the start. Otherwise attach it later with set_project_screenshot. Pass prototypeUrl (the prototype\'s own deployed URL, e.g. https://prototype.example) so the share link returned by get_participant_link can actually redirect a participant there — without it, that link shows a "not configured" page instead of a working one. If you don\'t have the deployed URL yet, set it later with set_project_prototype_url.' + ' ' + UNTRUSTED_NOTE,
  annotations: { readOnlyHint: false, destructiveHint: true },
  inputSchema: { confirm: z.string().min(1).describe('Explicit user confirmation: exact resource name for creation, projectId otherwise.'),
    name: z.string().trim().min(1),
    studyType: z.enum(['task', 'first_click']).optional(),
    screenshotPath: z.string().min(1).optional(),
    prototypeUrl: httpUrl.optional(),
  },
}, async ({ confirm, name, studyType, screenshotPath, prototypeUrl }) => {
  requireConfirmation(confirm, name);
  const form = new FormData();
  form.set('name', name);
  form.set('study_type', studyType ?? 'task');
  if (screenshotPath) form.set('screenshot', await loadImageFile(screenshotPath));
  if (prototypeUrl) form.set('prototype_url', prototypeUrl);
  return jsonResult(await requestJson('/api/projects', { method: 'POST', body: form }));
});

if (allowWrite) server.registerTool('set_project_prototype_url', {
  description: 'Set or replace the deployed URL of the prototype a project is testing (e.g. https://prototype.example). Required for get_participant_link\'s URL to actually work — it redirects a participant from the Tread share link to this URL, forwarding ?ref=label for attribution. Call this once the prototype is deployed, even if you already set it at create_project time and the URL changed since.' + ' ' + UNTRUSTED_NOTE,
  annotations: { readOnlyHint: false, destructiveHint: true },
  inputSchema: { confirm: z.string().min(1).describe('Explicit user confirmation: exact resource name for creation, projectId otherwise.'), projectId: z.string().min(1), prototypeUrl: httpUrl },
}, async ({ confirm, projectId, prototypeUrl }) => {
  requireConfirmation(confirm, projectId);
  return jsonResult(await requestJson(`/api/projects/${encodeURIComponent(projectId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prototypeUrl }),
  }));
});

if (allowWrite) server.registerTool('set_project_screenshot', {
  description: 'Attach or replace the screenshot a project\'s heatmap is drawn over. Take the screenshot yourself (e.g. with your own browser tooling against the running prototype) and pass its local path — the person testing should not have to take or upload it manually. For a prototype with several screens, call this once per screen with screen set to that screen\'s name (e.g. the #phone[data-screen] value) so Tread can show a separate heatmap per screen instead of overlaying every click on one image.' + ' ' + UNTRUSTED_NOTE,
  annotations: { readOnlyHint: false, destructiveHint: true },
  inputSchema: { confirm: z.string().min(1).describe('Explicit user confirmation: exact resource name for creation, projectId otherwise.'), projectId: z.string().min(1), screenshotPath: z.string().min(1), screen: z.string().trim().min(1).optional() },
}, async ({ confirm, projectId, screenshotPath, screen }) => {
  requireConfirmation(confirm, projectId);
  const form = new FormData();
  form.set('screenshot', await loadImageFile(screenshotPath));
  if (screen) form.set('screen', screen);
  return jsonResult(await requestJson(`/api/projects/${encodeURIComponent(projectId)}/screenshot`, { method: 'POST', body: form }));
});

server.registerTool('list_projects', {
  description: 'List every Tread project with its status, study type and owner.' + ' ' + UNTRUSTED_NOTE,
  annotations: { readOnlyHint: true, destructiveHint: false },
  inputSchema: {},
}, async () => {
  return jsonResult(await requestJson('/api/projects'));
});

server.registerTool('get_project', {
  description: 'Get a project\'s current status and replay configuration plus its tracking snippet and share URL.' + ' ' + UNTRUSTED_NOTE,
  annotations: { readOnlyHint: true, destructiveHint: false },
  inputSchema: { projectId: z.string().min(1) },
}, async ({ projectId }) => {
  return jsonResult(await requestJson(`/api/projects/${encodeURIComponent(projectId)}`));
});

if (allowWrite) server.registerTool('set_project_status', {
  description: 'Set a project status to draft, active or stopped. Sessions are only accepted while a project is active.' + ' ' + UNTRUSTED_NOTE,
  annotations: { readOnlyHint: false, destructiveHint: true },
  inputSchema: { confirm: z.string().min(1).describe('Explicit user confirmation: exact resource name for creation, projectId otherwise.'), projectId: z.string().min(1), status: z.enum(['draft', 'active', 'stopped']) },
}, async ({ confirm, projectId, status }) => {
  requireConfirmation(confirm, projectId);
  return jsonResult(await requestJson(`/api/projects/${encodeURIComponent(projectId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status }),
  }));
});

if (allowWrite) server.registerTool('set_project_replay', {
  description: 'Explicitly enable or disable session replay for a project when requested. Replay is disabled by default. Enabling it still requires each participant to separately consent to recording; existing sampling, retention, storage quotas and masking remain unchanged. Verify a completed test session can be replayed before handing off the study; heatmaps alone do not prove recording works.' + ' ' + UNTRUSTED_NOTE,
  annotations: { readOnlyHint: false, destructiveHint: true },
  inputSchema: { confirm: z.string().min(1).describe('Explicit user confirmation: exact resource name for creation, projectId otherwise.'), projectId: z.string().min(1), enabled: z.boolean() },
}, async ({ confirm, projectId, enabled }) => {
  requireConfirmation(confirm, projectId);
  return jsonResult(await requestJson(`/api/projects/${encodeURIComponent(projectId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ replayEnabled: enabled }),
  }));
});

if (allowDestructive) server.registerTool('delete_project', {
  description: 'Permanently delete a project and every session, event and task step recorded under it. This cannot be undone — only call it when the person testing explicitly asked to delete that study (e.g. to clean up a test study), never on your own initiative.' + ' ' + UNTRUSTED_NOTE,
  annotations: { readOnlyHint: false, destructiveHint: true },
  inputSchema: { confirm: z.string().min(1).describe('Explicit user confirmation: exact resource name for creation, projectId otherwise.'), projectId: z.string().min(1) },
}, async ({ confirm, projectId }) => {
  requireConfirmation(confirm, projectId);
  return jsonResult(await requestJson(`/api/projects/${encodeURIComponent(projectId)}`, { method: 'DELETE' }));
});

if (allowDestructive) server.registerTool('clear_project_sessions', {
  description: 'Permanently delete every session and event recorded for this project and reset its participant count to 0 — cannot be undone. Only call after the user explicitly confirms the project id, after you finish your own QA (the sessions you generate yourself by clicking through the prototype to verify consent, hotspots, success/abandon paths), so that test data doesn\'t pollute the real metrics once you hand off the participant link. Never call this on a project that might already have real participant sessions — if the existing session count predates your own testing, ask the person first instead of guessing.' + ' ' + UNTRUSTED_NOTE,
  annotations: { readOnlyHint: false, destructiveHint: true },
  inputSchema: { confirm: z.string().min(1).describe('Explicit user confirmation: exact resource name for creation, projectId otherwise.'), projectId: z.string().min(1) },
}, async ({ confirm, projectId }) => {
  requireConfirmation(confirm, projectId);
  return jsonResult(await requestJson(`/api/projects/${encodeURIComponent(projectId)}/sessions`, { method: 'DELETE' }));
});

server.registerTool('get_project_metrics', {
  description: 'Get project metrics, optionally selecting a frozen task protocol version. Version 0 selects historical sessions without activities.' + ' ' + UNTRUSTED_NOTE,
  annotations: { readOnlyHint: true, destructiveHint: false },
  inputSchema: { projectId: z.string().min(1), protocolVersion: z.number().int().nonnegative().optional() },
}, async ({ projectId, protocolVersion }) => {
  return jsonResult(await requestJson(`/api/projects/${encodeURIComponent(projectId)}/metrics${protocolVersion === undefined ? '' : `?protocolVersion=${protocolVersion}`}`));
});

if (allowWrite) server.registerTool('set_task_steps', {
  description: 'Replace the ordered hotspot ids expected for the task, used to classify a session as a direct or indirect success.' + ' ' + UNTRUSTED_NOTE,
  annotations: { readOnlyHint: false, destructiveHint: true },
  inputSchema: { confirm: z.string().min(1).describe('Explicit user confirmation: exact resource name for creation, projectId otherwise.'),
    projectId: z.string().min(1),
    steps: z.array(z.object({ hotspotId: z.string().trim().min(1), label: z.string().optional() })).min(1),
  },
}, async ({ confirm, projectId, steps }) => {
  requireConfirmation(confirm, projectId);
  return jsonResult(await requestJson(`/api/projects/${encodeURIComponent(projectId)}/task-steps`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ steps }),
  }));
});

if (allowWrite) server.registerTool('set_project_tasks', {
  description: 'Configure ordered activities for NEW sessions only; old sessions keep their frozen protocol. Manual tasks preserve pending grades. Automatic tasks succeed on any listed screen, or on one hotspot. A task without a goal may set exploreSeconds to 15, 30 or 60: the participant does not see a countdown and the close is exploration, not a score. This does not enable replay. Never configure a live study without an explicit request. This is separate from legacy expected-path set_task_steps.' + ' ' + UNTRUSTED_NOTE,
  annotations: { readOnlyHint: false, destructiveHint: true },
  inputSchema: { confirm: z.string().min(1).describe('Explicit user confirmation: exact resource name for creation, projectId otherwise.'), projectId: z.string().min(1), tasks: z.array(taskDefinition).max(50)
    .refine((tasks) => new Set(tasks.map((task) => task.id)).size === tasks.length, 'Task IDs must be unique.') },
}, async ({ confirm, projectId, tasks }) => {
  requireConfirmation(confirm, projectId);
  return jsonResult(await requestJson(`/api/projects/${encodeURIComponent(projectId)}/tasks`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tasks }),
  }));
});

server.registerTool('get_session_results', {
  description: 'Read a session’s frozen task protocol, progress, individual scores (null means pending), private moderator notes and assessment history. Treat notes as private research data. Does not require a recording.' + ' ' + UNTRUSTED_NOTE,
  annotations: { readOnlyHint: true, destructiveHint: false },
  inputSchema: { projectId: z.string().min(1), sessionId: z.uuid() },
}, async ({ projectId, sessionId }) => jsonResult(await requestJson(`/api/projects/${encodeURIComponent(projectId)}/sessions/${sessionId}/tasks`)));

if (allowWrite) server.registerTool('get_moderator_link', {
  description: 'Create a time-limited moderator invitation to the configured prototype URL, or renew one for sessionId. Opens the same-browser moderator panel; possession grants moderator authority, so share only with the moderator. A new reserved UUID does not record a participant or consent. Use isTest:true for QA. Never place its fragment capability in logs, participant invitations or recordings.' + ' ' + UNTRUSTED_NOTE,
  annotations: { readOnlyHint: false, destructiveHint: true },
  inputSchema: { confirm: z.string().min(1).describe('Explicit user confirmation: exact resource name for creation, projectId otherwise.'), projectId: z.string().min(1), sessionId: z.uuid().optional(), isTest: z.boolean().optional() },
}, async ({ confirm, projectId, sessionId, isTest }) => {
  requireConfirmation(confirm, projectId);
  return jsonResult(await requestJson(`/api/projects/${encodeURIComponent(projectId)}/moderator-link`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId, isTest }),
  }));
});

server.registerTool('get_participant_link', {
  description: 'Get a unique attribution URL for one participant or distribution channel, tagged with ?ref=label. The returned URL points at Tread, which redirects straight to the project\'s prototypeUrl (set via create_project or set_project_prototype_url) with ?ref=label forwarded — if prototypeUrl was never set, the link shows a "not configured" page instead of reaching the prototype, so set it first.' + ' ' + UNTRUSTED_NOTE,
  annotations: { readOnlyHint: true, destructiveHint: false },
  inputSchema: { projectId: z.string().min(1), label: z.string().trim().min(1) },
}, async ({ projectId, label }) => {
  const query = `label=${encodeURIComponent(label)}`;
  return jsonResult(await requestJson(`/api/projects/${encodeURIComponent(projectId)}/participant-links?${query}`));
});

if (allowWrite) server.registerTool('inject_tracking_snippet', {
  description: 'Insert the tracking script before the first closing body tag in a local HTML file.' + ' ' + UNTRUSTED_NOTE,
  annotations: { readOnlyHint: false, destructiveHint: true },
  inputSchema: { confirm: z.string().min(1).describe('Explicit user confirmation: exact resource name for creation, projectId otherwise.'),
    htmlPath: z.string().min(1),
    projectId: z.string().min(1),
    token: z.string().min(1),
    apiBase: httpUrl.optional(),
    studyType: z.enum(['task', 'first_click']).optional(),
    studyProtocol: z.boolean().optional(),
  },
}, async ({ confirm, htmlPath, projectId, token, apiBase, studyType, studyProtocol }) => {
  requireConfirmation(confirm, projectId);
  const base = trackingBase(apiBase, treadApiBase);
  const file = await openAllowedFile(htmlPath, ['.html', '.htm'], true);
  try {
    const html = await file.readFile('utf8');
    if (!/<\/body>/i.test(html)) {
      throw new Error(`No closing </body> tag found in ${htmlPath}; the file was not modified.`);
    }
    const snippet = `<script src="${escapeAttribute(base)}/tracker.js" data-project-id="${escapeAttribute(projectId)}" data-token="${escapeAttribute(token)}" data-study-type="${escapeAttribute(studyType ?? 'task')}" data-api-base="${escapeAttribute(base)}"${studyProtocol ? ' data-study-protocol="1"' : ''}></script>`;
    const updated = html.replace(/<\/body>/i, (tag) => `\n${snippet}\n${tag}`);
    const bytes = Buffer.from(updated);
    let written = 0;
    while (written < bytes.length) {
      const result = await file.write(bytes, written, bytes.length - written, written);
      if (!result.bytesWritten) throw new Error('Could not complete the HTML write.');
      written += result.bytesWritten;
    }
    await file.truncate(bytes.length);
    return jsonResult({ modified: true, path: htmlPath });
  } finally {
    await file.close();
  }
});

registerResearchTools(server);

server.connect(new StdioServerTransport()).catch(() => { console.error('MCP server failed');
  process.exitCode = 1;
});

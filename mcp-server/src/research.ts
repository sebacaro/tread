import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { apiBaseUrl, requireSecureBase, untrustedText, UNTRUSTED_NOTE } from './safety.js';

export function createResearchRequest(base: string, token: string | undefined) {
  const url = apiBaseUrl(base, 'RESEARCH_API_BASE');
  const apiBase = url.href.replace(/\/+$/, '');
  return async function text(path: string): Promise<string> {
    // Checked here, not at start: the project tools work without a research token.
    if (!token?.trim()) throw new Error('Set RESEARCH_API_TOKEN to a token created in Tread under Investigación → Acceso MCP.');
    requireSecureBase(url, 'RESEARCH_API_BASE', 'the token');
    const response = await fetch(`${apiBase}${path}`, {
      method: 'GET', headers: { Authorization: `Bearer ${token.trim()}` }, redirect: 'error', signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`Research API returned HTTP ${response.status}: ${untrustedText(await response.text())}`);
    return response.text();
  };
}

const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const includeTest = z.boolean().optional().describe('Include QA/test sessions; false by default.');
const studyId = z.uuid().describe('Investigación study UUID from find_study, not a Tread project ID.');
const blockId = z.uuid().describe('Block UUID from get_study_summary.blocks of the same study.');
function query(values: Record<string, string | boolean | undefined>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) params.set(key, typeof value === 'boolean' ? (value ? '1' : '0') : value);
  }
  return params.toString();
}

export function registerResearchTools(
  server: McpServer,
  // Empty counts as unset, as in .env.example.
  base = process.env.RESEARCH_API_BASE?.trim() || process.env.TREAD_API_BASE?.trim() || 'http://localhost:3000',
  token = process.env.RESEARCH_API_TOKEN,
) {
  const api = createResearchRequest(base, token);
  // Forward the text without parsing, so JavaScript cannot round raw numeric values.
  const read = async (path: string) => ({ content: [{ type: 'text' as const, text: untrustedText(await api(path)) }] });
  const results = (id: string, values: Record<string, string | boolean | undefined>) =>
    read(`/api/research/studies/${id}/results?${query(values)}`);

  server.registerTool('find_study', {
    description: 'Search Investigación studies by name; return matching IDs, titles, statuses, participant counts and folders. Never chooses between similar names.' + ' ' + UNTRUSTED_NOTE,
    inputSchema: { query: z.string().trim().min(1) }, annotations,
  }, async ({ query: q }) => read(`/api/research/studies?${query({ q })}`));
  server.registerTool('get_study_summary', {
    description: 'Read participant counts, completion rate, average duration, MAUS and block IDs/types of a study. Excludes test sessions by default.' + ' ' + UNTRUSTED_NOTE,
    inputSchema: { studyId, includeTest }, annotations,
  }, async ({ studyId, includeTest }) => results(studyId, { view: 'summary', includeTest: includeTest ?? false }));
  server.registerTool('get_study_usability', {
    description: 'Read the study MAUS and per-mission usability scores, success rates and penalties. Excludes test sessions by default.' + ' ' + UNTRUSTED_NOTE,
    inputSchema: { studyId, includeTest }, annotations,
  }, async ({ studyId, includeTest }) => results(studyId, { view: 'usability', includeTest: includeTest ?? false }));
  server.registerTool('get_block_results', {
    description: 'Read aggregated results of one block: prototype, A/B, first click, tree test, card sort, ranking, matrix or question.' + ' ' + UNTRUSTED_NOTE,
    inputSchema: { studyId, blockId, includeTest }, annotations,
  }, async ({ studyId, blockId, includeTest }) => results(studyId, { view: 'block', blockId, includeTest: includeTest ?? false }));
  server.registerTool('get_block_paths', {
    description: 'Read the paths people walked through a prototype task, with outcome, participant count, duration and misclick rate. One group per A/B variant.' + ' ' + UNTRUSTED_NOTE,
    inputSchema: { studyId, blockId, includeTest }, annotations,
  }, async ({ studyId, blockId, includeTest }) => results(studyId, { view: 'paths', blockId, includeTest: includeTest ?? false }));
  server.registerTool('get_block_sankey', {
    description: 'Read screen nodes and weighted transitions of a prototype task, including returns, for flow analysis.' + ' ' + UNTRUSTED_NOTE,
    inputSchema: { studyId, blockId, includeTest }, annotations,
  }, async ({ studyId, blockId, includeTest }) => results(studyId, { view: 'sankey', blockId, includeTest: includeTest ?? false }));
  server.registerTool('get_study_responses', {
    description: 'Read one page of up to 50 participants. raw=true includes each answer with its stored value and readable text. Follow next_cursor until null for a complete analysis. Excludes test sessions by default.' + ' ' + UNTRUSTED_NOTE,
    inputSchema: { studyId, raw: z.boolean().optional(), cursor: z.string().regex(/^\d+$/).optional().describe('next_cursor of the previous page.'), includeTest }, annotations,
  }, async ({ studyId, raw, cursor, includeTest }) => results(studyId, { view: 'responses', raw: raw ?? false, cursor, includeTest: includeTest ?? false }));
  server.registerTool('export_study_csv', {
    description: 'Return the full study CSV as text, one row per participant, with formula protection. Excludes test sessions by default.' + ' ' + UNTRUSTED_NOTE,
    inputSchema: { studyId, includeTest }, annotations,
  }, async ({ studyId, includeTest }) => read(`/api/research/studies/${studyId}/export?${query({ format: 'csv', includeTest: includeTest ?? false })}`));
}

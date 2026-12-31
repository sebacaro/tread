import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const reads = ['list_projects', 'get_project', 'get_project_metrics', 'get_session_results', 'get_participant_link',
  'find_study', 'get_study_summary', 'get_study_usability', 'get_block_results', 'get_block_paths', 'get_block_sankey', 'get_study_responses', 'export_study_csv'];
const writes = ['create_project', 'set_project_prototype_url', 'set_project_screenshot', 'set_project_status', 'set_project_replay', 'set_task_steps', 'set_project_tasks', 'get_moderator_link', 'inject_tracking_snippet'];
const destructive = ['delete_project', 'clear_project_sessions'];

for (const [name, env, expected] of [
  ['default', {}, reads],
  ['destructive flag alone', { MCP_ALLOW_DESTRUCTIVE: '1' }, reads],
  ['non-exact opt-in', { MCP_ALLOW_WRITE: 'true', MCP_ALLOW_DESTRUCTIVE: 'true' }, reads],
  ['write enabled', { MCP_ALLOW_WRITE: '1' }, [...reads, ...writes]],
  ['write enabled, destructive non-exact', { MCP_ALLOW_WRITE: '1', MCP_ALLOW_DESTRUCTIVE: 'true' }, [...reads, ...writes]],
  ['both enabled', { MCP_ALLOW_WRITE: '1', MCP_ALLOW_DESTRUCTIVE: '1' }, [...reads, ...writes, ...destructive]],
]) test(`catalog permissions: ${name}`, async () => {
  const client = new Client({ name: 'permissions-test', version: '1' });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath,
      args: [fileURLToPath(new URL('../dist/index.js', import.meta.url))],
      env: { TREAD_API_BASE: 'http://127.0.0.1:1', MCP_ALLOW_WRITE: '', MCP_ALLOW_DESTRUCTIVE: '', ...env }, stderr: 'pipe' }));
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(({ name }) => name).sort(), [...expected].sort());
    assert.equal(client.getServerVersion().version, '1.3.0');
    for (const hidden of [...writes, ...destructive].filter((name) => !expected.includes(name))) {
      const result = await client.callTool({ name: hidden, arguments: { projectId: 'p', confirm: 'p' } });
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, /not found/i, 'tool is absent rather than just rejecting an operation');
    }
  } finally {
    await client.close();
  }
});

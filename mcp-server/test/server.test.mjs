import assert from 'node:assert/strict';
import { png } from './image-fixtures.mjs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('stdio exposes sixteen project tools and eight research readers without requiring credentials', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tread-mcp-'));
  const client = new Client({ name: 'tread-test', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../dist/index.js', import.meta.url))],
    env: { MCP_ALLOW_WRITE: '1', MCP_ALLOW_DESTRUCTIVE: '1', TREAD_API_BASE: 'http://localhost:3000/', MCP_WORKSPACE_ROOT: directory },
    stderr: 'pipe',
  });
  try {
    await client.connect(transport);
    assert.equal(client.getServerVersion().version, '1.3.0');
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(({ name }) => name).sort(), [
      'clear_project_sessions', 'create_project', 'delete_project', 'get_participant_link', 'get_project',
      'get_project_metrics', 'inject_tracking_snippet', 'list_projects', 'set_project_prototype_url',
      'set_project_screenshot', 'set_project_status', 'set_project_replay', 'set_task_steps',
      'set_project_tasks', 'get_session_results', 'get_moderator_link',
      'find_study', 'get_study_summary', 'get_study_usability', 'get_block_results',
      'get_block_paths', 'get_block_sankey', 'get_study_responses', 'export_study_csv',
    ].sort());
    const htmlPath = join(directory, 'prototype.html');
    await writeFile(htmlPath, '<body>Content</BoDy>tail</body>');
    const result = await client.callTool({
      name: 'inject_tracking_snippet',
      arguments: { htmlPath, projectId: 'project"<&', confirm: 'project"<&', token: 'secret' },
    });
    assert.equal(result.isError, undefined);
    assert.deepEqual(JSON.parse(JSON.parse(result.content[0].text).data), { modified: true, path: htmlPath });
    assert.equal(await readFile(htmlPath, 'utf8'), '<body>Content\n<script src="http://localhost:3000/tracker.js" data-project-id="project&quot;&lt;&amp;" data-token="secret" data-study-type="task" data-api-base="http://localhost:3000"></script>\n</BoDy>tail</body>');

    await writeFile(htmlPath, '<html>no closing body</html>');
    const missingBody = await client.callTool({
      name: 'inject_tracking_snippet',
      arguments: { htmlPath, projectId: 'project', confirm: 'project', token: 'secret' },
    });
    assert.equal(missingBody.isError, true);
    assert.match(missingBody.content[0].text, /<\/body>/i);
    assert.equal(await readFile(htmlPath, 'utf8'), '<html>no closing body</html>');

    const missingCredentials = await client.callTool({
      name: 'get_project_metrics', arguments: { projectId: 'project', confirm: 'project' },
    });
    assert.equal(missingCredentials.isError, true);
    assert.match(missingCredentials.content[0].text, /TREAD_ADMIN_EMAIL.*TREAD_ADMIN_PASSWORD/);

    const invalidInput = await client.callTool({
      name: 'create_project', arguments: { name: 'Study', confirm: 'Study', studyType: 'invalid' },
    });
    assert.equal(invalidInput.isError, true);

    const screenshotPath = join(directory, 'screenshot.png');
    await writeFile(screenshotPath, png);

    for (const [name, arguments_] of [
      ['list_projects', {}],
      ['get_project', { projectId: 'project', confirm: 'project' }],
      ['set_project_status', { projectId: 'project', confirm: 'project', status: 'active' }],
      ['set_project_replay', { projectId: 'project', confirm: 'project', enabled: true }],
      ['delete_project', { projectId: 'project', confirm: 'project' }],
      ['set_task_steps', { projectId: 'project', confirm: 'project', steps: [{ hotspotId: 'confirmar' }] }],
      ['get_participant_link', { projectId: 'project', confirm: 'project', label: 'P01' }],
      ['set_project_screenshot', { projectId: 'project', confirm: 'project', screenshotPath }],
      ['create_project', { name: 'Study', confirm: 'Study', screenshotPath }],
    ]) {
      const result = await client.callTool({ name, arguments: arguments_ });
      assert.equal(result.isError, true, name);
      assert.match(result.content[0].text, /TREAD_ADMIN_EMAIL.*TREAD_ADMIN_PASSWORD/, name);
    }

    const invalidStatus = await client.callTool({
      name: 'set_project_status', arguments: { projectId: 'project', confirm: 'project', status: 'invalid' },
    });
    assert.equal(invalidStatus.isError, true);

    const emptySteps = await client.callTool({
      name: 'set_task_steps', arguments: { projectId: 'project', confirm: 'project', steps: [] },
    });
    assert.equal(emptySteps.isError, true);

    const unsupportedFormat = join(directory, 'screenshot.gif');
    await writeFile(unsupportedFormat, Buffer.from([0]));
    const unsupportedExtension = await client.callTool({
      name: 'set_project_screenshot', arguments: { projectId: 'project', confirm: 'project', screenshotPath: unsupportedFormat },
    });
    assert.equal(unsupportedExtension.isError, true);
    assert.match(unsupportedExtension.content[0].text, /png.*jpg.*webp/i);

    const missingFile = await client.callTool({
      name: 'set_project_screenshot',
      arguments: { projectId: 'project', confirm: 'project', screenshotPath: join(directory, 'missing.png') },
    });
    assert.equal(missingFile.isError, true);
  } finally {
    await client.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('task tools send ordered config, private session reads and scoped moderator-link requests', async () => {
  const requests = [];
  const api = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/api/auth/csrf') return response.end(JSON.stringify({ csrfToken: 'csrf' }));
    if (request.url === '/api/auth/callback/credentials') {
      response.writeHead(302, { 'Set-Cookie': 'authjs.session-token=test-session; Path=/; HttpOnly', Location: '/' });
      return response.end();
    }
    let body = '';
    for await (const chunk of request) body += chunk;
    requests.push({ method: request.method, url: request.url, body, cookie: request.headers.cookie });
    response.end(JSON.stringify({ ok: true }));
  });
  const client = new Client({ name: 'tread-task-test', version: '1.0.0' });
  const task = { id: 'recall', title: 'Recuerdo', instructions: 'Sin mirar la app', criterion: 'Nombra servicios', evaluation: 'manual', completionActor: 'moderator' };
  const sessionId = '00000000-0000-4000-8000-000000000001';
  try {
    await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL('../dist/index.js', import.meta.url))],
      env: { MCP_ALLOW_WRITE: '1', MCP_ALLOW_DESTRUCTIVE: '1', TREAD_API_BASE: `http://127.0.0.1:${api.address().port}`, TREAD_ADMIN_EMAIL: 'test@example.com', TREAD_ADMIN_PASSWORD: 'test-password' }, stderr: 'pipe' }));
    for (const [name, args, method, url, body] of [
      ['get_project_metrics', { projectId: 'project', confirm: 'project', protocolVersion: 2 }, 'GET', '/api/projects/project/metrics?protocolVersion=2', null],
      ['get_project_metrics', { projectId: 'project', confirm: 'project', protocolVersion: 0 }, 'GET', '/api/projects/project/metrics?protocolVersion=0', null],
      ['set_project_tasks', { projectId: 'project', confirm: 'project', tasks: [] }, 'PUT', '/api/projects/project/tasks', { tasks: [] }],
      ['set_project_tasks', { projectId: 'project', confirm: 'project', tasks: [task] }, 'PUT', '/api/projects/project/tasks', { tasks: [task] }],
      ['get_session_results', { projectId: 'project', confirm: 'project', sessionId }, 'GET', `/api/projects/project/sessions/${sessionId}/tasks`, null],
      ['get_moderator_link', { projectId: 'project', confirm: 'project', sessionId, isTest: true }, 'POST', '/api/projects/project/moderator-link', { sessionId, isTest: true }],
      ['get_moderator_link', { projectId: 'project', confirm: 'project' }, 'POST', '/api/projects/project/moderator-link', {}],
    ]) {
      const result = await client.callTool({ name, arguments: args });
      assert.notEqual(result.isError, true, result.content[0].text);
      const sent = requests.at(-1);
      assert.deepEqual({method:sent.method,url:sent.url,cookie:sent.cookie}, {method,url,cookie:'authjs.session-token=test-session'});
      assert.deepEqual(sent.body ? JSON.parse(sent.body) : null, body);
    }
    const count = requests.length;
    for (const tasks of [[task, task], [{ ...task, evaluation: 'automatic' }], [{ ...task, completionActor: 'unknown' }]]) {
      const result = await client.callTool({ name: 'set_project_tasks', arguments: { projectId: 'project', confirm: 'project', tasks } });
      assert.equal(result.isError, true, JSON.stringify(tasks));
    }
    assert.equal(requests.length, count, 'invalid protocols must not reach the API');
  } finally {
    await client.close(); api.closeAllConnections();
    await new Promise((resolve, reject) => api.close((error) => error ? reject(error) : resolve()));
  }
});

test('replay tool uses authenticated PATCH, reads config and forwards API errors', async () => {
  const requests = [];
  let enabled = false;
  let apiStatus = 200;
  const api = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/api/auth/csrf') return response.end(JSON.stringify({ csrfToken: 'csrf' }));
    if (request.url === '/api/auth/callback/credentials') {
      response.writeHead(302, { 'Set-Cookie': 'authjs.session-token=test-session; Path=/; HttpOnly', Location: '/' });
      return response.end();
    }
    let body = '';
    for await (const chunk of request) body += chunk;
    requests.push({ method: request.method, url: request.url, cookie: request.headers.cookie, body });
    if (apiStatus !== 200) { response.statusCode = apiStatus; return response.end(JSON.stringify({ error: 'replay_config_changed' })); }
    if (request.method === 'PATCH') enabled = JSON.parse(body).replayEnabled;
    response.end(JSON.stringify({ project: { id: 'project', replayEnabled: enabled } }));
  });
  const client = new Client({ name: 'tread-replay-test', version: '1.0.0' });
  try {
    await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [fileURLToPath(new URL('../dist/index.js', import.meta.url))],
      env: { MCP_ALLOW_WRITE: '1', MCP_ALLOW_DESTRUCTIVE: '1', TREAD_API_BASE: `http://127.0.0.1:${api.address().port}`, TREAD_ADMIN_EMAIL: 'test@example.com', TREAD_ADMIN_PASSWORD: 'test-password' },
      stderr: 'pipe',
    }));
    for (const value of [true, false]) {
      const result = await client.callTool({ name: 'set_project_replay', arguments: { projectId: 'project', confirm: 'project', enabled: value } });
      assert.equal(result.isError, undefined, result.content[0].text);
      assert.deepEqual(JSON.parse(JSON.parse(result.content[0].text).data), { project: { id: 'project', replayEnabled: value } });
      assert.deepEqual(requests.at(-1), { method: 'PATCH', url: '/api/projects/project', cookie: 'authjs.session-token=test-session', body: JSON.stringify({ replayEnabled: value }) });
      const read = await client.callTool({ name: 'get_project', arguments: { projectId: 'project', confirm: 'project' } });
      assert.equal(read.isError, undefined);
      assert.equal(JSON.parse(JSON.parse(read.content[0].text).data).project.replayEnabled, value);
      assert.equal(requests.at(-1).method, 'GET');
    }
    const count = requests.length;
    for (const enabled of [undefined, 'true', 1]) {
      const result = await client.callTool({ name: 'set_project_replay', arguments: { projectId: 'project', confirm: 'project', enabled } });
      assert.equal(result.isError, true);
    }
    assert.equal(requests.length, count, 'invalid booleans must not reach the API');
    apiStatus = 409;
    const failed = await client.callTool({ name: 'set_project_replay', arguments: { projectId: 'project', confirm: 'project', enabled: true } });
    assert.equal(failed.isError, true);
    assert.match(failed.content[0].text, /409.*replay_config_changed/);
  } finally {
    await client.close();
    api.closeAllConnections();
    await new Promise((resolve, reject) => api.close((error) => error ? reject(error) : resolve()));
  }
});

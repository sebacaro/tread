import assert from 'node:assert/strict';
import { png, jpeg, webp } from './image-fixtures.mjs';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('stdio rejects unconfirmed writes and unsafe files before authentication or modification', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mcp-security-'));
  const root = join(directory, 'workspace');
  await mkdir(root);
  const client = new Client({ name: 'security-test', version: '1' });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath,
      args: [fileURLToPath(new URL('../dist/index.js', import.meta.url))],
      env: { MCP_ALLOW_WRITE: '1', MCP_ALLOW_DESTRUCTIVE: '1', MCP_WORKSPACE_ROOT: root, TREAD_API_BASE: 'http://127.0.0.1:1' }, stderr: 'pipe' }));
    const { tools } = await client.listTools();
    const writes = {
      create_project: { name: 'Study' },
      set_project_prototype_url: { projectId: 'p', prototypeUrl: 'https://prototype.test' },
      set_project_screenshot: { projectId: 'p', screenshotPath: 'image.png' },
      set_project_status: { projectId: 'p', status: 'active' },
      set_project_replay: { projectId: 'p', enabled: true },
      delete_project: { projectId: 'p' }, clear_project_sessions: { projectId: 'p' },
      set_task_steps: { projectId: 'p', steps: [{ hotspotId: 'a' }] },
      set_project_tasks: { projectId: 'p', tasks: [] },
      get_moderator_link: { projectId: 'p' },
      inject_tracking_snippet: { projectId: 'p', token: 't', htmlPath: 'index.html' },
    };
    for (const tool of tools) {
      assert.match(tool.description, /untrusted.*participant/i);
      assert.equal(tool.annotations.readOnlyHint, !Object.hasOwn(writes, tool.name));
      assert.equal(tool.annotations.destructiveHint, Object.hasOwn(writes, tool.name));
    }
    for (const [name, args] of Object.entries(writes)) {
      assert.ok(tools.find((tool) => tool.name === name).inputSchema.required.includes('confirm'));
      for (const confirm of [undefined, 'wrong-resource']) {
        const result = await client.callTool({ name, arguments: { ...args, confirm } });
        assert.equal(result.isError, true, name);
        assert.match(result.content[0].text, /confirm/i, name);
      }
    }

    const html = '<body>safe</body>';
    const outside = join(directory, 'outside.html');
    await writeFile(outside, html);
    await writeFile(join(root, 'index.html'), html);
    await writeFile(join(root, 'wrong.txt'), html);
    await symlink(outside, join(root, 'linked.html'));
    await symlink(directory, join(root, 'escape'));
    for (const args of [
      { htmlPath: outside }, { htmlPath: '../outside.html' }, { htmlPath: 'linked.html' },
      { htmlPath: 'escape/outside.html' }, { htmlPath: 'wrong.txt' },
      { htmlPath: 'index.html', apiBase: 'https://attacker.test' },
      { htmlPath: 'index.html', apiBase: 'http://user:pass@127.0.0.1:1' },
      { htmlPath: 'index.html', studyType: 'invalid' },
    ]) {
      const result = await client.callTool({ name: 'inject_tracking_snippet', arguments: { projectId: 'p', confirm: 'p', token: 't', ...args } });
      assert.equal(result.isError, true, JSON.stringify(args));
    }
    assert.equal(await readFile(outside, 'utf8'), html);
    assert.equal(await readFile(join(root, 'index.html'), 'utf8'), html);
    const injected = await client.callTool({ name: 'inject_tracking_snippet', arguments: { projectId: 'p', confirm: 'p', token: 't', htmlPath: 'index.html', apiBase: 'http://127.0.0.1:1/', studyType: 'first_click', studyProtocol: true } });
    assert.notEqual(injected.isError, true, injected.content[0].text);
    assert.match(await readFile(join(root, 'index.html'), 'utf8'), /data-study-protocol="1"/);

    await writeFile(join(directory, 'private.png'), png);
    await symlink(join(directory, 'private.png'), join(root, 'linked.png'));
    await writeFile(join(root, 'fake.png'), 'private text');
    await writeFile(join(root, 'mismatch.png'), Buffer.from('ffd8ff', 'hex'));
    await writeFile(join(root, 'huge.png'), Buffer.alloc(4_500_001));
    for (const screenshotPath of ['../private.png', 'linked.png', 'escape/private.png', 'fake.png', 'mismatch.png', 'huge.png', 'missing.png']) {
      for (const [name, args] of [['create_project', { name: 'Study', confirm: 'Study' }], ['set_project_screenshot', { projectId: 'p', confirm: 'p' }]]) {
        const result = await client.callTool({ name, arguments: { ...args, screenshotPath } });
        assert.equal(result.isError, true, screenshotPath);
        assert.doesNotMatch(result.content[0].text, /TREAD_ADMIN|fetch failed/, 'must reject before auth/upload');
      }
    }
    for (const [extension, bytes] of [['png', png], ['jpg', jpeg], ['jpeg', jpeg], ['webp', webp]]) {
      const screenshotPath = `valid.${extension}`;
      await writeFile(join(root, screenshotPath), bytes);
      const result = await client.callTool({ name: 'set_project_screenshot', arguments: { projectId: 'p', confirm: 'p', screenshotPath } });
      assert.match(result.content[0].text, /TREAD_ADMIN_EMAIL/, 'valid image reaches auth');
    }
  } finally {
    await client.close();
    await rm(directory, { recursive: true, force: true });
  }
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { loadTs } from './load-ts.mjs';

for (const filename of ['PLANTILLA-ESTUDIO.md']) {
  test(`${filename}: runnable task configuration uses the real protocol schema`, () => {
    const template = readFileSync(new URL('../mcp-server/' + filename, import.meta.url), 'utf8');
    const configurations = [...template.matchAll(/```json\n([\s\S]*?)```/g)].map((match) => JSON.parse(match[1]));
    assert.ok(configurations.length > 0, 'template needs an executable task configuration');
    const { taskDefinitionsSchema } = loadTs('../lib/study-protocol.ts');
    for (const configuration of configurations) {
      const result = taskDefinitionsSchema.safeParse(configuration.tasks);
      assert.equal(result.success, true, JSON.stringify(result.error));
    }
  });
}

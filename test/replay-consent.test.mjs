import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { loadTs } from './load-ts.mjs';
import test from 'node:test';

const run = promisify(execFile);
const browserAvailable = spawnSync('agent-browser', ['--version'], { timeout: 5000 }).status === 0;

test('real rrweb records consent transitions without a viewport-sized ghost or alias PII', {
  // The fixture also runs directly in a browser without an automation dependency.
  skip: !browserAvailable && 'Requires agent-browser; open test/fixtures/replay-consent.html to run the real-browser fixture manually',
  timeout: 30000,
}, async (t) => {
  const session = `replay-consent-${process.pid}`;
  const command = (...args) => run('agent-browser', ['--session', session, '--json', ...args], { timeout: 15000, maxBuffer: 1048576 });
  let opened = false;
  async function evaluate(script) {
    const { stdout } = await command('eval', script).catch(error => { throw new Error(error.stdout || error.message); });
    const response = JSON.parse(stdout);
    assert.equal(response.success, true, response.error);
    return response.data.result;
  }
  try {
    await command('open', new URL('./fixtures/replay-consent.html', import.meta.url).href);
    opened = true;
    const [hide, unblock, remove] = await evaluate('runBlockClassRepro()');
    assert.equal(hide.attributes, 0);
    assert.equal(hide.placeholderHeight, 964);
    assert.equal(hide.taskTop, 964);
    assert.equal(unblock.attributes, 1);
    assert.equal(unblock.placeholderPresent, true);
    assert.equal(remove.removes, 1);
    assert.equal(remove.placeholderPresent, false);

    const [native, overlay] = await evaluate('runReplayConsentRegression()');
    for (const result of [native, overlay]) {
      assert.equal(result.largePlaceholders, 0);
      assert.equal(result.aliasBlocked, true);
      assert.equal(result.aliasLeaked, false);
      assert.equal(result.taskStart, true);
      assert.equal(result.taskTop, 0);
      assert.ok(result.taskHeight > 0);
    }
    assert.equal(native.nativeBriefHidden, true);
    assert.equal(overlay.consentRemoves, 1);
    assert.equal(overlay.overlayPresent, false);

    const scripts = [
      `var taskFinished=false; function completeTask(){if(taskFinished)return;window.PrototypeTracker.finish();taskFinished=true;document.getElementById('success').classList.remove('is-hidden');} document.getElementById('successClose').addEventListener('click',()=>document.getElementById('success').classList.add('is-hidden'));`,
      `var phone=document.getElementById('phone');new MutationObserver(()=>{if(phone.dataset.screen==='done')completeTask();}).observe(phone,{attributes:true,attributeFilter:['data-screen']});`,
      `document.getElementById('completeTaskButton').addEventListener('click',completeTask);`,
    ];
    const completions = await evaluate(`runReplayCompletionRegression(${JSON.stringify(scripts)})`);
    assert.equal(completions.length, 4);
    for (const result of completions) {
      assert.equal(result.finishes, 1, JSON.stringify(result));
      assert.equal(result.taskEnds, 1);
      assert.ok(result.chunks > 0, 'must upload the final gzip chunk');
      assert.equal(result.completionVisible, true, 'must reconstruct the final modal: ' + JSON.stringify(result));
      assert.equal(result.finalScreen, result.completion === 'screen' ? 'done' : result.native ? 'task' : 'home');
      assert.equal(result.aliasLeaked, false);
    }
    for (const layout of await evaluate('runStudyLayoutRegression()')) {
      assert.equal(layout.controlsOverlap, false, JSON.stringify(layout));
      assert.equal(layout.specialistOverlap, false, JSON.stringify(layout));
      assert.equal(layout.horizontalOverflow, false, JSON.stringify(layout));
      assert.equal(layout.phoneWidth, 375, JSON.stringify(layout));
    }
    const protocol = loadTs('../lib/study-protocol.ts');
    const mixed = await evaluate(`runMultitaskRegression(${JSON.stringify(protocol.applyStudyCommand.toString())}, ${JSON.stringify(protocol.publicStudyProgress.toString())})`);
    assert.deepEqual(mixed.scores, [1, null, 2, 0]);
    assert.equal(mixed.status, 'completed');
    assert.equal(mixed.taskEnds, 1);
    assert.equal(mixed.privateLeaked, false);
    assert.equal(mixed.taskVisible, true);
    assert.equal(mixed.finalUploaded, true);
  } catch (error) {
    if (!opened && error.stdout?.includes('Socket directory') && error.stdout.includes('not writable')) {
      t.skip('Sandbox blocks the browser subprocess socket directory; run the standalone local fixture in a browser');
    } else {
      throw error;
    }
  } finally {
    if (opened) await command('close');
  }
});

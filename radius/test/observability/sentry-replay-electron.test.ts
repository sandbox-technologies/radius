import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { electronBinarySkipReason } from '../helpers/electron-binary.ts'
import { createFeedbackCorrelation } from '../../src/renderer/lib/observability/feedback-correlation.ts'

const require = createRequire(import.meta.url)
const { buildSync } = createRequire(require.resolve('tsx/package.json'))('esbuild')

test('feedback links to a recent captured error, preserves explicit links, and expires', () => {
  let now = 0
  const correlation = createFeedbackCorrelation(() => now)
  correlation.remember('error-id')
  const event = { contexts: { feedback: {} as { associated_event_id?: string } } }
  correlation.attach(event)
  assert.equal(event.contexts.feedback.associated_event_id, 'error-id')
  event.contexts.feedback.associated_event_id = 'explicit-id'
  correlation.attach(event)
  assert.equal(event.contexts.feedback.associated_event_id, 'explicit-id')
  now = 15 * 60_000
  delete event.contexts.feedback.associated_event_id
  correlation.attach(event)
  assert.equal(event.contexts.feedback.associated_event_id, undefined)
})

for (const deferred of [false, true]) test(`Electron Replay captures masked layout and linked feedback without private content or debugger use (deferred=${deferred})`, { skip: electronBinarySkipReason() }, () => {
  const root = mkdtempSync(join(tmpdir(), 'radius-sentry-replay-'))
  try {
    buildSync({ stdin: { contents: `import * as Sentry from '@sentry/electron/renderer';
      import { privateReplayOptions } from './src/renderer/lib/observability/replay-policy';
      import { createFeedbackCorrelation } from './src/renderer/lib/observability/feedback-correlation';
      const correlation=createFeedbackCorrelation();
      const replay=Sentry.replayIntegration({...privateReplayOptions,useCompression:false,minReplayDuration:0,flushMinDelay:0,stickySession:false});
      Sentry.init({defaultIntegrations:false,replaysSessionSampleRate:1,integrations:${deferred ? '[]' : '[replay]'},beforeSend:e=>{if(e.event_id&&e.exception)correlation.remember(e.event_id);return e;}});
      if (${deferred}) Sentry.captureException(new Error('early error before replay'));
      window.startFixtureReplay=()=>{if (${deferred}) Sentry.addIntegration(replay);};
      Sentry.getClient().on('beforeSendFeedback',correlation.attach);
      window.finishFixture=async()=>{
        console.log('PRIVATE_CONSOLE');
        Sentry.captureException(new Error('fixture error'));
        await Sentry.getClient().flush(3000);
        Sentry.captureFeedback({message:'Explicit fixture feedback'});
        await replay.flush(); await replay.stop(); await Sentry.getClient().flush(3000);
      };`, resolveDir: process.cwd() }, outfile: join(root, 'renderer.js'), bundle: true, platform: 'browser' })
    writeFileSync(join(root, 'page.html'), '<!doctype html><html><body><main id="replay-layout-fixture"><h1 title="PRIVATE_TITLE">PRIVATE_CHAT_TEXT</h1><input value="PRIVATE_INPUT"><textarea>PRIVATE_COMPOSER</textarea><pre>PRIVATE_CODE</pre><section class="browser-shell-diff-panel" data-project-git-diff-conversation-id="PRIVATE_CONVERSATION"><div data-project-git-diff-file-path="PRIVATE_REPO/config.ts" data-project-git-diff-file-key="PRIVATE_KEY">PRIVATE_DIFF</div></section><div data-project-git-diff-file-path="PRIVATE_STANDALONE_PATH" data-project-git-diff-file-key="PRIVATE_STANDALONE_KEY">PRIVATE_FILE</div><a href="https://example.com/PRIVATE_URL">PRIVATE_LINK</a><div contenteditable>PRIVATE_EDIT</div></main><script src="renderer.js"></script></body></html>')
    const script = `const {app,BrowserWindow}=require('electron');
      const assert=require('node:assert/strict');
      app.setActivationPolicy('prohibited');app.setPath('userData',${JSON.stringify(join(root, 'profile'))});
      const Sentry=require(${JSON.stringify(require.resolve('@sentry/electron/main'))});
      const envelopes=[];
      Sentry.init({dsn:'https://public@sentry.invalid/1',defaultIntegrations:false,transport:()=>({send:async e=>{envelopes.push(e);return {statusCode:200}},flush:async()=>true})});
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({show:false,webPreferences:{contextIsolation:true,nodeIntegration:false}});
        await win.loadFile(${JSON.stringify(join(root, 'page.html'))});
        await win.webContents.executeJavaScript('window.startFixtureReplay()');
        await new Promise(r=>setTimeout(r,300));
        await win.webContents.executeJavaScript('window.finishFixture()');
        await new Promise(r=>setTimeout(r,300));await Sentry.flush(5000);
        const items=envelopes.flatMap(e=>e[1]);
        const recordings=items.filter(i=>i[0].type==='replay_recording').map(i=>typeof i[1]==='string'?i[1]:Buffer.from(i[1]).toString()).join('');
        assert.ok(recordings.includes('replay-layout-fixture'),'No DOM replay captured: '+JSON.stringify(items.map(i=>i[0])));
        assert.doesNotMatch(recordings,/PRIVATE_/);
        const feedback=items.find(i=>i[0].type==='feedback');
        const errors=items.filter(i=>i[0].type==='event'&&i[1].exception);
        const error=errors.find(i=>i[1].exception.values.some(v=>v.value==='fixture error'));
        if (${deferred}) assert.ok(errors.some(i=>i[1].exception.values.some(v=>v.value==='early error before replay')),'Early error reporting was lost');
        assert.ok(feedback,'No feedback delivered');assert.ok(error,'No error delivered');
        assert.equal(feedback[1].contexts.feedback.associated_event_id,error[1].event_id);
        assert.equal(win.webContents.debugger.isAttached(),false);
        console.log(JSON.stringify({maskedReplay:true,linkedFeedback:true,debuggerAttached:false}));
        await Sentry.close(3000);app.exit(0);
      }).catch(e=>{console.error(e);app.exit(1)});`
    writeFileSync(join(root, 'main.cjs'), script)
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
    const result = spawnSync(require('electron'), [join(root, 'main.cjs'), '--use-mock-keychain'], { cwd: process.cwd(), env, encoding: 'utf8', timeout: 25_000, killSignal: 'SIGKILL' })
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.match(result.stdout, /"maskedReplay":true/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

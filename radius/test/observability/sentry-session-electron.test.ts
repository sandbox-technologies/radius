import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { electronBinarySkipReason } from '../helpers/electron-binary.ts'

const require = createRequire(import.meta.url)
const { buildSync } = createRequire(require.resolve('tsx/package.json'))('esbuild') as { buildSync: (options: Record<string, unknown>) => void }
test('pinned Electron delivers errors and logs from default, existing and new partitions without debugger attachment', { skip: electronBinarySkipReason() }, () => {
  const root = mkdtempSync(join(tmpdir(), 'radius-sentry-runtime-'))
  try {
    buildSync({ entryPoints: ['src/main/lib/observability/sentry-session-protocol.ts'], outfile: join(root, 'protocol.cjs'), bundle: true, platform: 'node', external: ['electron'] })
    buildSync({ stdin: { contents: `import * as Sentry from '@sentry/electron/renderer';
      Sentry.init({ defaultIntegrations: false, enableLogs: true, integrations: [Sentry.eventLoopBlockIntegration({threshold:5000,pollInterval:1000,captureStackTrace:false})] });
      window.reportFixture = (name) => { Sentry.captureMessage('partition.' + name); Sentry.logger.warn('partition.log.' + name); };`, resolveDir: process.cwd() }, outfile: join(root, 'renderer.js'), bundle: true, platform: 'browser' })
    writeFileSync(join(root, 'page.html'), '<!doctype html><h1>Fixture</h1><script src="renderer.js"></script>')
    const script = `const {app,session,BrowserWindow}=require('electron');
      const assert=require('node:assert/strict');
      app.setPath('userData',${JSON.stringify(join(root,'profile'))});
      app.setActivationPolicy('prohibited');
      app.on('window-all-closed',()=>{});
      const Sentry=require(${JSON.stringify(require.resolve('@sentry/electron/main'))});
      const envelopes=[]; let existing;
      Sentry.init({dsn:'https://public@sentry.invalid/1',defaultIntegrations:false,enableLogs:true,
        integrations:[Sentry.rendererEventLoopBlockIntegration()],
        getSessions:()=>[session.defaultSession,existing=session.fromPartition('existing')],
        transport:()=>({send:async e=>{envelopes.push(e);return {statusCode:200}},flush:async()=>true})});
      require(${JSON.stringify(join(root,'protocol.cjs'))}).installSentrySessionProtocol();
      const wait=ms=>new Promise(r=>setTimeout(r,ms));
      app.whenReady().then(async()=>{
        await wait(50);
        const newlyCreated=session.fromPartition('new-after-init');
        for (const [name,ses] of [['default',session.defaultSession],['existing',existing],['new',newlyCreated]]) {
          assert.ok(await ses.protocol.isProtocolHandled('sentry-ipc'));
          const win=new BrowserWindow({show:false,webPreferences:{session:ses,contextIsolation:true,nodeIntegration:false}});
          await win.loadFile(${JSON.stringify(join(root,'page.html'))});
          await win.webContents.executeJavaScript('window.reportFixture('+JSON.stringify(name)+')');
          await wait(200);
          assert.equal(win.webContents.debugger.isAttached(),false);
          win.destroy();
        }
        await Sentry.flush(5000);
        const serialized=JSON.stringify(envelopes);
        for(const name of ['default','existing','new']) {
          assert.ok(serialized.includes('partition.'+name), 'missing event '+name);
          assert.ok(serialized.includes('partition.log.'+name), 'missing log '+name);
        }
        console.log(JSON.stringify({partitions:3,debuggerAttached:false,electron:process.versions.electron}));
        await Sentry.close(5000);app.exit(0);
      }).catch(error=>{console.error(error);app.exit(1)});`
    writeFileSync(join(root, 'main.cjs'), script)
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
    const result = spawnSync(require('electron'), [join(root, 'main.cjs'), '--use-mock-keychain', '--disable-background-networking'],
      { cwd: process.cwd(), env, encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' })
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.match(result.stdout, /"partitions":3/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

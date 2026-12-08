import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

const radius = resolve(import.meta.dirname, '../..')
const require = createRequire(join(radius, 'package.json'))

// Narrow ASAR boundary test for the shipped worker and its real emitted chunks.
// This does not substitute for a signed full-Radius package acceptance run.
test('built chat storage worker starts and drains from app.asar on the selected Electron', { timeout: 30000 }, async t => {
  const executable = process.env.RADIUS_ELECTRON_EXEC_PATH
  assert(executable, 'RADIUS_ELECTRON_EXEC_PATH must name the exact validated lane')
  const dir = await mkdtemp(join(tmpdir(), 'radius-chat-storage-asar-'))
  t.diagnostic(`Evidence: ${dir}`)
  const app = join(dir, 'app')
  await mkdir(app)
  await cp(join(radius, 'out/main'), join(app, 'out/main'), { recursive: true })
  await writeFile(join(app, 'package.json'), JSON.stringify({ name: 'chat-storage-asar-test', version: '1.0.0', type: 'module', main: 'bootstrap.cjs' }))
  await writeFile(join(app, 'bootstrap.cjs'), `
    const { app } = require('electron');
    const { Worker } = require('node:worker_threads');
    const { join } = require('node:path');
    const { writeFileSync } = require('node:fs');
    app.setPath('userData', process.env.CHAT_STORAGE_TEST_PROFILE);
    app.whenReady().then(async () => {
      const workerPath = join(__dirname, 'out/main/chat-storage-worker.js');
      const worker = new Worker(workerPath);
      const pending = new Map(); let id = 0;
      worker.on('message', reply => {
        const value = pending.get(reply.id); pending.delete(reply.id);
        if (reply.ok) value.resolve(reply.value); else value.reject(Error(reply.error));
      });
      worker.on('error', error => { console.error(error); app.exit(1); });
      const call = (method, ...args) => new Promise((resolve, reject) => {
        pending.set(++id, {resolve,reject}); worker.postMessage({id,method,args});
      });
      const key = {scopeId:'scope:asar',sessionId:'asar-chat'};
      await call('saveHistory', {...key,state:{messages:[{id:'one',role:'user',parts:[{type:'text',text:'ASAR worker'}]}]}});
      const result = await call('loadHistory', key);
      if(result.messages[0]?.parts[0]?.text!=='ASAR worker')throw Error('ASAR history mismatch');
      const exited = new Promise(resolve => worker.once('exit', resolve));
      await call('close');
      if(await exited !== 0)throw Error('ASAR worker did not exit cleanly');
      writeFileSync(process.env.CHAT_STORAGE_TEST_RESULT, JSON.stringify({workerPath,history:true,drained:true,versions:process.versions}));
      app.quit();
    }).catch(error => {console.error(error);app.exit(1);});
  `)
  const builderRequire = createRequire(require.resolve('electron-builder'))
  const { createPackage } = createRequire(builderRequire.resolve('app-builder-lib'))('@electron/asar')
  const archive = join(dir, 'app.asar')
  await createPackage(app, archive)
  const env = { ...process.env, RADIUS_HOME: join(dir, 'home'),
    CHAT_STORAGE_TEST_PROFILE: join(dir, 'profile'), CHAT_STORAGE_TEST_RESULT: join(dir, 'result.json') }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_EARLY_REGISTER_SCHEMES
  const child = spawn(executable, [archive, '--use-mock-keychain', '--disable-background-networking'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') })
  let log = ''
  child.stdout.on('data', data => { log += data })
  child.stderr.on('data', data => { log += data })
  const code = await new Promise((done, fail) => { child.once('exit', done); child.once('error', fail) })
  await writeFile(join(dir, 'electron.log'), log)
  assert.equal(code, 0, log)
  const result = JSON.parse(await readFile(join(dir, 'result.json'), 'utf8'))
  assert(result.workerPath.includes('app.asar/'))
  assert.equal(result.history, true)
  assert.equal(result.drained, true)
})

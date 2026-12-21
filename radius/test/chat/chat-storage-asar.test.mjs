import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

const radius = resolve(import.meta.dirname, '../..')
const require = createRequire(join(radius, 'package.json'))

// Narrow ASAR boundary test for the shipped daemon and its real emitted chunks.
// This does not substitute for a signed full-Radius package acceptance run.
test('built radiusd serves a SQLite command from app.asar on the selected Electron', { timeout: 30000 }, async t => {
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
    const { spawn } = require('node:child_process');
    const { createConnection } = require('node:net');
    const { serialize, deserialize } = require('node:v8');
    const { once } = require('node:events');
    const { join } = require('node:path');
    const { writeFileSync } = require('node:fs');
    app.setPath('userData', process.env.CHAT_STORAGE_TEST_PROFILE);
    app.whenReady().then(async () => {
      const entry = join(__dirname, 'out/main/radiusd.js');
      const socket = join(app.getPath('userData'), 'radiusd.sock');
      const child = spawn(process.helperExecPath || process.execPath, [entry, socket, join(app.getPath('userData'), 'chat.sqlite')], {
        stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', RADIUS_USER_DATA_PATH: app.getPath('userData') }
      });
      try {
        const [ready] = await Promise.race([
          once(child, 'message'),
          once(child, 'exit').then(([code]) => { throw Error('radiusd exited ' + code) })
        ]);
        if (!ready.ready) throw Error('radiusd did not start');
        const client = createConnection(socket);
        function write(message) {
          const body = serialize(message);
          const prefix = Buffer.alloc(4);
          prefix.writeUInt32BE(body.length);
          client.write(Buffer.concat([prefix, body]));
        }
        write(ready.hello);
        let data = Buffer.alloc(0);
        let result;
        for await (const chunk of client) {
          data = Buffer.concat([data, chunk]);
          if (data.length < 4 || data.length < data.readUInt32BE(0) + 4) continue;
          result = deserialize(data.subarray(4));
          if (result.hello !== 'accepted') break;
          data = Buffer.alloc(0);
          write({ op: 'command', id: 1, method: 'listRecent', args: [1] });
        }
        if (result.id !== 1 || !Array.isArray(result.value) || result.value.length) throw Error('Unexpected reply: ' + result.error);
        writeFileSync(process.env.CHAT_STORAGE_TEST_RESULT, JSON.stringify({entry,history:true,versions:process.versions}));
      } finally {
        child.kill();
      }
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
  assert(result.entry.includes('app.asar/'))
  assert.equal(result.history, true)
})

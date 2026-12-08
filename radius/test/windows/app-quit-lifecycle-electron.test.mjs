import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import process from 'node:process'
import console from 'node:console'
import { setTimeout, clearTimeout } from 'node:timers'

for (const documentRace of [false, true]) test(`real Electron ${documentRace ? 'navigation-race' : 'user-veto'} quit cancellation preserves services and recovers a retained profile`, {
  skip: !process.env.RADIUS_ELECTRON_EXEC_PATH || !process.env.CODEX_VIRTUAL_DISPLAY_ID,
  timeout: 35000,
}, async () => {
  const dir = await mkdtemp(join(process.env.RADIUS_SPACES_OUTPUT ?? tmpdir(), 'quit-lifecycle-'))
  const require = createRequire(import.meta.url)
  const esbuild = createRequire(require.resolve('vite/package.json'))('esbuild')
  const sentryMain = require.resolve('@sentry/electron/main')
  await esbuild.build({ entryPoints: [join(import.meta.dirname, 'fixtures/app-quit-lifecycle-electron.ts')],
    outfile: join(dir, 'main.cjs'), bundle: true, platform: 'node', format: 'cjs',
    alias: { '@sentry/electron/main': sentryMain }, external: ['electron', sentryMain] })
  const env = { ...process.env, RADIUS_QUIT_TEST_DIR: dir, RADIUS_QUIT_DOCUMENT_RACE: documentRace ? '1' : '0' }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_EARLY_REGISTER_SCHEMES
  const child = spawn(env.RADIUS_ELECTRON_EXEC_PATH, [join(dir, 'main.cjs'), '--use-mock-keychain',
    '--disable-background-networking'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  const append = chunk => { output = (output + chunk).slice(-64000) }
  child.stdout.on('data', append)
  child.stderr.on('data', append)
  const timeout = setTimeout(() => child.kill('SIGTERM'), 28000)
  let code
  try { code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve) }) }
  finally { clearTimeout(timeout) }
  await writeFile(join(dir, 'runtime.log'), output)
  const result = JSON.parse(await readFile(join(dir, 'result.json'), 'utf8').catch(error => {
    throw new Error(`Missing result at ${dir}: ${output.slice(-3000)}`, { cause: error })
  }))
  console.log(`Quit lifecycle evidence: ${dir}`)
  assert.equal(code, 0, JSON.stringify(result))
  assert.equal(result.passed, true)
  assert.equal(result.cancelledWithServicesRunning, true)
  assert.equal(result.documentRace, documentRace)
  assert.equal(result.documentChangeCancelled, documentRace)
  assert.equal(result.survivingProfileVisible, true)
  assert.equal(result.cleanupCount, 1)
  assert(result.quitDiagnosticEvents > 0)
  assert.equal(result.explicitFlushes, 0)
  assert(result.transportFlushes > 0)
  assert(result.deliveredLogs > 0)
})

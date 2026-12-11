import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import console from 'node:console'
import process from 'node:process'
import { setTimeout, clearTimeout } from 'node:timers'
import test from 'node:test'

// The pattern unit tests only check strings. This checks which origins the
// Electron fork's content-settings engine actually grants after Allow, and
// that the grant survives a relaunch on the same profile.
test('an Allow grant covers exactly the requesting origin and survives relaunch', {
  skip: !process.env.RADIUS_ELECTRON_EXEC_PATH,
  timeout: 60_000,
}, async () => {
  const root = resolve(import.meta.dirname, '../..')
  const dir = await mkdtemp(join(tmpdir(), 'radius-permission-grant-scope-'))
  const require = createRequire(import.meta.url)
  const esbuild = createRequire(require.resolve('vite/package.json'))('esbuild')
  await esbuild.build({ entryPoints: [join(root, 'src/renderer/features/permissions/renderer-permission-prompt-session.ts')],
    bundle: true, platform: 'node', format: 'cjs', outfile: join(dir, 'session.cjs'),
    tsconfig: join(root, 'tsconfig.test.json') })
  const env = { ...process.env, RADIUS_PERMISSION_SCOPE_DIR: dir }
  delete env.ELECTRON_RUN_AS_NODE
  const reports = {}
  for (const phase of ['grant', 'reload']) {
    const child = spawn(env.RADIUS_ELECTRON_EXEC_PATH, [
      join(import.meta.dirname, 'fixtures/site-permission-grant-scope-electron.cjs'), phase,
      '--use-mock-keychain', '--disable-background-networking',
    ], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    const append = chunk => { output = (output + chunk).slice(-32_000) }
    child.stdout.on('data', append)
    child.stderr.on('data', append)
    const timer = setTimeout(() => child.kill('SIGTERM'), 40_000)
    let code
    try { code = await new Promise((done, fail) => { child.once('exit', done); child.once('error', fail) }) }
    finally { clearTimeout(timer) }
    await writeFile(join(dir, `${phase}.log`), output)
    const report = JSON.parse(await readFile(join(dir, `${phase}.json`), 'utf8').catch(() => {
      throw new Error(`No ${phase} report: ${output.slice(-4000)}`)
    }))
    assert.equal(code, 0, JSON.stringify(report, null, 2))
    assert.equal(report.passed, true)
    reports[phase] = report
  }
  // One exact rule per grant, each with an explicit port, before and after relaunch.
  const expected = ['http://127.0.0.1:80', 'http://[::1]:18779', 'https://default.test:443', 'https://example.test:8443']
  assert.deepEqual(reports.grant.patterns, expected)
  assert.deepEqual(reports.reload.patterns, expected)
  console.log(`Permission grant scope evidence: ${dir}`)
})

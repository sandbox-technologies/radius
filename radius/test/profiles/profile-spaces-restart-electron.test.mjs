import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout, clearTimeout } from 'node:timers'
import process from 'node:process'
import console from 'node:console'
import test from 'node:test'

test('native profile sessions survive veto, accepted quit and a fresh-process restore', {
  skip: !process.env.RADIUS_ELECTRON_EXEC_PATH || !process.env.CODEX_VIRTUAL_DISPLAY_ID,
  timeout: 65000,
}, async () => {
  const dir = await mkdtemp(join(process.env.RADIUS_SPACES_OUTPUT ?? tmpdir(), 'profile-restart-'))
  const require = createRequire(import.meta.url)
  const esbuild = createRequire(require.resolve('vite/package.json'))('esbuild')
  await esbuild.build({ entryPoints: [join(import.meta.dirname, 'fixtures/profile-spaces-restart-electron.mjs')],
    tsconfig: join(import.meta.dirname, '../../tsconfig.node.json'),
    outfile: join(dir, 'main.cjs'), bundle: true, platform: 'node', format: 'cjs', external: ['electron'] })
  for (const phase of ['write', 'restore']) {
    const env = { ...process.env, RADIUS_RESTART_TEST_DIR: dir, RADIUS_RESTART_TEST_PHASE: phase }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_EARLY_REGISTER_SCHEMES
    const child = spawn(env.RADIUS_ELECTRON_EXEC_PATH, [join(dir, 'main.cjs'),
      '--use-mock-keychain', '--disable-background-networking'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    const append = chunk => { output = (output + chunk).slice(-64000) }
    child.stdout.on('data', append); child.stderr.on('data', append)
    const timer = setTimeout(() => child.kill('SIGTERM'), 28000)
    let code
    try { code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve) }) }
    finally { clearTimeout(timer) }
    await writeFile(join(dir, `${phase}.log`), output)
    const result = JSON.parse(await readFile(join(dir, `${phase}.json`), 'utf8').catch(error => {
      throw new Error(`No ${phase} report in ${dir}: ${output.slice(-3000)}`, { cause: error })
    }))
    assert.equal(code, 0, JSON.stringify(result))
    assert.equal(result.passed, true)
    assert.equal(result.profileCount, 2)
    assert.equal(result.privateIsolated, true)
  }
  console.log(`Persistent restore evidence: ${dir}`)
})

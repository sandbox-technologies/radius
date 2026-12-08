import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { setTimeout, clearTimeout } from 'node:timers'

test('main-owned window session works before the host renderer loads', {
  skip: !process.env.RADIUS_ELECTRON_EXEC_PATH, timeout: 40000,
}, async () => {
  const require = createRequire(import.meta.url)
  const esbuild = createRequire(require.resolve('vite/package.json'))('esbuild')
  const scratch = await mkdtemp(join(tmpdir(), 'radius-main-window-session-'))
  const root = resolve(import.meta.dirname, '../..')
  await esbuild.build({ entryPoints: [join(root, 'src/main/browser-runtime/window-session.ts'),
    join(root, 'src/main/browser-runtime/electron-window-driver.ts'), join(root, 'src/main/browser-runtime/window-groups.ts'),
    join(root, 'src/main/browser-runtime/window-tab-moves.ts'), join(root, 'src/main/browser-runtime/window-group-creation.ts'),
    join(root, 'src/main/browser-runtime/window-tab-creation.ts'), join(root, 'src/main/browser-runtime/window-workspace-attachment.ts'),
    join(root, 'src/main/browser-runtime/window-tab-metadata.ts'), join(root, 'src/main/browser-runtime/window-workspace-detachment.ts')],
    bundle: true, platform: 'node', format: 'cjs', outdir: scratch, outExtension: { '.js': '.cjs' },
    tsconfig: join(root, 'tsconfig.node.json') })
  const env = { ...process.env, RADIUS_MAIN_SESSION_SCRATCH: scratch }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(env.RADIUS_ELECTRON_EXEC_PATH, [join(import.meta.dirname, 'fixtures/main-window-session-electron.cjs'), '--use-mock-keychain'],
    { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  child.stdout.on('data', value => { output += value })
  child.stderr.on('data', value => { output += value })
  const timer = setTimeout(() => child.kill('SIGKILL'), 30000)
  try {
    const code = await new Promise((done, fail) => { child.once('exit', done); child.once('error', fail) })
    assert.equal(code, 0, output)
    assert.match(output, /MAIN_WINDOW_SESSION_PASSED/)
  } finally { clearTimeout(timer); await rm(scratch, { recursive: true, force: true }) }
})

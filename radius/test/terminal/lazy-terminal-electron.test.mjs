import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { setTimeout, clearTimeout } from 'node:timers'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { build } = createRequire(require.resolve('vite/package.json'))('esbuild')

test('first terminal IPC demand loads the real PTY and preserves shared shell leases', {
  skip: process.platform !== 'darwin' || !process.env.RADIUS_ELECTRON_EXEC_PATH || !process.env.CODEX_VIRTUAL_DISPLAY_ID,
  timeout: 60_000,
}, async t => {
  const root = resolve(import.meta.dirname, '../..')
  const dir = await mkdtemp(join(tmpdir(), 'radius-lazy-terminal-'))
  const pty = require.resolve('node-pty')
  await build({ absWorkingDir: root, bundle: true, platform: 'node', format: 'esm', splitting: true,
    tsconfig: 'tsconfig.test.json', outdir: join(dir, 'runtime'), entryNames: 'entry',
    outExtension: { '.js': '.mjs' }, external: ['electron', pty],
    entryPoints: [join(root, 'src/main/lib/terminal/lazy-terminal-ipc.ts')],
    plugins: [{ name: 'isolated-terminal-policy', setup(builder) {
      builder.onResolve({ filter: /^node-pty$/ }, () => ({ path: pty, external: true }))
      builder.onResolve({ filter: /@main\/features\/(automation\/automation-server|cli\/radius-cli-paths|project-settings\/project-settings-service|worktrees\/worktree-service|worktrees\/workspace-activity-guard)$/ },
        args => ({ path: args.path, namespace: 'policy' }))
      builder.onLoad({ filter: /.*/, namespace: 'policy' }, () => ({ loader: 'js', contents: `
        export const radiusAutomationEnvironment=()=>({});
        export const radiusCliTerminalEnvironment=()=>({});
        export const getProjectSettingsEnvironment=()=>({});
        export const getProjectSettingsSnapshot=()=>({effective:{git:{baseRef:'main'},scripts:{runScripts:[]}}});
        export const resolveSourceProjectPathForWorkspace=path=>path;
        export const assertWorkspaceActivityAllowed=()=>{};
        export const isPathWithinWorkspace=(a,b)=>a===b;
      ` }))
    } }],
  })
  const env = { ...process.env, RADIUS_LAZY_TERMINAL_DIR: dir, RADIUS_LAZY_TERMINAL_PTY: pty,
    HOME: dir, RADIUS_HOME: dir, ZDOTDIR: dir, SHELL: '/bin/bash' }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(env.RADIUS_ELECTRON_EXEC_PATH,
    [join(import.meta.dirname, 'fixtures/lazy-terminal-electron.cjs'), '--use-mock-keychain', '--disable-background-networking'],
    { env, cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  child.stdout.on('data', chunk => { output = (output + chunk).slice(-32000) })
  child.stderr.on('data', chunk => { output = (output + chunk).slice(-32000) })
  const timeout = setTimeout(() => child.kill('SIGKILL'), 45_000)
  let exit
  try { exit = await new Promise((done, fail) => {
    child.once('error', fail); child.once('exit', (code, signal) => done({ code, signal }))
  }) } finally { clearTimeout(timeout) }
  await writeFile(join(dir, 'electron.log'), output)
  t.diagnostic(`Real IPC/PTY evidence: ${dir}`)
  assert.deepEqual(exit, { code: 0, signal: null }, output)
  const report = JSON.parse(await readFile(join(dir, 'result.json'), 'utf8'))
  assert.equal(report.passed, true, JSON.stringify(report))
  assert.equal(report.loadedAtBoot, false)
  assert.equal(report.loadedAfterDemand, true)
  assert.equal(report.sharedLease, true)
  assert.equal(report.realOutput, true)
  assert.equal(report.finalState, 'exited')
  assert.equal(report.windowVisible, false)
})

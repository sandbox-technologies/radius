import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { build } = createRequire(require.resolve('vite/package.json'))('esbuild')
const root = resolve(import.meta.dirname, '../..')

async function fixture() {
  const stubs = {
    'node-pty': `export const resizes=[],writes=[];export function spawn(){return {pid:1,
      onData:()=>({dispose(){}}),onExit:()=>({dispose(){}}),write(data){writes.push(data)},kill(){},resume(){},pause(){},
      resize(cols,rows){resizes.push({cols,rows})}}}`,
    'project-settings-service': `export const getProjectSettingsSnapshot=()=>({effective:{git:{baseRef:'main'}}});
      export const getProjectSettingsEnvironment=()=>({});`,
    'worktree-service': 'export const resolveSourceProjectPathForWorkspace=path=>path;',
    'workspace-activity-guard': 'export const assertWorkspaceActivityAllowed=()=>{}; export const isPathWithinWorkspace=(a,b)=>a===b;',
  }
  const bundled = await build({
    absWorkingDir: root, bundle: true, write: false, platform: 'node', format: 'esm', tsconfig: 'tsconfig.test.json',
    stdin: { resolveDir: root, contents: `
      export {BrowserShellTerminalService} from './src/main/lib/terminal/terminal-service.ts';
      export {resizes,writes} from 'node-pty';` },
    plugins: [{ name: 'terminal-ownership-pty-boundary', setup(build) {
      build.onResolve({ filter: /^(node-pty)$|\/(project-settings-service|worktree-service|workspace-activity-guard)$/ },
        args => ({ path: args.path.split('/').at(-1), namespace: 'fixture' }))
      build.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: stubs[args.path], loader: 'js' }))
    } }],
  })
  const { BrowserShellTerminalService, resizes, writes } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}#${Math.random()}`)
  const service = new BrowserShellTerminalService()
  const request = { projectPath: root, scopeId: 'resize-ownership', cols: 80, rows: 24 }
  const started = service.start({ ...request, ownerId: 'dock' })
  assert.equal(started.success, true, started.error)
  const terminalId = started.snapshot.id
  assert.equal(service.start({ ...request, ownerId: 'popout' }).snapshot.id, terminalId)
  return { service, resizes, writes, terminalId }
}

test('a closing controller cannot resize the surviving terminal after releasing its lease', async () => {
  const { service, resizes, terminalId } = await fixture()
  try {
    assert.equal(service.resize({ terminalId, ownerId: 'dock', cols: 25, rows: 10 }).success, true)
    service.stop(terminalId, 'dock')
    await delay(50)
    assert.deepEqual(resizes, [], 'a delayed old-view resize must be revoked')
    assert.equal(service.getSnapshot(terminalId).cols, 80)
    assert.equal(service.getSnapshot(terminalId).state, 'running')
    service.resize({ terminalId, ownerId: 'popout', cols: 100, rows: 30 })
    await delay(50)
    assert.deepEqual(resizes, [{ cols: 100, rows: 30 }])
  } finally { service.stopAll() }
})

test('input from a released view cannot reach a terminal kept alive by another pane', async () => {
  const { service, writes, terminalId } = await fixture()
  try {
    service.stop(terminalId, 'dock')
    const count = writes.length
    const stale = service.write({ terminalId, ownerId: 'dock', data: 'stale input\r' })
    assert.equal(stale.success, false)
    assert.match(stale.error, /lease/i)
    assert.equal(writes.length, count)
    assert.equal(service.write({ terminalId, ownerId: 'popout', data: 'live input\r' }).success, true)
    assert.equal(service.write({ terminalId, data: 'internal input\r' }).success, true)
  } finally { service.stopAll() }
})

test('claiming control supersedes the previous size while closing a passive view does not cancel it', async () => {
  const { service, resizes, terminalId } = await fixture()
  try {
    service.resize({ terminalId, ownerId: 'dock', cols: 25, rows: 10 })
    service.resize({ terminalId, ownerId: 'popout', claimControl: true, cols: 100, rows: 30 })
    service.stop(terminalId, 'dock')
    await delay(50)
    assert.deepEqual(resizes, [{ cols: 100, rows: 30 }])
    assert.equal(service.getSnapshot(terminalId).cols, 100)
  } finally { service.stopAll() }
})

test('closing the controlling pane restores the surviving panes last requested grid', async () => {
  const { service, resizes, terminalId } = await fixture()
  try {
    service.resize({ terminalId, ownerId: 'dock', cols: 120, rows: 40 })
    await delay(50)
    service.resize({ terminalId, ownerId: 'popout', cols: 55, rows: 18 })
    await delay(50)
    assert.deepEqual(resizes, [{ cols: 120, rows: 40 }], 'passive views must not resize the active PTY')
    service.stop(terminalId, 'dock')
    await delay(50)
    assert.deepEqual(resizes.at(-1), { cols: 55, rows: 18 }, 'handoff must not depend on another ResizeObserver notification')
    assert.equal(service.getSnapshot(terminalId).state, 'running')
  } finally { service.stopAll() }
})

test('a rapid second handoff supersedes the first survivors queued grid', async () => {
  const { service, resizes, terminalId } = await fixture()
  try {
    service.start({ projectPath: root, scopeId: 'resize-ownership', ownerId: 'third' })
    service.resize({ terminalId, ownerId: 'popout', cols: 55, rows: 18 })
    service.resize({ terminalId, ownerId: 'third', cols: 90, rows: 32 })
    service.stop(terminalId, 'dock')
    service.stop(terminalId, 'popout')
    await delay(50)
    assert.deepEqual(resizes, [{ cols: 90, rows: 32 }])
  } finally { service.stopAll() }
})

test('an explicit focus resize supersedes a queued close handoff', async () => {
  const { service, resizes, terminalId } = await fixture()
  try {
    service.resize({ terminalId, ownerId: 'popout', cols: 55, rows: 18 })
    service.stop(terminalId, 'dock')
    service.resize({ terminalId, ownerId: 'popout', claimControl: true, cols: 95, rows: 35 })
    await delay(50)
    assert.deepEqual(resizes, [{ cols: 95, rows: 35 }])
  } finally { service.stopAll() }
})

test('closing the final owner cancels its pending handoff resize', async () => {
  const { service, resizes, terminalId } = await fixture()
  try {
    service.resize({ terminalId, ownerId: 'popout', cols: 55, rows: 18 })
    service.stop(terminalId, 'dock')
    service.stop(terminalId, 'popout')
    await delay(50)
    assert.deepEqual(resizes, [])
    assert.equal(service.getSnapshot(terminalId).state, 'stopping')
  } finally { service.stopAll() }
})

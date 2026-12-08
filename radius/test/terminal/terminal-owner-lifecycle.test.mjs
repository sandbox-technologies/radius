import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { build } = createRequire(require.resolve('vite/package.json'))('esbuild')
const root = resolve(import.meta.dirname, '../..')

async function fixture({ lazy = false } = {}) {
  const stubs = {
    electron: `export const handlers=new Map();export const ipcMain={handle:(channel,handler)=>handlers.set(channel,handler),on(){}};
      export const BrowserWindow={fromWebContents:()=>null};`,
    'automation-server': 'export const radiusAutomationEnvironment=()=>({});',
    'radius-cli-paths': 'export const radiusCliTerminalEnvironment=()=>({});',
    'terminal-session.ts': `export const DEFAULT_TERMINAL_INSTANCE_ID='default'; export const sessions=[];
      export const publishTerminalDataToSubscriber=()=>{},subscribeTerminalEvent=()=>{},unsubscribeTerminalEvent=()=>{},observeTerminalEvent=()=>()=>{};
      export class BrowserShellTerminalSession {
        constructor(request,path){this.snapshot={id:'pty-'+sessions.length,state:'running',projectPath:path,cols:80,rows:24};this.pauses=[];sessions.push(this)}
        start(){return this.getSnapshot()} getSnapshot(){return {...this.snapshot}} getReplayData(){return ''} getReplayCursor(){return 0}
        setOutputPaused(value){this.pauses.push(value)} stop(){this.snapshot.state='exited';return this.getSnapshot()}
      }`,
    'project-settings-service': 'export const getProjectSettingsSnapshot=()=>({effective:{scripts:{runScripts:[]}}});',
    'worktree-service': 'export const resolveSourceProjectPathForWorkspace=path=>path;',
    'workspace-activity-guard': 'export const assertWorkspaceActivityAllowed=()=>{};export const isPathWithinWorkspace=(a,b)=>a===b;',
  }
  const bundled = await build({
    absWorkingDir: root, bundle: true, write: false, platform: 'node', format: 'esm', tsconfig: 'tsconfig.test.json',
    stdin: { resolveDir: root, contents: `
      export {registerTerminalHandlers} from './src/main/lib/terminal/${lazy ? 'lazy-terminal-ipc' : 'terminal-ipc'}.ts';
      export {browserShellTerminalService} from './src/main/lib/terminal/terminal-service.ts';
      export {sessions} from './src/main/lib/terminal/terminal-session.ts';
      export {handlers} from 'electron';
    ` },
    plugins: [{ name: 'terminal-lifecycle-boundaries', setup(build) {
      build.onResolve({ filter: /^(electron)$|\/(automation-server|radius-cli-paths|terminal-session\.ts|project-settings-service|worktree-service|workspace-activity-guard)$/ },
        args => ({ path: args.path.split('/').at(-1), namespace: 'fixture' }))
      build.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: stubs[args.path], loader: 'js' }))
    } }],
  })
  const api = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}#${Math.random()}`)
  api.registerTerminalHandlers()
  const invoke = (sender, method, request) => api.handlers.get(`browser-shell:terminal:${method}`)({ sender }, request)
  return { ...api, invoke }
}

test('terminal owners release pause and ownership when their document reloads or crashes', async t => {
  for (const kind of ['reload', 'crash', 'destroy']) await t.test(kind, async () => {
    const { invoke, sessions, browserShellTerminalService: service } = await fixture()
    const sender = Object.assign(new EventEmitter(), { id: 1 })
    const survivor = Object.assign(new EventEmitter(), { id: 2 })
    const request = { projectPath: root, scopeId: 'scope', conversationId: 'conversation' }
    const first = invoke(sender, 'start', { ...request, ownerId: 'old-document' })
    assert.equal(first.success, true)
    const terminalId = first.snapshot.id
    assert.equal(invoke(survivor, 'start', { ...request, ownerId: 'other-view' }).snapshot.id, terminalId)
    invoke(sender, 'output-paused', { terminalId, ownerId: 'old-document', paused: true })
    sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
    sender.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false })
    assert.equal(sessions[0].pauses.at(-1), true, 'same-document and subframe navigations retain ownership')
    sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    assert.equal(sessions[0].pauses.at(-1), true, 'a navigation that might be cancelled does not release a live document')
    if (kind === 'reload') sender.emit('did-navigate', {})
    else sender.emit(kind === 'crash' ? 'render-process-gone' : 'destroyed', {})
    assert.equal(sessions[0].pauses.at(-1), false, 'the vanished document cannot keep output paused')
    assert.equal(service.getSnapshot(terminalId).state, 'running', 'another view retains the shared PTY')
    for (const event of ['destroyed', 'did-navigate', 'render-process-gone']) assert.equal(sender.listenerCount(event), 0)
    assert.equal(invoke(sender, 'output-paused', { terminalId, ownerId: 'old-document', paused: true }).success, false)
    const replacement = invoke(sender, 'start', { ...request, ownerId: 'replacement' })
    assert.equal(replacement.snapshot.id, terminalId)
    invoke(survivor, 'stop', { terminalId, ownerId: 'other-view' })
    invoke(sender, 'stop', { terminalId, ownerId: 'replacement' })
    assert.equal(service.getSnapshot(terminalId).state, 'exited', 'no abandoned lease can prevent explicit stop')
  })
})

test('explicit terminal stops remove the sender lifecycle listeners', async () => {
  const { invoke } = await fixture()
  const sender = Object.assign(new EventEmitter(), { id: 3 })
  for (let i = 0; i < 30; i++) {
    const request = { projectPath: root, scopeId: 'scope', ownerId: `view-${i}` }
    const started = invoke(sender, 'start', request)
    assert.equal(started.success, true)
    invoke(sender, i % 2 ? 'stop-session' : 'stop', { ...request, terminalId: started.snapshot.id })
    for (const event of ['destroyed', 'did-navigate', 'render-process-gone']) assert.equal(sender.listenerCount(event), 0)
  }
})

for (const lazy of [false, true]) for (const method of ['stop', 'stop-session']) {
test(`overlapping sessions retain independent cleanup leases (${lazy ? 'lazy' : 'direct'} ${method})`, async () => {
  const { invoke, browserShellTerminalService: service } = await fixture({ lazy })
  const sender = Object.assign(new EventEmitter(), { id: 6, isDestroyed: () => false })
  const request = { projectPath: root, ownerId: 'same-view' }
  const old = (await invoke(sender, 'start', { ...request, scopeId: 'old' })).snapshot.id
  const next = (await invoke(sender, 'start', { ...request, scopeId: 'new' })).snapshot.id
  assert.notEqual(old, next)
  assert.equal((await invoke(sender, 'start', { ...request, scopeId: 'new' })).snapshot.id, next)
  await invoke(sender, method, { ...request, terminalId: old, scopeId: 'old' })
  assert.equal(service.getSnapshot(old).state, 'exited')
  sender.emit('destroyed')
  assert.equal(service.getSnapshot(next).state, 'exited', 'stopping the old session cannot forget the new lease')
  for (const event of ['destroyed', 'did-navigate', 'render-process-gone']) assert.equal(sender.listenerCount(event), 0)
})
}

test('teardown releases every session acquired by the same view', async () => {
  const { invoke, browserShellTerminalService: service } = await fixture()
  const sender = Object.assign(new EventEmitter(), { id: 7 })
  const request = { projectPath: root, ownerId: 'same-view' }
  const ids = ['first', 'second'].map(scopeId => invoke(sender, 'start', { ...request, scopeId }).snapshot.id)
  sender.emit('render-process-gone')
  for (const id of ids) assert.equal(service.getSnapshot(id).state, 'exited')
})

test('failed or unrelated stop requests cannot forget a live terminal lease', async () => {
  for (const method of ['stop', 'stop-session']) {
    const { invoke, browserShellTerminalService: service } = await fixture()
    const sender = Object.assign(new EventEmitter(), { id: 8 })
    const request = { projectPath: root, ownerId: 'same-view', scopeId: 'live' }
    const id = invoke(sender, 'start', request).snapshot.id
    invoke(sender, method, { ...request, terminalId: 'missing', scopeId: 'not-live' })
    sender.emit('did-navigate')
    assert.equal(service.getSnapshot(id).state, 'exited')
  }
})

test('demand-loaded production handlers retain and release real terminal view leases', async () => {
  const { invoke, sessions, browserShellTerminalService: service } = await fixture({ lazy: true })
  const sender = Object.assign(new EventEmitter(), { id: 4, isDestroyed: () => false })
  const request = { projectPath: root, scopeId: 'lazy-scope', conversationId: 'lazy-conversation', ownerId: 'view' }
  const started = await invoke(sender, 'start', request)
  assert.equal(started.success, true)
  const terminalId = started.snapshot.id
  await invoke(sender, 'output-paused', { terminalId, ownerId: 'view', paused: true })
  assert.equal(sessions[0].pauses.at(-1), true)
  sender.emit('did-navigate')
  assert.equal(sessions[0].pauses.at(-1), false)
  assert.equal(service.getSnapshot(terminalId).state, 'exited')
  for (const event of ['destroyed', 'did-navigate', 'render-process-gone']) assert.equal(sender.listenerCount(event), 0)
  const replacement = await invoke(sender, 'start', { ...request, ownerId: 'replacement' })
  assert.equal(replacement.success, true)
  await invoke(sender, 'stop', { terminalId: replacement.snapshot.id, ownerId: 'replacement' })
  assert.equal(service.getSnapshot(replacement.snapshot.id).state, 'exited')
})

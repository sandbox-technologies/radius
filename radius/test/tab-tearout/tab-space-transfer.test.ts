import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

// Exercise the real IPC handler with native-window ownership and ACKs supplied by the host.
const source = readFileSync(new URL('../../src/main/features/tabs/tab-tearout.ts', import.meta.url), 'utf8')
const start = source.indexOf('  async function commitPreview(')
const end = source.indexOf('  ipcMain.handle(TEAROUT_TARGET_FAILED_CHANNEL,', start)
const executable = ts.transpileModule(source.slice(start, end), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

function fixture(targetProfile = 'profile') {
  const pending = new Map()
  const events: unknown[][] = []
  const origin = { id: 1, isDestroyed: () => false }
  const target = { id: 2, isDestroyed: () => false, getBrowserTabs: () => [{ id: 9 }, { id: 10 }],
    webContents: { send: (...args: unknown[]) => events.push(args) } }
  const session = { sourceWindowId: 1, sourceProfileId: 'profile', tab: { tabId: 7 },
    closeSourceWindow: true, crossWindowHover: null, committedCrossWindow: null,
    commitCompletion: undefined as { resolve(): void } | undefined }
  let handler!: (event: unknown, request: unknown) => Promise<void>
  vm.runInNewContext(executable, {
    ipcMain: { handle: (_channel: string, callback: typeof handler) => { handler = callback } },
    TEAROUT_PREVIEW_COMMIT_CHANNEL: 'commit', TEAROUT_PENDING_AVAILABLE_EVENT: 'available',
    tearOutPreviewSessions: new Map([['preview', session]]),
    BrowserWindow: { fromWebContents: (sender: unknown) => sender === origin ? origin : null,
      fromId: (id: number) => id === target.id ? target : null },
    prepareSpaceTarget: async () => target,
    getWindowProfileId: () => targetProfile,
    pendingAdoptions: pending,
    sessionToHoveredTargetWindowId: new Map(),
    watchAdoptionTarget: () => {},
    transferNative: undefined,
    publishTearOutTargetPresentation: () => assert.fail('Space moves must not show a drag preview'),
    createWindow: () => assert.fail('Space moves must not allocate a new window'),
    cleanupPreviewSession: () => {},
  })
  const request = { previewSessionId: 'preview', targetSpaceId: 'work', closeSourceWindow: true,
    tab: { tabId: 7, webContentsId: 7 }, sourceRevision: 3, transferToken: 'transfer' }
  return { pending, events, session, origin, request, handler }
}

test('Space transfer appends to the retained runtime and waits for native adoption without closing source', async () => {
  const f = fixture()
  let settled = false
  const completion = f.handler({ sender: f.origin }, f.request).then(() => { settled = true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, false)
  assert.equal(f.pending.get(2).insertionIndex, 2)
  assert.equal(f.pending.get(2).tab.webContentsId, 7)
  assert.equal(f.pending.get(2).sourceRevision, 3)
  assert.equal(f.session.closeSourceWindow, false)
  assert.equal(f.events.length, 1)
  const repeated = f.handler({ sender: f.origin }, f.request)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.events.length, 1)
  f.session.commitCompletion!.resolve()
  await Promise.all([completion, repeated])
  assert.equal(settled, true)
})

test('Space transfer rejects foreign source windows and different Profiles before adoption', async () => {
  const foreign = fixture()
  await assert.rejects(foreign.handler({ sender: {} }, foreign.request), /Invalid tab transfer source/)
  assert.equal(foreign.pending.size, 0)
  const otherProfile = fixture('other-profile')
  await assert.rejects(otherProfile.handler({ sender: otherProfile.origin }, otherProfile.request), /no longer available/)
  assert.equal(otherProfile.pending.size, 0)
})

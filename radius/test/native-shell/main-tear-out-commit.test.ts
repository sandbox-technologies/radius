import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

const source = readFileSync(new URL('../../src/main/features/tabs/tab-tearout.ts', import.meta.url), 'utf8')
const start = source.indexOf('  async function commitNativeAdoption(')
const end = source.indexOf('  async function commitPreview(', start)
assert.ok(start >= 0 && end > start)
const code = ts.transpileModule(source.slice(start, end), { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
} }).outputText

function fixture() {
  const calls: string[] = []
  let sourceEmpty = true, targetDestroyed = false, failTransfer = false, failPresentation = false
  const pending = { previewSessionId: 'preview', transferToken: 'token', tabs: [{ webContentsId: 11 }] }
  const pendingAdoptions = new Map<number, unknown>([[2, pending]])
  const origin = { isDestroyed: () => false, getBrowserTabs: () => sourceEmpty ? [] : [{ id: 10 }],
    close: () => calls.push('close-source') }
  const target = { id: 2, isDestroyed: () => targetDestroyed, isVisible: () => false,
    showInactive: () => calls.push('show'), webContents: { send: () => calls.push('projection-available') } }
  const session = { sourceWindowId: 1, closeSourceWindow: true, adoptionClaimed: false }
  const context = vm.createContext({ BrowserWindow: { fromId: () => origin }, pendingAdoptions,
    transferNative: async () => { calls.push('native-transfer'); if (failTransfer) throw Error('native rejection')
      return { tabIds: [11], revision: 7, sourceRevision: 4 } },
    sourceOwnsPendingTransfer: () => failTransfer,
    cleanupPreviewSession: (_id: string, _unused: unknown, outcome: string) => { calls.push(outcome); pendingAdoptions.delete(2) },
    onWindowAdopted: () => { calls.push('present'); if (failPresentation) throw Error('presentation failed') },
    TEAROUT_PENDING_AVAILABLE_EVENT: 'available',
  })
  vm.runInContext(code, context)
  const commit = () => context.commitNativeAdoption(session, target) as Promise<void>
  return { commit, calls, session, pendingAdoptions, keepSource: () => { sourceEmpty = false },
    closeTarget: () => { targetDestroyed = true }, reject: () => { failTransfer = true },
    failPresentation: () => { failPresentation = true } }
}

test('native adoption completes before any renderer observation and keeps only a projection receipt', async () => {
  const f = fixture()
  await f.commit()
  assert.deepEqual(f.calls, ['native-transfer', 'commit', 'show', 'present', 'projection-available', 'close-source'])
  assert.equal(f.session.adoptionClaimed, true)
  assert.deepEqual(JSON.parse(JSON.stringify(f.pendingAdoptions.get(2))), {
    previewSessionId: 'preview', transferToken: 'token', tabs: [{ webContentsId: 11 }],
    nativeCommit: { tabIds: [11], revision: 7, sourceRevision: 4 },
  })
})

test('native adoption preserves a populated source and never waits for its UI to detach handles', async () => {
  const f = fixture(); f.keepSource()
  await f.commit()
  assert.ok(!f.calls.includes('close-source'))
  assert.ok(f.calls.includes('commit'))
})

test('rejected native transfer cancels only while original source ownership is proven', async () => {
  const f = fixture(); f.reject()
  await assert.rejects(f.commit(), /native rejection/)
  assert.deepEqual(f.calls, ['native-transfer', 'cancel'])
  assert.equal(f.pendingAdoptions.size, 0)
})

test('presentation failure cannot roll back already committed ownership', async () => {
  const f = fixture(); f.failPresentation()
  await assert.rejects(f.commit(), /presentation failed/)
  assert.deepEqual(f.calls, ['native-transfer', 'commit', 'show', 'present'])
  assert.ok(f.pendingAdoptions.has(2))
})

test('destroyed destination does not retain a stale application handoff after native completion', async () => {
  const f = fixture(); f.closeTarget()
  await f.commit()
  assert.deepEqual(f.calls, ['native-transfer', 'commit', 'close-source'])
  assert.equal(f.pendingAdoptions.size, 0)
})

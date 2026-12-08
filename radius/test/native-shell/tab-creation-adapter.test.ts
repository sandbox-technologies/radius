import assert from 'node:assert/strict'
import test from 'node:test'
import { createMainWindowTab } from '../../src/renderer/browser-runtime/tab-creation-adapter'

function fixture() {
  const calls: { type: string; args: unknown[] }[] = []
  const ports = {
    open: async (...args: Parameters<NonNullable<Parameters<typeof createMainWindowTab>[2]>['open']>) => {
      calls.push({ type: 'open', args }); return 10
    },
    group: async (...args: Parameters<NonNullable<Parameters<typeof createMainWindowTab>[2]>['group']>) => {
      calls.push({ type: 'group', args }); return 20
    },
  }
  return { ports, calls }
}

test('generic adapter sends background and semantic after-tab intents without adopting holders', async () => {
  const f = fixture()
  assert.equal(await createMainWindowTab('https://example.test', { active: false, afterTabId: 1, expectedRevision: 7 }, f.ports), 10)
  assert.equal(f.calls.length, 1)
  assert.deepEqual(f.calls[0].args, ['https://example.test', { active: false, afterTabId: 1, expectedRevision: 7,
    focus: undefined, workspace: undefined, tabExtras: undefined }])
})

test('generic adapter resolves a native group through the main grouped capability', async () => {
  const f = fixture()
  assert.equal(await createMainWindowTab('radius://chat/', { active: false, groupId: 3, expectedRevision: 7 }, f.ports), 20)
  assert.deepEqual(f.calls, [{ type: 'group', args: ['native-3', 'radius://chat/', undefined, { active: false, expectedRevision: 7 }] }])
  await assert.rejects(createMainWindowTab(undefined, { active: true, groupId: 3, afterTabId: 1 }, f.ports))
  assert.equal(f.calls.length, 1)
})

test('workspace metadata becomes semantic intent while durable status is never supplied as authority', async () => {
  const f = fixture(), extras = { profileId: 'owned', projectPath: '/repo', projectLabel: 'Stale',
    persistenceRootPath: '/repo', workspaceKind: 'worktree' as const, workspaceId: 'durable',
    worktreeStatus: 'failed' as const, worktreeRetrying: true }
  const before = structuredClone(extras)
  await createMainWindowTab('radius://chat/', { active: false, tabExtras: extras }, f.ports)
  assert.deepEqual(f.calls[0].args[1], { active: false, afterTabId: undefined, expectedRevision: undefined, focus: undefined,
    workspace: { rootPath: '/repo', label: 'Stale', kind: 'worktree', workspaceId: 'durable', sourceProjectPath: undefined },
    tabExtras: { profileId: 'owned' } })
  assert.deepEqual(extras, before)
})

test('main rejection is propagated once without fallback or optimistic publication', async () => {
  const f = fixture(); let attempts = 0
  f.ports.open = async () => { attempts++; throw Error('native rejected') }
  await assert.rejects(createMainWindowTab(undefined, { active: true }, f.ports), /native rejected/)
  assert.equal(attempts, 1)
  assert.equal(f.calls.length, 0)
})

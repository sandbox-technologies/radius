import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import { workspaceContextIdentity } from '../../src/shared/tabs/workspace-context'

test('workspace detachment adapter sends only semantic identity and checks its one receipt', async () => {
  const commands: unknown[] = [], metadata = { opaque: 'not sent', radius: { tabExtras: { projectPath: '/repo' } } }
  let result: unknown = { tabId: 1, accepted: true, acceptedRevision: 4, acceptedLayoutRevision: 2,
    conversationId: 'chat', persistenceRootPath: 'scratch:chat', clearedEditingGroupId: 'group' }
  let failure = false
  const source = readFileSync(new URL('../../src/renderer/browser-runtime/workspace-detachment-adapter.ts', import.meta.url), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const exports = {} as typeof import('../../src/renderer/browser-runtime/workspace-detachment-adapter')
  vm.runInNewContext(code, { exports, require: (id: string) => {
    if (id === '@shared/tabs/workspace-context') return { workspaceContextIdentity }
    assert.equal(id, './window-session')
    return { getMainWindowClient: () => ({ getSnapshot: () => ({ model: { states: [{ id: 1, metadata }] } }),
      execute: async (command: unknown) => { commands.push(command); if (failure) throw Error('native rejected'); return result },
    }) }
  } })
  assert.equal((await exports.detachMainWindowWorkspace({ tabId: 1, conversationId: 'chat', profileId: 'owned' })).clearedEditingGroupId, 'group')
  assert.deepEqual(JSON.parse(JSON.stringify(commands[0])), { type: 'capability', capability: 'workspace-detachment', command: 'detach',
    argument: { tabId: 1, conversationId: 'chat', profileId: 'owned', expectedContext: workspaceContextIdentity(metadata) } })
  assert(!JSON.stringify(commands[0]).includes('not sent'))
  for (const patch of [{ accepted: false }, { acceptedRevision: -1 }, { conversationId: 'other' }, { persistenceRootPath: undefined }]) {
    result = { tabId: 1, accepted: true, acceptedRevision: 4, acceptedLayoutRevision: 2,
      conversationId: 'chat', persistenceRootPath: null, clearedEditingGroupId: null, ...patch }
    await assert.rejects(exports.detachMainWindowWorkspace({ tabId: 1, conversationId: 'chat' }), /Invalid main/)
  }
  failure = true
  const before = commands.length
  await assert.rejects(exports.detachMainWindowWorkspace({ tabId: 1 }), /native rejected/)
  assert.equal(commands.length, before + 1)
})

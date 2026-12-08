import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import type { BrowserWindowCommand } from '@inspector/browser-runtime'

test('optional automation commands submit semantic main requests and validate receipts without replay', async () => {
  const commands: BrowserWindowCommand[] = []
  let receipt: unknown, fail = false
  const source = readFileSync(new URL('../../src/renderer/browser-runtime/automation-commands.ts', import.meta.url), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const exports = {} as typeof import('../../src/renderer/browser-runtime/automation-commands')
  vm.runInNewContext(code, { exports, require: (id: string) => {
    assert.equal(id, './window-session')
    return { getMainWindowClient: () => ({ execute: async (command: BrowserWindowCommand) => {
      commands.push(command); if (fail) throw Error('native rejected'); return receipt
    } }) }
  } })
  const api = exports.mainAutomationCommands
  receipt = { groupId: 'alias', nativeGroupId: 8 }
  assert.equal(await api.createGroup(12, 'Explicit'), 'alias')
  assert.deepEqual(JSON.parse(JSON.stringify(commands.at(-1))), { type: 'capability', capability: 'tab-groups', command: 'create', argument: { tabId: 12, name: 'Explicit' } })
  receipt = { groupId: 'alias', warning: 'Durable rename succeeded; native publication rejected', nativeCommitted: false }
  assert.equal((await api.renameGroup('alias', 'New', 7)).warning, 'Durable rename succeeded; native publication rejected')
  receipt = { tabId: 12, groupId: 'alias', accepted: true }
  await api.joinGroup(12, 'alias', 0, 7)
  assert.deepEqual(JSON.parse(JSON.stringify(commands.at(-1))), { type: 'capability', capability: 'tab-groups', command: 'join', argument: { tabId: 12, groupId: 'alias', tabIndex: 0, expectedRevision: 7 } })
  receipt = { clearedEditingGroupId: null }; await api.ungroup(12, 7)
  receipt = { success: true, activeTabId: 12 }; await api.focus(12, 7)
  assert.deepEqual(JSON.parse(JSON.stringify(commands.at(-1))), { type: 'select', target: { kind: 'tab', tabId: 12 }, expectedRevision: 7 })
  receipt = { accepted: true, tabId: 12 }; await api.navigate(12, 'about:blank')
  assert.deepEqual(JSON.parse(JSON.stringify(commands.at(-1))), { type: 'navigate', tabId: 12, url: 'about:blank' })
  receipt = { closedTabIds: [12] }; assert.deepEqual((await api.close([12, 13], 7)).closedTabIds, [12])
  receipt = { success: true }; await api.separate(12, 7, 3)
  const split = { tabId: 12, targetTabId: 13, direction: 'left' as const, size: 0.3,
    activeTab: 'anchor' as const, expectedRevision: 7, expectedLayoutRevision: 3 }
  await api.split(split)
  assert.deepEqual(JSON.parse(JSON.stringify(commands.at(-1))), { type: 'capability', capability: 'splits', command: 'split', argument: split })
  const open = { tabId: 12, url: 'about:blank', direction: 'down' as const, size: 0.4,
    activeTab: 'created' as const, expectedRevision: 7, expectedLayoutRevision: 3 }
  receipt = { tabId: 14 }; assert.equal(await api.openSplit(open), 14)
  assert.deepEqual(JSON.parse(JSON.stringify(commands.at(-1))), { type: 'capability', capability: 'splits', command: 'open-url', argument: open })
  const operations = [() => api.createGroup(12, 'New'), () => api.renameGroup('alias', 'New'), () => api.joinGroup(12, 'alias'),
    () => api.ungroup(12), () => api.focus(12), () => api.navigate(12, 'about:blank'), () => api.close([12]), () => api.separate(12, 7, 3),
    () => api.split(split), () => api.openSplit(open)]
  for (const operation of operations) {
    receipt = {}; await assert.rejects(operation(), /Invalid main/)
    fail = true; const before = commands.length
    await assert.rejects(operation(), /native rejected/)
    assert.equal(commands.length, before + 1); fail = false
  }
})

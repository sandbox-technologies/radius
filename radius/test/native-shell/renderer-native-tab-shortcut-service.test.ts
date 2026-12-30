import assert from 'node:assert/strict'
import test from 'node:test'
import { getDefaultShortcutAccelerator, type BrowserShortcutId } from '../../src/shared/shortcuts/contracts.ts'

import type { NativeBrowserShellTabsSourceSnapshot } from '../../src/renderer/features/native-shell/native-browser-shell-tabs-source.ts'
import { tabSlotsFromTabIds } from '../../src/renderer/features/tabs/lib/tab-slots.ts'
import { RendererBrowserShortcutRegistry } from '../../src/renderer/lib/shortcuts/renderer-browser-shortcut-registry.ts'
import {
  RendererNativeTabShortcutService,
  type RendererNativeTabShortcutRuntime,
} from '../../src/renderer/lib/shortcuts/renderer-native-tab-shortcut-service.ts'

function tab(tabId: number, pinned = false) {
  return { tabId, pinned } as NativeBrowserShellTabsSourceSnapshot['tabs'][number]
}

function snapshot(
  overrides: Partial<NativeBrowserShellTabsSourceSnapshot> = {},
): NativeBrowserShellTabsSourceSnapshot {
  const tabs = overrides.tabs ?? [tab(1), tab(2), tab(3)]
  const activeTabId = overrides.activeTabId === undefined ? 2 : overrides.activeTabId
  return {
    activeTabId,
    tabs,
    splitLayout: overrides.splitLayout ?? tabSlotsFromTabIds(
      tabs.map((candidate) => candidate.tabId),
      activeTabId,
    ),
    addTab: overrides.addTab ?? (async () => null),
    setActiveTab: overrides.setActiveTab ?? (async () => {}),
    ...overrides,
  } as unknown as NativeBrowserShellTabsSourceSnapshot
}

function runtime(overrides: Partial<RendererNativeTabShortcutRuntime> = {}) {
  return {
    closeActiveTabFromShortcut: async () => true,
    reorderTabFromShortcut: () => true,
    runFocusedContentTerminalShortcut: () => false,
    switchToAdjacentTabSlotFromShortcut: () => true,
    switchToTabSlotFromShortcut: () => true,
    ...overrides,
  } satisfies RendererNativeTabShortcutRuntime
}

for (const stopBeforeReply of [false, true]) {
  test(`rapid close shortcuts use the next native selection; stop=${stopBeforeReply}`, async () => {
    const registry = new RendererBrowserShortcutRegistry()
    let current = snapshot({ activeTabId: 1 })
    const closed: number[] = []
    let release!: () => void
    const reply = new Promise<void>(resolve => { release = resolve })
    const service = new RendererNativeTabShortcutService(registry, runtime({
      closeActiveTabFromShortcut: async () => {
        assert.notEqual(current.activeTabId, null)
        closed.push(current.activeTabId as number)
        if (closed.length === 1) await reply
        current = snapshot({ activeTabId: 2, tabs: [tab(2), tab(3)] })
        return true
      },
    }), () => false, { reportFailure: (_id, error) => { throw error } }, {
      openNewTabSearch: async () => true,
      addTabToActiveGroupFromShortcut: async () => null,
    })
    service.update({ getSnapshot: () => current })
    registry.get('tabs.close')?.()
    registry.get('tabs.close')?.()
    assert.deepEqual(closed, [1])
    if (stopBeforeReply) service.stop()
    release()
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.deepEqual(closed, stopBeforeReply ? [1] : [1, 2])
    service.stop()
  })
}

test('every Command+number selects its native slot without terminal interception', () => {
  const registry = new RendererBrowserShortcutRegistry()
  const selected: Array<number | 'last'> = []
  const service = new RendererNativeTabShortcutService(registry, runtime({
    switchToTabSlotFromShortcut: (target) => { selected.push(target); return true },
    runFocusedContentTerminalShortcut: () => { assert.fail('Numbered shortcuts are browser-owned') },
  }), () => { assert.fail('Numbered shortcuts must not select terminal sessions') },
  { reportFailure: (id, error) => { assert.fail(`${id}: ${String(error)}`) } }, {
    openNewTabSearch: async () => false,
    addTabToActiveGroupFromShortcut: async () => null,
  })
  service.update({ getSnapshot: () => snapshot() })
  for (let number = 1; number <= 9; number += 1) {
    const id = `tabs.select-${number}` as BrowserShortcutId
    assert.equal(getDefaultShortcutAccelerator(id, 'darwin'), `Command+${number}`)
    const handler = registry.get(id)
    assert.ok(handler, id)
    handler()
  }
  assert.deepEqual(selected, [0, 1, 2, 3, 4, 5, 6, 7, 'last'])
  service.stop()
})

test('native tab shortcuts preserve local then content terminal precedence', async () => {
  const registry = new RendererBrowserShortcutRegistry()
  const calls: string[] = []
  let localHandled = true
  let contentHandled = true
  const service = new RendererNativeTabShortcutService(
    registry,
    runtime({
      closeActiveTabFromShortcut: async () => {
        calls.push('close-tab')
        return true
      },
      runFocusedContentTerminalShortcut: (action) => {
        calls.push(`content:${action}`)
        return contentHandled
      },
    }),
    (action) => {
      calls.push(`local:${action}`)
      return localHandled
    },
    { reportFailure: () => {} },
    {
      openNewTabSearch: async () => { calls.push('open-search'); return true },
      addTabToActiveGroupFromShortcut: async () => null,
    },
  )
  service.update({
    getSnapshot: () => snapshot({
      addTab: async () => {
        calls.push('add-tab')
        return 4
      },
    }),
  })

  registry.get('tabs.new')?.()
  registry.get('tabs.close')?.()
  await Promise.resolve()
  assert.deepEqual(calls, ['local:new-tab', 'local:close-tab'])

  calls.length = 0
  localHandled = false
  registry.get('tabs.new')?.()
  registry.get('tabs.close')?.()
  await Promise.resolve()
  assert.deepEqual(calls, [
    'local:new-tab',
    'content:new-tab',
    'local:close-tab',
    'content:close-tab',
  ])

  calls.length = 0
  contentHandled = false
  registry.get('tabs.new')?.()
  registry.get('tabs.close')?.()
  await Promise.resolve()
  assert.deepEqual(calls, [
    'local:new-tab',
    'content:new-tab',
    'open-search',
    'local:close-tab',
    'content:close-tab',
    'close-tab',
  ])
})

test('native close preserves pinned-tab selection policy before normal close', async () => {
  const registry = new RendererBrowserShortcutRegistry()
  const selected: number[] = []
  let closeCount = 0
  let current = snapshot({
    activeTabId: 1,
    tabs: [tab(1, true), tab(2), tab(3)],
    setActiveTab: async (tabId) => {
      selected.push(tabId)
    },
  })
  const service = new RendererNativeTabShortcutService(
    registry,
    runtime({
      closeActiveTabFromShortcut: async () => {
        closeCount += 1
        return true
      },
    }),
    () => false,
    { reportFailure: () => {} },
    {
      addTabToActiveGroupFromShortcut: async () => null,
    },
  )
  service.update({ getSnapshot: () => current })

  registry.get('tabs.close')?.()
  await Promise.resolve()
  assert.deepEqual(selected, [2])
  assert.equal(closeCount, 0)

  current = snapshot({ activeTabId: 2 })
  registry.get('tabs.close')?.()
  await Promise.resolve()
  assert.equal(closeCount, 1)

  current = snapshot({ activeTabId: null })
  registry.get('tabs.close')?.()
  await Promise.resolve()
  assert.equal(closeCount, 1)
})

test('native tab shortcuts use native slot traversal and exact movement targets', () => {
  const registry = new RendererBrowserShortcutRegistry()
  const calls: Array<{ action: string; value: unknown }> = []
  const fallbackOwner = {}
  registry.register('tabs.next', fallbackOwner, () => {
    calls.push({ action: 'fallback-next', value: null })
  }, 'feature')
  let current = snapshot()
  const service = new RendererNativeTabShortcutService(
    registry,
    runtime({
      reorderTabFromShortcut: (tabId, newIndex) => {
        calls.push({ action: 'move', value: [tabId, newIndex] })
        return true
      },
      switchToAdjacentTabSlotFromShortcut: (direction) => {
        calls.push({ action: 'adjacent', value: direction })
        return true
      },
      switchToTabSlotFromShortcut: (target) => {
        calls.push({ action: 'slot', value: target })
        return true
      },
    }),
    () => false,
    { reportFailure: () => {} },
    {
      addTabToActiveGroupFromShortcut: async () => {
        calls.push({ action: 'new-in-group', value: null })
        return 4
      },
    },
  )
  service.update({ getSnapshot: () => current })

  registry.get('tabs.previous')?.()
  registry.get('tabs.next')?.()
  registry.get('tabs.select-1')?.()
  registry.get('tabs.select-8')?.()
  registry.get('tabs.select-9')?.()
  registry.get('tabs.move-left')?.()
  registry.get('tabs.move-right')?.()
  registry.get('tabs.new-in-active-group')?.()

  assert.deepEqual(calls, [
    { action: 'adjacent', value: -1 },
    { action: 'adjacent', value: 1 },
    { action: 'slot', value: 0 },
    { action: 'slot', value: 7 },
    { action: 'slot', value: 'last' },
    { action: 'move', value: [2, 0] },
    { action: 'move', value: [2, 2] },
    { action: 'new-in-group', value: null },
  ])

  current = snapshot({ activeTabId: 1 })
  registry.get('tabs.move-left')?.()
  current = snapshot({ activeTabId: 3 })
  registry.get('tabs.move-right')?.()
  assert.equal(calls.length, 8)

  service.stop()
  assert.equal(registry.get('tabs.previous'), undefined)
  assert.equal(registry.get('tabs.close'), undefined)
  registry.get('tabs.next')?.()
  assert.deepEqual(calls.at(-1), { action: 'fallback-next', value: null })
})

test('native tab shortcut registrations retarget to the latest source', async () => {
  const registry = new RendererBrowserShortcutRegistry()
  const calls: number[] = []
  let generation = 1
  const service = new RendererNativeTabShortcutService(
    registry,
    runtime(),
    () => false,
    { reportFailure: () => {} },
    {
      openNewTabSearch: async () => { calls.push(generation); return true },
      addTabToActiveGroupFromShortcut: async () => null,
    },
  )

  service.update({
    getSnapshot: () => snapshot({ addTab: async () => { calls.push(1); return 1 } }),
  })
  registry.get('tabs.new')?.()
  await Promise.resolve()
  generation = 2
  service.update({
    getSnapshot: () => snapshot({ addTab: async () => { calls.push(2); return 2 } }),
  })
  registry.get('tabs.new')?.()
  await Promise.resolve()

  assert.deepEqual(calls, [1, 2])
})

test('Copy Link shortcut copies the active page URL once and reports failures', async () => {
  assert.equal(getDefaultShortcutAccelerator('tabs.copy-url', 'darwin'), 'CommandOrControl+Shift+C')
  const registry = new RendererBrowserShortcutRegistry()
  let copies = 0
  let fail = false
  const failures: Array<[BrowserShortcutId, unknown]> = []
  const service = new RendererNativeTabShortcutService(registry, runtime(), () => false, {
    reportFailure: (id, error) => { failures.push([id, error]) },
  }, {
    openNewTabSearch: async () => true,
    addTabToActiveGroupFromShortcut: async () => null,
  })
  service.update({
    getSnapshot: () => snapshot({
      copyCurrentUrl: async () => {
        copies += 1
        if (fail) throw new Error('clipboard unavailable')
      },
    }),
  })

  registry.get('tabs.copy-url')?.()
  assert.equal(copies, 1)

  fail = true
  registry.get('tabs.copy-url')?.()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(copies, 2)
  assert.equal(failures.length, 1)
  assert.equal(failures[0]?.[0], 'tabs.copy-url')

  service.stop()
  assert.equal(registry.get('tabs.copy-url'), undefined)
})

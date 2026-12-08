import assert from 'node:assert/strict'
import test from 'node:test'
import { createWindowForExtensionRequest, type ExtensionWindowCreateDependencies, type ExtensionWindowCreateOptions } from '../../src/main/features/browser-extensions/window-create'

function fixture() {
  const created: ExtensionWindowCreateOptions[] = [], transfers: unknown[] = []
  let destroyed = false
  const tabs: Array<{ id: number }> = []
  const target = { id: 20, getBrowserTabs: () => tabs, destroy: () => { destroyed = true } }
  const dependencies: ExtensionWindowCreateDependencies = {
    createWindow: options => { created.push(options ?? {}); return target },
    defaultUrl: 'radius://newtab',
    getWindowsForProfile: () => [{ id: 10, getBrowserTabs: () => [{ id: 101, webContentsHandleId: 11 }] }],
    transferTab: (window, source) => { transfers.push({ window: window.id, source }); tabs.push({ id: 101 }) },
  }
  return { dependencies, created, transfers, tabs, destroyed: () => destroyed }
}

test('extension windows.create(tabId) synchronously transfers into an empty native window', () => {
  const f = fixture()
  assert.deepEqual(createWindowForExtensionRequest('profile', { tabId: 101 }, f.dependencies), { windowId: 20 })
  assert.deepEqual(f.created[0].browserTabSessionWindow, { version: 3, tabs: [], groups: [], activeTabId: null })
  assert.deepEqual(f.transfers, [{ window: 20, source: { browserTabId: 101, sourceWindowId: 10, webContentsId: 11 } }])
  assert.equal(f.destroyed(), false)
})

test('extension transfer failure closes only the new empty destination, never a committed one', () => {
  for (const committed of [false, true]) {
    const f = fixture()
    f.dependencies.transferTab = () => { if (committed) f.tabs.push({ id: 101 }); throw Error('transfer failed') }
    assert.deepEqual(createWindowForExtensionRequest('profile', { tabId: 101 }, f.dependencies), { error: 'transfer failed' })
    assert.equal(f.destroyed(), !committed)
  }
})

test('extension URL creation retains normal restoration while unknown source IDs create no window', () => {
  const f = fixture()
  assert.ok(createWindowForExtensionRequest('profile', { tabId: 99 }, f.dependencies).error)
  assert.equal(f.created.length, 0)
  assert.deepEqual(createWindowForExtensionRequest('profile', { urls: ['https://example.test'] }, f.dependencies), { windowId: 20 })
  assert.equal(f.created[0].browserTabSessionWindow?.tabs[0].url, 'https://example.test')
  assert.equal(f.transfers.length, 0)
})

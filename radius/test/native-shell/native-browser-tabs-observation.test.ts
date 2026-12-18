import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import test from 'node:test'
import ts from 'typescript'
import * as windowLifetime from '../../src/main/browser-runtime/window-lifetime'
import * as contracts from '../../src/shared/native-browser/contracts'

test('legacy native tab handlers serialize only explicit reads, not unsolicited per-tab event broadcasts', () => {
  const app = new EventEmitter(), handlers = new Map<string, (event: unknown) => unknown>()
  let reads = 0, sends = 0
  const tab = { id: 7, title: 'Initial', url: 'https://example.test/' }
  const window = Object.assign(new EventEmitter(), { id: 1, isDestroyed: () => false,
    webContents: { send() { sends++ } },
    getBrowserTabs: () => { reads++; return [tab] },
    getBrowserSurfaceTabs: () => [], getBrowserTabGroups: () => [],
  })
  const source = readFileSync(new URL('../../src/main/features/native-browser/native-browser-tabs.ts', import.meta.url), 'utf8')
  const exports = {} as typeof import('../../src/main/features/native-browser/native-browser-tabs')
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText, { exports, require: (name: string) => {
    if (name === 'electron') return { app, BrowserWindow: { getAllWindows: () => [window], fromWebContents: () => window },
      ipcMain: { handle: (channel: string, handler: (event: unknown) => unknown) => handlers.set(channel, handler) } }
    if (name === '@shared/native-browser/contracts') return contracts
    if (name === '../../browser-runtime/window-lifetime') return windowLifetime
    if (name.includes('profile-registry') || name.includes('profile-window-manager')) return {}
    throw Error('Unexpected dependency: ' + name)
  } })
  exports.registerNativeBrowserTabsHandlers()
  for (let i = 0; i < 70; i++) for (const name of ['browser-tab-created', 'browser-tab-activated',
    'browser-tab-loading-changed', 'browser-tab-updated', 'browser-tab-navigated', 'browser-tabs-changed']) window.emit(name)
  assert.equal(reads, 0)
  assert.equal(sends, 0)
  const read = () => handlers.get(contracts.NATIVE_BROWSER_TABS_GET_SNAPSHOT_CHANNEL)!({ sender: window.webContents }) as {
    tabs: { id: number; title: string }[]
  }
  assert.equal(read().tabs[0].id, 7)
  tab.title = 'Updated'
  assert.equal(read().tabs[0].title, 'Updated', 'explicit compatibility API remains live')
  assert.equal(reads, 2)
  assert.equal(window.listenerCount('closed'), 1)
  app.emit('browser-window-created', {}, window)
  assert.equal(window.listenerCount('closed'), 1, 'lifetime cleanup remains idempotent')
})

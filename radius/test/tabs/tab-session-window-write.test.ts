import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test, { type TestContext } from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

import * as equivalence from '../../src/main/features/tabs/tab-session-equivalence'
import * as liveTabIds from '../../src/shared/tabs/live-browser-tab-ids'
import * as tabSession from '../../src/shared/tabs/tab-session'
import {
  TAB_SESSION_SAVE_CHANNEL,
  upsertProfileWindowSession,
  type BrowserShellProfileTabSessionSnapshot,
  type BrowserShellProfileWindowSession,
} from '../../src/shared/tabs/tab-session'

// The store talks to Electron's session, so it is loaded with stand-ins for
// Electron and the profile registry and driven through its save handler, the
// way the renderer saves one window's tabs.
const require = createRequire(import.meta.url)
const STORE_PATH = 'src/main/features/tabs/tab-session-store.ts'

type SaveHandler = (event: { sender: unknown }, snapshot: unknown) => boolean | Promise<boolean>

function windowSession(id: string, tabId: string): BrowserShellProfileWindowSession {
  return {
    id,
    updatedAt: 1,
    activeTabId: tabId,
    tabs: [{ id: tabId, url: `https://${tabId}.test/`, title: tabId, favicons: [] }],
    groups: [],
  } as BrowserShellProfileWindowSession
}

function savedProfile(): BrowserShellProfileTabSessionSnapshot {
  return {
    version: 3,
    windows: [windowSession('window-1', 'work'), windowSession('space-2', 'personal')],
    lastActiveWindowId: 'window-1',
  }
}

function setup(t: TestContext, initial: unknown, nativeSave?: () => Promise<boolean>) {
  const root = mkdtempSync(join(tmpdir(), 'radius-tab-session-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const native = {
    stored: initial,
    /** How many upcoming reads fail, as a native read error would. */
    failReads: 0,
    windowWrites: 0,
    clears: 0,
  }
  const browserSession = {
    getBrowserTabSession() {
      if (native.failReads > 0) {
        native.failReads -= 1
        throw new Error('native tab session read failed')
      }
      return native.stored
    },
    setBrowserTabSessionWindow(
      window: BrowserShellProfileWindowSession,
      options: { active?: boolean; maxWindows?: number; updatedAt?: number },
    ) {
      native.windowWrites += 1
      const previous = tabSession.normalizeBrowserShellProfileTabSessionSnapshot(native.stored)
      native.stored = upsertProfileWindowSession(previous, window.id, window, options)
    },
    setBrowserTabSession(snapshot: unknown) {
      native.stored = snapshot
    },
    clearBrowserTabSession() {
      native.clears += 1
      native.stored = null
    },
  }

  const handlers = new Map<string, SaveHandler>()
  const failures: unknown[][] = []
  const quiet = { ...console, warn() {}, error() {} }
  const dependencies: Record<string, unknown> = {
    electron: {
      app: { getPath: () => root },
      BrowserWindow: { fromWebContents: () => nativeSave ? {id:1,isDestroyed:()=>false} : null },
      ipcMain: { handle: (channel: string, handler: SaveHandler) => handlers.set(channel, handler) },
      session: { fromPartition: () => browserSession },
    },
    fs: require('node:fs'),
    path: require('node:path'),
    '@shared/tabs/tab-session': tabSession,
    '@shared/tabs/live-browser-tab-ids': liveTabIds,
    '@main/features/tabs/tab-session-equivalence': equivalence,
    '@main/features/profiles/registry/profile-registry': {
      getProfileRegistry: () => ({
        getDefaultProfileId: () => 'default',
        getProfile: () => ({ id: 'default', partition: 'persist:default' }),
      }),
    },
    '@main/features/profiles/window-manager/profile-space-presentation': {},
    '@main/lib/observability/operation': { observeSyncOperation: (_name: string, run: () => unknown) => run() },
    './tab-session-monitor': {
      reportTabSessionFailure: (...args: unknown[]) => { failures.push(args) },
      reportTabSessionSuccess() {},
    },
  }
  const output = ts.transpileModule(readFileSync(resolve(import.meta.dirname, '../..', STORE_PATH), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const module = { exports: {} as typeof import('../../src/main/features/tabs/tab-session-store') }
  runInNewContext(output, {
    module,
    exports: module.exports,
    console: quiet,
    performance,
    require(id: string) {
      if (Object.hasOwn(dependencies, id)) return dependencies[id]
      throw new Error(`Unexpected dependency: ${id}`)
    },
  }, { filename: STORE_PATH })
  module.exports.registerTabSessionHandlers(() => null, {saveNativeWindow:nativeSave})

  const saveWindow = (tabId: string) => handlers.get(TAB_SESSION_SAVE_CHANNEL)!({ sender: null }, {
    version: 3,
    activeTabId: tabId,
    tabs: [{ id: tabId, url: `https://${tabId}.test/`, title: tabId, favicons: [] }],
    groups: [],
  })
  const storedWindowIds = () =>
    tabSession.normalizeBrowserShellProfileTabSessionSnapshot(native.stored)?.windows.map(window => window.id) ?? []
  const saveRaw = (snapshot: unknown) => handlers.get(TAB_SESSION_SAVE_CHANNEL)!({sender:null}, snapshot)
  return { native, failures, saveWindow, storedWindowIds, saveRaw }
}

test('managed windows never write legacy renderer payloads over the native owner', async t => {
  let drains = 0
  const store = setup(t, savedProfile(), async () => { drains++; return true })
  assert.equal(await store.saveRaw({get version() {throw new Error('Renderer payload must not be read')}}), true)
  assert.equal(drains, 1)
  assert.equal(store.native.windowWrites, 0)
})

test('a declined native policy cannot fall back to a renderer snapshot', async t => {
  const store = setup(t, savedProfile(), async () => false)
  assert.equal(await store.saveWindow('forbidden'), false)
  assert.equal(store.native.windowWrites, 0)
  assert.deepEqual(store.storedWindowIds(), ['window-1', 'space-2'])
})

test('saving one window keeps the other saved windows of the profile', (t) => {
  const store = setup(t, savedProfile())

  assert.equal(store.saveWindow('work-next'), true)

  assert.equal(store.native.windowWrites, 1)
  assert.equal(store.native.clears, 0)
  assert.deepEqual(store.storedWindowIds().sort(), ['space-2', 'window-1'])
  const saved = tabSession.normalizeBrowserShellProfileTabSessionSnapshot(store.native.stored)
  assert.deepEqual(saved?.windows.find(window => window.id === 'window-1')?.tabs.map(tab => tab.id), ['work-next'])
})

test('a window save leaves the saved session alone when it cannot be read first', (t) => {
  const store = setup(t, savedProfile())
  const before = structuredClone(store.native.stored)
  // The reads before the write fail; a read after it would work again. Taking
  // the failed read for an empty session would make the write look wrong and
  // roll it back by clearing every saved window.
  store.native.failReads = 2

  assert.equal(store.saveWindow('work-next'), false)

  assert.equal(store.native.windowWrites, 0, 'nothing may be written without the previous session')
  assert.equal(store.native.clears, 0, 'the saved session must not be cleared')
  assert.deepEqual(store.native.stored, before)
  assert.deepEqual(store.storedWindowIds().sort(), ['space-2', 'window-1'])

  // Once the session reads again, saving works as usual.
  assert.equal(store.saveWindow('work-next'), true)
  assert.deepEqual(store.storedWindowIds().sort(), ['space-2', 'window-1'])
})

test('a stored value that is not a tab session does not block saving', (t) => {
  const store = setup(t, { version: 1, tabs: 'not a session' })

  assert.equal(store.saveWindow('work-next'), true)

  assert.deepEqual(store.storedWindowIds(), ['window-1'])
})

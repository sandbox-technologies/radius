import { app, BrowserWindow, ipcMain, session } from 'electron'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { SpaceRegistry } from '../../../src/main/features/profiles/registry/space-registry'
import { createSpaceSessionRouter } from '../../../src/main/features/profiles/window-manager/space-session-store'
import { ProfileSpacesController } from '../../../src/main/features/profiles/window-manager/profile-spaces-controller'
import { preparedSpaceHasContent } from '../../../src/main/features/profiles/window-manager/prepared-space-session'
import * as store from '../../../src/main/features/tabs/tab-session-store'
import * as update from '../../../src/main/features/tabs/update-restart-restore'
import { reportTabSessionFailure, reportTabSessionFlushResult } from '../../../src/main/features/tabs/tab-session-monitor'
import { TAB_SESSION_FLUSH_COMPLETE_CHANNEL, TAB_SESSION_FLUSH_REQUEST_EVENT } from '../../../src/shared/tabs/tab-session'
import type { BrowserShellTabSessionSnapshot } from '../../../src/shared/tabs/tab-session'
import { flushBrowserSessionsBeforeQuit } from '../../../src/main/windows/browser-session-quit'
import { flushSessionsStorage, liveWindowSessions } from '../../../src/main/lib/storage/durable-state-flush'
import { loadSpaceSessionRouting } from './space-session-routing-harness'

const dir = process.env.RADIUS_SESSION_TEST_DIR!
const root = process.env.RADIUS_SESSION_TEST_ROOT!
const phase = process.env.RADIUS_SESSION_TEST_PHASE!
const report: Record<string, unknown> = { phase, passed: false, electron: process.versions.electron }
const events: unknown[] = []
Object.assign(globalThis, { __sessionTestSentry: { logger: { info() {}, warn() {}, error() {} }, addBreadcrumb: (data: unknown) => events.push(data), captureMessage: (message: string, data: unknown) => events.push({ message, data }) } })
app.setPath('userData', join(dir, 'owned-profile'))
app.getVersion = () => phase === 'seed' ? 'before-update' : 'after-update'
app.on('window-all-closed', () => {})
const timeout = setTimeout(() => finish(new Error('Session restore fixture timed out')), 45_000)

async function finish(error?: unknown) {
  clearTimeout(timeout)
  if (error) report.error = String(error instanceof Error ? error.stack : error)
  report.passed = !error
  report.events = events
  writeFileSync(join(dir, `${phase}.json`), JSON.stringify(report, null, 2))
  for (const window of BrowserWindow.getAllWindows()) window.destroy()
  // A normal process exit flushes the actual Profile session preferences.
  app.exit(error ? 1 : 0)
}

app.whenReady().then(async () => {
  app.setActivationPolicy('accessory')
  assert.equal(process.versions.electron, process.env.RADIUS_EXPECTED_ELECTRON_VERSION)
  const profiles = ['default', 'work'].map(id => ({ id, name: id, avatar: '', partition: `persist:session-test-${id}`, createdAtMs: 1 }))
  const profileRegistry = { getProfile: (id: string) => profiles.find(p => p.id === id), getDefaultProfileId: () => 'default', markOpened() {} }
  Object.assign(globalThis, { __sessionTestProfileRegistry: profileRegistry })
  const catalog = join(dir, 'catalog.json')
  const registry = new SpaceRegistry({ profiles: () => profiles,
    load: () => existsSync(catalog) ? JSON.parse(readFileSync(catalog, 'utf8')) : null,
    save: data => writeFileSync(catalog, JSON.stringify(data)),
  })
  const research = phase === 'seed' ? registry.create({ profileId: 'work', name: 'Prepared', color: 'purple' })
    : registry.list().find(space => space.id !== space.profileId)!
  const makeSaved = (id: string, count: number, offset: number): Electron.BrowserTabSessionWindow => ({ id, updatedAt: offset,
    tabs: Array.from({ length: count }, (_, i) => ({ id: `${id}-${i}`, browserTabId: offset + i + 1,
      url: `data:text/html,<title>Session ${offset}-${i}</title>`, restoreDisposition: i === 0 ? 'immediate' : 'on-demand',
      ...(count === 99 && i < 90 ? { groupId: `group-${Math.floor(i / 6)}` } : {}),
      ...(count === 99 && i === 98 ? { pinned: true } : {}),
    })), groups: count === 99 ? Array.from({ length: 15 }, (_, i) => ({ id: `group-${i}`, name: `Group ${i}`,
      color: 'blue', collapsed: false, createdAt: 1, tabIds: Array.from({ length: 6 }, (_, j) => `${id}-${i * 6 + j}`) })) : [],
    activeTabId: `${id}-0`, ...(count === 99 ? { layout: { slots: [{ id: 'split', root: { kind: 'split', id: 'root', axis: 'horizontal', children: [
      { kind: 'leaf', id: 'left', tabId: `${id}-0` }, { kind: 'leaf', id: 'right', tabId: `${id}-1` },
    ] } }], activeSlotId: 'split', focusedCellId: 'right' } } : {}),
  })
  if (phase === 'seed') {
    const personal = [makeSaved('legacy-large', 99, 100), ...[1, 1, 1, 2, 1].map((count, i) => makeSaved(`legacy-small-${i}`, count, 1000 + i * 10))]
    const work = Array.from({ length: 5 }, (_, i) => makeSaved(registry.newWindowSessionId('work'), 1, 2000 + i * 10))
    for (const [profileId, windows, active] of [['default', personal, personal[0].id], ['work', work, work[4].id]] as const) {
      const native = session.fromPartition(profileRegistry.getProfile(profileId)!.partition)
      native.setBrowserTabSession({ version: 3, windows, lastActiveWindowId: active })
    }
    writeFileSync(join(dir, 'selection.json'), JSON.stringify('work'))
  }
  const router = createSpaceSessionRouter({ spaces: () => registry.list(), spaceForSession: (profile, id) => registry.spaceForSession(profile, id),
    readProfile: store.readTabSessionProfile, newSessionId: id => registry.newWindowSessionId(id) })
  const windows: BrowserWindow[] = [], loads = new Map<number, Promise<void>>(), windowProfiles = new Map<number, string>()
  const hosts = new Map<number, BrowserWindow>(), spaceIds = new Map<number, string>(), unpersisted = new Set<number>()
  const renderer = readFileSync(join(dir, 'renderer.cjs'), 'utf8')
  const context: Record<string, unknown> = { ...store, ...update, console, performance, process, startupDebug() {},
    recordUpdateRestartReadiness() {}, spaceRegistry: registry, reportTabSessionFailure, reportTabSessionFlushResult,
    hasNativeBrowserShellMounted: () => true,
    quitDiagnostics: { setPhase() {}, record() {}, step: (_name: string, work: () => unknown) => work() },
    externalLinkWindowHistory: { observe() {} },
    ipcMain, setTimeout, clearTimeout, TAB_SESSION_FLUSH_COMPLETE_CHANNEL, TAB_SESSION_FLUSH_REQUEST_EVENT,
    flushBrowserSessionsBeforeQuit, flushSessionsStorage, liveWindowSessions,
    getSpaceSessionRouter: () => router, profileRegistry,
    profileWindowManager: { getWindowProfileId: (id: number) => windowProfiles.get(id), registerWindow: (profile: string, window: BrowserWindow) => windowProfiles.set(window.id, profile) },
    BrowserWindow, resolveProfileId: (id?: string) => id ?? 'default',
    deletingProfileId: null,
    // This hidden persistence fixture supplies its own presentation boundary;
    // the stable-host and full-app fixtures cover neutral physical hosts.
    ensureBrowserPresentationSurface() {},
    readLastActiveSpace: () => JSON.parse(readFileSync(join(dir, 'selection.json'), 'utf8')),
    waitForRestoredBrowserWindowExtensions: async () => {}, profileIdShouldPersistBrowserState: () => true,
    spaceIdsByWindow: spaceIds, speculativeSpaceWindows: new Set(), unpersistedSpaceWindows: unpersisted,
    stableProfileWindowEnabled: true, getWindowContext: () => ({ mode: 'browser' }), preparedSpaceHasContent,
    withProfileNewtabOverride: () => null, refreshApplicationMenu() {},
    profileSpaceHost: (window: BrowserWindow) => hosts.get(window.id) ?? window,
    attachProfileSpacePresentation: (source: BrowserWindow, target: BrowserWindow) => {
      const host = hosts.get(source.id) ?? source
      assert.equal(target.setBrowserWindowPresentationHost(host), true)
      hosts.set(target.id, host)
    },
    createManagedWindow: (options: { profileId: string; browserTabSessionWindow?: BrowserShellTabSessionSnapshot; tabSessionWindowId: string; beforeLoad(window: BrowserWindow): void }) => {
      const profile = profileRegistry.getProfile(options.profileId)!
      const window = new BrowserWindow({ show: false, width: 800, height: 600, profilePersistentTabs: false,
        browserTabSessionWindow: options.browserTabSessionWindow,
        browserTabSessionOptions: { partition: profile.partition, maxTabs: options.browserTabSessionWindow?.tabs.length || 1 },
        webPreferences: { partition: profile.partition, contentviewTag: true, nodeIntegration: true, contextIsolation: false, sandbox: false },
      })
      windows.push(window)
      store.assignTabSessionWindowId(window.id, options.tabSessionWindowId)
      options.beforeLoad(window)
      loads.set(window.id, window.loadURL('data:text/html,<title>Isolated session restore</title>')
        .then(() => window.webContents.executeJavaScript(renderer)))
      return window
    },
  }
  const api = loadSpaceSessionRouting(context, join(root, 'src/main/index.ts'), ['requestTabSessionFlush', 'flushTabSessionForWindow'])
  if (phase === 'seed' && process.env.RADIUS_SESSION_TEST_INITIAL_UPDATE_INTENT === '1') {
    context.consumeUpdateRestartRestoreIntent = () => ({ createdAt: Date.now(), windows: store.readTabSessionWindows('work').slice(1).map(saved => ({
      profileId: 'work', tabSessionWindowId: saved.id, snapshot: { version: 3, ...saved },
    })) })
  }
  if (phase === 'seed' && process.env.RADIUS_SESSION_TEST_PARTIAL_INITIAL_ROOTS === '1') {
    context.readTabSessionWindows = (profileId: string) => store.readTabSessionWindows(profileId).slice(1)
  }
  const controller = new ProfileSpacesController<BrowserWindow>({ spaceId: window => spaceIds.get(window.id) ?? null,
    hasSpace: id => Boolean(registry.get(id)), create: (id, source) => api.createSpaceRuntime(id, source),
    ready: async window => { await loads.get(window.id) },
    present: async (source, target) => { assert.equal((hosts.get(source.id) ?? source).presentBrowserViewportSource(target), true) },
    selected: id => writeFileSync(join(dir, 'selection.json'), JSON.stringify(id)),
    collection: { ids: () => registry.list().map(space => space.id), create: (id, source) => api.createSpaceRuntime(id, source, true),
      claimed: window => api.claimSpaceSession(window), discard: window => window.destroy(), changed() {} },
  })
  context.profileSpaces = controller
  store.registerTabSessionHandlers(id => windowProfiles.get(id) ?? null, {
    shouldPersistWindow: api.shouldPersistWindowTabSession,
    shouldSkipWindowSnapshot: api.shouldSkipPreparedSpaceSnapshot,
    didPersistWindow: api.didPersistWindowTabSession,
  })
  const savedSelectedBeforeRestore = store.readTabSessionProfile('work')!.windows
  await api.restoreInitialBrowserWindows()
  const roots = windows.filter(window => !hosts.has(window.id))
  // Match the first-show barrier: prepare every catalog Space on every surface.
  await Promise.all(roots.map(window => controller.prepareAllSpaces(window)))
  assert.equal(windows.length, roots.length * registry.list().length, 'Every surface retains all catalog Spaces')
  await Promise.all(loads.values())
  assert(windows.every(window => !window.isVisible()), 'All runtime verification must remain hidden')
  const savedInactive = store.readTabSessionProfile('default')!.windows.map(saved => saved.id).sort()
  const reachableInactive = windows.filter(window => spaceIds.get(window.id) === 'default').map(window => store.getTabSessionWindowId(window.id)).filter(id => savedInactive.includes(id!)).sort()
  report.savedInactive = savedInactive
  report.reachableInactive = reachableInactive
  report.logicalRoots = windows.filter(window => !hosts.has(window.id)).length
  assert.deepEqual(reachableInactive, savedInactive, 'Every saved inactive Space session must be reachable after startup')
  if (phase === 'seed') {
    const savedSelected = savedSelectedBeforeRestore
    report.selectedSavedCount = savedSelected.length
    for (const saved of savedSelected) {
      const restored = windows.find(window => store.getTabSessionWindowId(window.id) === saved.id)
      assert(restored, 'Every saved selected-Space session needs its own runtime')
      assert.equal(restored.getBrowserTabs().length, saved.tabs.length, 'Recovered roots must restore native tabs, not empty placeholders')
      const urls = await restored.webContents.executeJavaScript('window.webContents.getCurrentWindowSnapshot().states.map(tab => tab.url)')
      assert.deepEqual(urls, saved.tabs.map(tab => tab.url))
    }
  }
  const large = windows.find(window => store.getTabSessionWindowId(window.id) === 'legacy-large')!
  assert(large, 'The actual main selector must supply the large session to Electron')
  assert.equal(large.getBrowserTabs().length, 99)
  assert.equal(large.getBrowserTabGroups().length, 15)
  assert.equal(large.getBrowserTabs().filter(tab => tab.pinned).length, 1)
  const nativeLayout = await large.webContents.executeJavaScript('window.webContents.getCurrentWindowSnapshot().layout')
  assert(nativeLayout.slots.some((slot: { root: { kind: string } }) => slot.root.kind === 'split'), 'The native model retains the saved split')
  assert(store.readTabSessionProfile('default')!.windows.find(saved => saved.id === 'legacy-large')!
    .layout!.slots.some(slot => slot.root.kind === 'split'), 'Persistence retains the split alongside the native pin-band ordering')
  assert.equal(new Set(windows.map(window => store.getTabSessionWindowId(window.id))).size, windows.length)
  report.windowCount = windows.length
  report.largeTabs = large.getBrowserTabs().length
  report.largeGroups = large.getBrowserTabGroups().length
  report.nativeSplit = true
  report.unpersistedCount = unpersisted.size
  const nativeIdsPath = join(dir, 'native-ids.json')
  const nativeIds = large.getBrowserTabs().map(tab => tab.id).sort((a, b) => a - b)
  if (phase === 'seed') writeFileSync(nativeIdsPath, JSON.stringify(nativeIds))
  else assert.deepEqual(nativeIds, JSON.parse(readFileSync(nativeIdsPath, 'utf8')), 'Native tab identities survive restart')
  const updateUrl = 'data:text/html,<title>Pending before update</title>'
  const quitUrl = 'data:text/html,<title>Pending before ordinary quit</title>'
  const addPendingTab = async (window: BrowserWindow, url: string, quit: () => Promise<void>) => {
    const before = await window.webContents.executeJavaScript(`window.sessionRestoreTest.addPendingTab(${JSON.stringify(url)}, ${JSON.stringify(profiles[1].partition)})`)
    assert.equal(before.lastDelay, 350, 'Use the production save debounce')
    const sessionId = store.getTabSessionWindowId(window.id)!
    assert(!store.readTabSessionSnapshot('work', sessionId)?.tabs.some(tab => tab.url === url), 'Mutation must still be unsaved before shutdown')
    await quit()
    const after = await window.webContents.executeJavaScript('window.sessionRestoreTest.stats()')
    assert.equal(after.timerRuns, before.timerRuns, 'Shutdown must save before the debounce timer fires')
    assert.equal(after.flushes, before.flushes + 1, 'The production main flush must reach this renderer')
    assert(after.saves > before.saves, 'The renderer must acknowledge a completed save')
    assert(store.readTabSessionSnapshot('work', sessionId)!.tabs.some(tab => tab.url === url), 'Final flush persists the live mutation')
    report.pendingMutationSavedByFlush = true
  }
  let background: BrowserWindow
  if (phase === 'seed') {
    const source = hosts.get(large.id)!
    assert.equal(source, windows.filter(window => !hosts.has(window.id)).at(-1), 'Foreground legacy source gets the last-active session')
    await controller.switchTo(source, 'default')
    const prepared = windows.find(window => hosts.get(window.id) === source && spaceIds.get(window.id) === research.id)!
    const blank = { version: 3, tabs: [{ id: 'blank', url: 'radius://chat/', metadata: { radius: { tabExtras: { profileId: 'work' } } } }],
      groups: [], activeTabId: 'blank', layout: { slots: [{ id: 'slot', root: { id: 'leaf', kind: 'leaf', tabId: 'blank' } }], activeSlotId: 'slot', focusedCellId: 'leaf' } }
    assert.equal(await prepared.webContents.executeJavaScript(`require('electron').ipcRenderer.invoke('browser-shell:tabs:session:save', ${JSON.stringify(blank)})`), true)
    assert.equal(store.readTabSessionSnapshot('work', store.getTabSessionWindowId(prepared.id)), null)
    writeFileSync(join(dir, 'background-session.json'), JSON.stringify(store.getTabSessionWindowId(prepared.id)))
    background = prepared
    assert(unpersisted.has(prepared.id), 'Final flush must promote background work in a prepared Space')
    await addPendingTab(prepared, updateUrl, () => api.prepareUpdateRestartBrowserRestore('after-update'))
    assert(!unpersisted.has(prepared.id))
    const intent = JSON.parse(readFileSync(join(dir, 'owned-profile/browser-shell/update-restart-restore.json'), 'utf8'))
    assert.equal(intent.windows.length, 6, 'Only logical surfaces become visible update roots')
    assert(intent.windows.some((entry: { tabSessionWindowId: string }) => entry.tabSessionWindowId === 'legacy-large'))
    report.updateRoots = intent.windows.length
    report.backgroundPromotion = true
  } else {
    assert(!existsSync(join(dir, 'owned-profile/browser-shell/update-restart-restore.json')), 'The update intent is consumed once')
    const backgroundId = JSON.parse(readFileSync(join(dir, 'background-session.json'), 'utf8'))
    background = windows.find(window => store.getTabSessionWindowId(window.id) === backgroundId)!
    assert(background)
    assert.equal(background.getBrowserTabs().length, phase === 'update' ? 2 : 3)
    const urls = await background.webContents.executeJavaScript('window.webContents.getCurrentWindowSnapshot().states.map(tab => tab.url)')
    assert(urls.includes(updateUrl), 'Unsaved update-time mutation survives a separate Electron process')
    if (phase === 'ordinary') assert(urls.includes(quitUrl), 'Unsaved quit-time mutation survives a separate Electron process')
    const owner = hosts.get(background.id) ?? background
    assert.equal(controller.activeWindowFor(owner), large, 'Background work stays attached to its original logical surface')
    report.backgroundRestored = true
    if (phase === 'update') await addPendingTab(background, quitUrl, () => api.prepareAppQuit())
    else await api.prepareAppQuit()
  }
  report.finalFlush = phase === 'seed' ? 'update' : 'quit'
  report.backgroundTabs = store.readTabSessionSnapshot('work', store.getTabSessionWindowId(background.id))!.tabs.length
  for (const window of windows) {
    const stats = await window.webContents.executeJavaScript('window.sessionRestoreTest.stats()')
    assert.equal(stats.lastFlushOk, true, `Final renderer flush failed for ${store.getTabSessionWindowId(window.id)}`)
  }
  for (const profile of profiles) await session.fromPartition(profile.partition).cookies.flushStore()
}).then(() => finish(), finish)

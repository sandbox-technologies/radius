import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, session } from 'electron'
import { SpaceRegistry } from '../../../src/main/features/profiles/registry/space-registry'
import { attachImportedSpace } from '../../../src/main/features/profiles/import/browser-import-spaces'
import { importedTabsSnapshotToTabSessionSnapshot, IMPORTED_STARTUP_WINDOW_ID } from '../../../src/shared/profiles/imported-tabs-session'
import { planImportedTabsForStartup } from '../../../src/shared/profiles/imported-tabs-startup'
import { readTabSessionProfile, writeTabSessionProfileSnapshot } from '../../../src/main/features/tabs/tab-session-store'
import { compareTabSessionSnapshots } from '../../../src/main/features/tabs/tab-session-equivalence'
import { BrowserImportReceiptStore, importPlanFingerprint, reuseImportResult, storeImportResult } from '../../../src/main/features/profiles/import/browser-import-receipts'
import { fingerprintImportedNativeSession } from '../../../src/main/features/profiles/import/browser-import-receipts-runtime'
import { planBrowserImport } from '../../../src/main/features/profiles/import/browser-import-plan'
import { importChromiumBookmarksToProfile } from '../../../src/main/features/profiles/import/chromium-bookmark-import'
import { SpaceSessionRouter } from '../../../src/main/features/profiles/window-manager/space-session-router'
import { ensureGettingStartedTabGroup } from '../../../src/main/features/nux/getting-started-tab-group'
import type { BrowserShellImportedTabsSnapshot } from '../../../src/shared/profiles/contracts'

const dir = process.env.RADIUS_IMPORT_FIDELITY_DIR!
const phase = process.env.RADIUS_IMPORT_FIDELITY_PHASE!
app.setPath('userData', join(dir, 'owned-user-data'))
app.setActivationPolicy('accessory')
app.on('window-all-closed', () => {})
const report: Record<string, unknown> = { phase, passed: false, personalDataAccessed: false, electron: process.versions.electron }
const sourceProfiles = ['a', 'b', 'c'].map((id, index) => ({ sourceBrowser: 'arc' as const,
  sourceProfilePath: index === 2 ? '/synthetic/Arc/Profile 1' : '/synthetic/Arc/Default',
  sourceWorkspaceId: id, sourceWorkspaceName: 'Work',
}))
const receiptStore = new BrowserImportReceiptStore(join(dir, 'receipts'))
const reference = join(dir, 'operation.json')
const receipt = receiptStore.open(planBrowserImport({ profiles: sourceProfiles }), importPlanFingerprint(sourceProfiles),
  phase === 'restart' ? JSON.parse(readFileSync(reference, 'utf8')).id : undefined)
const profileFile = join(dir, 'profiles.json')
const profiles = phase === 'seed' ? receipt.accounts.map(account => ({ id: account.destinationProfileId,
  name: 'Work', avatar: '', partition: `persist:import-fixture-${account.destinationProfileId}`, createdAtMs: 1, importOperationId: receipt.id,
})) : JSON.parse(readFileSync(profileFile, 'utf8')) as Array<{ id: string; name: string; avatar: string; partition: string; createdAtMs: number; importOperationId: string }>
const catalog = join(dir, 'catalog.json')
const registry = new SpaceRegistry({ profiles: () => profiles,
  load: () => existsSync(catalog) ? JSON.parse(readFileSync(catalog, 'utf8')) : null,
  save: data => writeFileSync(catalog, JSON.stringify(data)),
})
Object.assign(globalThis, { __importFixtureProfiles: {
  getProfile: (id: string) => profiles.find(profile => profile.id === id),
  getDefaultProfileId: () => profiles[0].id,
}, __importFixtureSpaces: registry })

function snapshot(prefix: string, count: number): BrowserShellImportedTabsSnapshot {
  return { version: 1,
    tabs: Array.from({ length: count }, (_, index) => ({
      url: `data:text/html,<title>${prefix}-${index}</title>`, sourceId: `${prefix}-${index}`,
      windowId: 'source-window', sourceRole: index < 11 ? 'favorite' as const : 'tab' as const,
      ...(index === 0 ? { customTitle: 'Imported custom title', navigationHistory: { activeIndex: 1,
        entries: [{ url: 'data:text/html,<title>Before</title>', title: 'Before' },
          { url: `data:text/html,<title>${prefix}-${index}</title>`, title: `${prefix}-${index}` }] } } : {}),
      ...(index < 11 ? { pinned: true } : {}),
      ...(index >= 12 && index < 16 ? { groupId: 'research' } : {}),
    })),
    groups: count >= 16 ? [{ id: 'research', name: 'Research', color: 'blue', pinned: true, collapsed: true, createdAt: 1, tabIndexes: [12, 13, 14, 15] }] : [],
    ...(count >= 16 ? { splits: [{ id: 'split', axis: 'horizontal' as const, tabIndexes: [12, 13], sizes: [0.4, 0.6] }] } : {}),
    activeTabIndex: 0,
  }
}

async function finish(error?: unknown) {
  clearTimeout(timeout)
  report.passed = !error
  if (error) report.error = String(error instanceof Error ? error.stack : error)
  writeFileSync(join(dir, `${phase}.json`), JSON.stringify(report, null, 2))
  for (const window of BrowserWindow.getAllWindows()) window.destroy()
  app.exit(error ? 1 : 0)
}
const timeout = setTimeout(() => { void finish(new Error('Import fidelity native fixture timed out')) }, 40_000)
app.whenReady().then(async () => {
  if (phase === 'seed') {
    writeFileSync(reference, JSON.stringify({ id: receipt.id }))
    writeFileSync(profileFile, JSON.stringify(profiles))
    receipt.accounts.forEach(account => { account.phase = 'applying' })
    receiptStore.save(receipt)
    const bookmarksSource = join(dir, 'synthetic-chrome-source')
    mkdirSync(bookmarksSource)
    for (const file of ['Bookmarks', 'AccountBookmarks']) writeFileSync(join(bookmarksSource, file), JSON.stringify({
      version: 1, roots: { bookmark_bar: { type: 'folder', id: '1', name: 'Toolbar', children: [
        { type: 'url', id: '2', name: file, url: 'https://same-bookmark.test/' },
      ] } },
    }))
    const bookmarks = await importChromiumBookmarksToProfile(bookmarksSource, session.fromPartition(profiles[0].partition))
    assert.equal(bookmarks.count, 2)
    assert.deepEqual(bookmarks.warnings, [])
    report.nativeBookmarkCount = bookmarks.count
    for (const [index, profile] of profiles.entries()) {
      const imported = snapshot(profile.id, index === 0 ? 40 : 3)
      const startup = planImportedTabsForStartup(imported).startupSnapshot!
      const preload = await session.fromPartition(profile.partition).importStartupTabs(startup)
      assert.notEqual(preload.success, false)
      const native = importedTabsSnapshotToTabSessionSnapshot(startup)!
      const expected = { version: 3 as const, windows: [
        { id: IMPORTED_STARTUP_WINDOW_ID, updatedAt: Date.now(), ...native },
      ], lastActiveWindowId: IMPORTED_STARTUP_WINDOW_ID }
      const saved = writeTabSessionProfileSnapshot(profile.id, expected)
      const readback = readTabSessionProfile(profile.id, true)
      if (!saved && readback) report.divergences = compareTabSessionSnapshots(readback, expected).divergences
      assert.equal(saved, true, JSON.stringify(report.divergences))
      await session.fromPartition(profile.partition).cookies.set({ url: 'https://import-fixture.test/', name: 'account', value: profile.id,
        expirationDate: Math.floor(Date.now() / 1000) + 86400 })
      await session.fromPartition(profile.partition).cookies.flushStore()
    }
    const source = { sourceBrowser: 'arc' as const, sourceProfilePath: '/synthetic/Arc/Default', sourceWorkspaceId: 'a', sourceWorkspaceName: 'Work' }
    const firstSpace = attachImportedSpace(profiles[0], source, true)!
    const secondSpace = attachImportedSpace(profiles[0], { ...source, sourceWorkspaceId: 'b', sourceWorkspaceName: 'Work', pendingImportedTabsSnapshot: snapshot('second-space', 40) }, false)!
    const otherSpace = attachImportedSpace(profiles[1], sourceProfiles[2], true)!
    const spaceIds = [firstSpace, secondSpace, otherSpace]
    receipt.accounts.forEach((account, index) => {
      account.members.forEach(member => { member.result = storeImportResult({
        sourceBrowser: 'arc', sourceProfilePath: sourceProfiles[member.index].sourceProfilePath, profile: profiles[index],
        summary: { success: true, status: 'complete', imported: ['tabs'], warnings: [], counts: { tabs: index === 0 ? 40 : 3 } },
      }, spaceIds[member.index]) })
      account.nativeSessionFingerprint = fingerprintImportedNativeSession(profiles[index].id)
      account.phase = 'committed'
    })
    receipt.state = 'complete'
    receipt.ordering = 'committed'
    receiptStore.save(receipt)
  }
  if (phase === 'restart') {
    let reused = 0
    for (const account of receipt.accounts) {
      assert.equal(fingerprintImportedNativeSession(account.destinationProfileId), account.nativeSessionFingerprint)
      for (const member of account.members) {
        assert.equal(reuseImportResult(member.result!, receipt.id,
          id => profiles.find(profile => profile.id === id) ?? null,
          (id, profileId) => registry.get(id)?.profileId === profileId,
        ).reused, true)
        reused++
      }
    }
    report.reusedSpaces = reused
  }
  const first = readTabSessionProfile(profiles[0].id, true)!
  const other = readTabSessionProfile(profiles[1].id, true)!
  assert.equal(first.windows.length, 2)
  assert.equal(other.windows.length, 1)
  assert.equal(registry.list().filter(space => space.profileId === profiles[0].id).length, 2)
  const router = new SpaceSessionRouter({ load: () => null, save() {}, spaces: () => registry.list(),
    spaceForSession: (profile, id) => registry.spaceForSession(profile, id), readProfile: readTabSessionProfile,
    newSessionId: id => registry.newWindowSessionId(id), report() {},
  })
  const nuxHost = { profileId: 'synthetic-nux-host', spaceId: 'synthetic-nux-host', sessionId: 'nux-host' }
  router.remember(nuxHost)
  let nativeNewTabs = 0
  for (const [profile, saved] of [[profiles[0], first], [profiles[1], other]] as const) {
    const cookie = await session.fromPartition(profile.partition).cookies.get({ url: 'https://import-fixture.test/', name: 'account' })
    assert.equal(cookie[0]?.value, profile.id)
    for (const savedWindow of saved.windows) {
      const expected = profile.id === profiles[0].id ? 40 : 3
      assert.equal(savedWindow.tabs.length, expected)
      assert.equal(savedWindow.tabs[0].navigationHistory?.entries.length, 2)
      assert.equal(savedWindow.tabs[0].navigationHistory?.activeIndex, 1)
      assert.equal((savedWindow.tabs[0].metadata as { browserImport: { customTitle: string } }).browserImport.customTitle, 'Imported custom title')
      if (expected === 40) {
        assert.equal(savedWindow.groups[0].color, 'blue')
        assert.equal((savedWindow.groups[0].metadata as { radius: { group: { pinned: boolean } } }).radius.group.pinned, true)
      }
      assert.equal(savedWindow.tabs.filter(tab => tab.pinned).length, Math.min(11, expected))
      assert.equal(savedWindow.groups.length, expected === 40 ? 1 : 0)
      assert.equal(savedWindow.layout?.slots.filter(slot => slot.root.kind === 'split').length, expected === 40 ? 1 : 0)
      const space = registry.spaceForSession(profile.id, savedWindow.id)!
      assert.ok(space)
      const routed = router.select(nuxHost, space)
      assert.equal(routed.saved?.id, savedWindow.id, 'Onboarding claims the import before native construction')
      const window = new BrowserWindow({ show: false, profilePersistentTabs: false,
        browserTabSessionWindow: routed.saved!,
        browserTabSessionOptions: { partition: profile.partition, maxTabs: 500 },
        webPreferences: { partition: profile.partition, contentviewTag: true, nodeIntegration: true, contextIsolation: false, sandbox: false },
      })
      await window.loadURL('data:text/html,<title>Hidden import fixture</title>')
      const bookmarkBar = await window.webContents.executeJavaScript(`(async () => {
        const host = window.webContents.getAll({ adopt: true })[0];
        const tree = await host.bookmarks.getTree();
        const roots = tree.flatMap(node => node.id === '0' ? node.children || [] : [node]);
        const bar = roots.find(node => node.id === '1');
        return (bar?.children || []).map(node => ({ title: node.title, url: node.url }));
      })()`)
      assert.equal(bookmarkBar.length, profile.id === profiles[0].id ? 2 : 0)
      if (profile.id === profiles[0].id) assert.deepEqual(bookmarkBar.map((node: { url: string }) => node.url), ['https://same-bookmark.test/', 'https://same-bookmark.test/'])
      const state = await window.webContents.executeJavaScript('(() => { const s = window.webContents.getCurrentWindowSnapshot(); return { states: s.states.map(tab => ({ pinned: tab.pinned === true, groupId: tab.groupId })) }; })()')
      assert.equal(state.states.length, expected)
      assert.equal(state.states.filter((tab: { pinned: boolean }) => tab.pinned).length, Math.min(11, expected))
      const created = window.createBrowserTab({ partition: profile.partition, url: 'data:text/html,New tab', active: true })
      assert.ok(created && created.id > 0)
      assert.equal(window.getBrowserTabs().length, expected + 1)
      nativeNewTabs++
      const keyboardTabs = window.createBrowserTabs({ partition: profile.partition, count: 1,
        url: 'data:text/html,Keyboard new tab', active: true, activeIndex: 0, resultMode: 'webContentsHandleIds' })
      assert.ok(Array.isArray(keyboardTabs) && keyboardTabs.length === 1 && typeof keyboardTabs[0] === 'number' && keyboardTabs[0] > 0)
      assert.equal(window.getBrowserTabs().length, expected + 2)
      nativeNewTabs++
      if (space.id === profiles[0].id) {
        const spacesBefore = registry.list().map(space => space.id)
        const create = () => window.createBrowserTab({ partition: profile.partition, url: 'data:text/html,Education', active: false })
        assert.equal(ensureGettingStartedTabGroup(window, create), true)
        assert.equal(ensureGettingStartedTabGroup(window, create), true)
        assert.equal(window.getBrowserTabs().length, expected + 6, 'One group, no duplicates on retry')
        assert.deepEqual(registry.list().map(space => space.id), spacesBefore, 'Education never creates a Space')
      }
      window.destroy()
    }
  }
  report.spaces = registry.list().length
  report.nativeNewTabs = nativeNewTabs
  report.accountATabs = first.windows.map(window => window.tabs.length)
  report.accountBTabs = other.windows.map(window => window.tabs.length)
  await finish()
}).catch(finish)

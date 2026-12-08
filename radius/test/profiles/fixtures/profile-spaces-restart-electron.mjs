import { app, BrowserWindow, screen, session } from 'electron'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { setTimeout, clearTimeout } from 'node:timers'
import process from 'node:process'
import radiusPackage from '../../../package.json'
import { AppQuitLifecycle, observeWindowQuitCancellation } from '../../../src/main/windows/app-quit-lifecycle.ts'
import { nativeSessionSnapshot } from '../../../src/main/features/tabs/native-session-snapshot.ts'
const dir = process.env.RADIUS_RESTART_TEST_DIR
const phase = process.env.RADIUS_RESTART_TEST_PHASE
const report = { phase, version: process.versions.electron, passed: false, profileCount: 0, privateIsolated: false }
const expectedPath = join(dir, 'expected.json')
const expected = phase === 'restore' ? JSON.parse(readFileSync(expectedPath, 'utf8')) : {}
app.setPath('userData', join(dir, 'user-data'))
app.on('window-all-closed', () => app.quit())
const timeout = setTimeout(() => fail(new Error('Restart fixture timed out')), 25000)
function fail(error) {
  report.error = String(error.stack || error)
  writeFileSync(join(dir, `${phase}.json`), JSON.stringify(report, null, 2))
  app.exit(1)
}
const page = (name, suffix) => `data:text/html,${encodeURIComponent(`<title>${name}-${suffix}</title><input id="draft" value="${name}-draft">`)}`

app.whenReady().then(async () => {
  assert.equal(
    process.versions.electron,
    process.env.RADIUS_EXPECTED_ELECTRON_VERSION || radiusPackage.devDependencies['@sandbox-technologies/electron'],
  )
  app.setActivationPolicy('accessory')
  const display = screen.getAllDisplays().find(d => d.id === Number(process.env.CODEX_VIRTUAL_DISPLAY_ID))
  assert(display, 'Exact leased display required')
  const owners = []
  let checked = false
  let cancelled = false
  const lifecycle = new AppQuitLifecycle({
    prepare: async () => {
      if (phase !== 'write') return
      for (const { name, window, profile } of owners) {
        if (window.isDestroyed()) continue
        const tabs = window.getBrowserTabs()
        assert.equal(tabs.length, 2)
        // Use production native capture, including its authenticated navigation
        // state. Raw WebContents history entries are not a persisted session.
        const snapshot = { ...nativeSessionSnapshot(await window.captureBrowserTabSession()),
          id: `window-${name}`, updatedAt: Date.now() }
        profile.setBrowserTabSessionWindow(snapshot)
        expected[name] = profile.getBrowserTabSessionWindow(snapshot.id)
        assert.equal(expected[name].tabs.length, 2)
        await profile.cookies.flushStore()
      }
      writeFileSync(expectedPath, JSON.stringify(expected, null, 2))
    },
    cleanup: async () => { assert.equal(BrowserWindow.getAllWindows().length, 0) },
    requestQuit: () => app.quit(), requested: () => {}, cancelled: () => { cancelled = true }, failed: fail,
  })
  app.on('before-quit', event => lifecycle.beforeQuit(event))
  app.on('will-quit', event => {
    lifecycle.willQuit(event)
    if (lifecycle.phase !== 'ready') return
    assert(checked)
    report.passed = true
    clearTimeout(timeout)
    writeFileSync(join(dir, `${phase}.json`), JSON.stringify(report, null, 2))
  })
  for (const name of ['personal', 'work']) {
    const partition = `persist:restart-${name}`
    const profile = session.fromPartition(partition)
    const saved = phase === 'restore' ? profile.getBrowserTabSessionWindow(`window-${name}`) : {
      tabs: [{ id: `${name}-pinned`, url: page(name, 'pinned'), pinned: true },
        { id: `${name}-active`, url: page(name, 'one') }], groups: [], activeTabId: `${name}-active`,
    }
    assert(saved, `Missing persisted profile ${name}`)
    if (phase === 'restore') assert.deepEqual(saved, expected[name])
    const window = new BrowserWindow({ show: false, width: 640, height: 480,
      x: display.bounds.x + 40, y: display.bounds.y + 40,
      webPreferences: { partition, contentviewTag: true, nodeIntegration: true, contextIsolation: false },
      browserTabSessionWindow: { ...saved, version: 3 },
      browserTabSessionOptions: { partition, maxTabs: 2 },
    })
    const bounds = window.getBounds(), d = display.bounds
    assert(bounds.x >= d.x && bounds.y >= d.y && bounds.x + bounds.width <= d.x + d.width && bounds.y + bounds.height <= d.y + d.height)
    assert.equal(window.getBrowserTabs().length, 2, 'Native restore must populate before renderer adoption')
    observeWindowQuitCancellation(window, () => {
      if (lifecycle.cancel() && !window.isVisible()) window.showInactive()
    })
    report.stage = `load-shell-${name}`
    await window.loadURL('data:text/html,<title>Restore fixture shell</title>')
    assert.equal(window.setBrowserTabViewports(window.getBrowserTabs().map((tab, index) => ({
      webContentsHandleId: tab.webContentsHandleId,
      bounds: { x: 30 + index * 290, y: 40, width: 280, height: 380 }, visible: true,
    }))), true)
    report.stage = `wait-documents-${name}`
    for (let i = 0; i < 100; i++) {
      const tabs = window.getBrowserTabs()
      if (tabs.every(t => t.webContents && t.webContents.getURL() === t.url && !t.webContents.isLoadingMainFrame())) break
      await delay(20)
    }
    const tabs = window.getBrowserTabs()
    assert.equal(tabs.length, 2)
    for (const tab of tabs) {
      report.stage = `read-document-${name}-${tab.id}`
      await tab.webContents.executeJavaScript('document.title')
    }
    assert.equal(tabs[0].pinned, true)
    assert.equal(tabs[1].active, true)
    if (phase === 'write') {
      report.stage = `navigate-${name}`
      await tabs[1].webContents.loadURL(page(name, 'two'))
      report.stage = `cookie-${name}`
      await profile.cookies.set({ url: 'https://restore.test', name: 'profile', value: name,
        expirationDate: Date.now() / 1000 + 86400 })
    } else {
      assert.deepEqual(tabs.map(t => t.id), saved.tabs.map(t => t.browserTabId))
      assert.deepEqual(tabs.map(t => t.url), saved.tabs.map(t => t.url))
      assert.deepEqual(tabs[1].webContents.navigationHistory.getAllEntries().map(e => e.url),
        saved.tabs[1].navigationHistory.entries.map(e => e.url))
      assert.equal(tabs[1].webContents.navigationHistory.getActiveIndex(), saved.tabs[1].navigationHistory.activeIndex)
      assert.equal((await profile.cookies.get({ url: 'https://restore.test', name: 'profile' }))[0].value, name)
    }
    owners.push({ name, profile, window })
  }
  report.profileCount = owners.length
  const privateProfile = session.fromPartition('restart-private')
  if (phase === 'write') {
    await privateProfile.cookies.set({ url: 'https://restore.test', name: 'profile', value: 'private' })
    assert.throws(() => privateProfile.setBrowserTabSessionWindow({ id: 'private', tabs: [], groups: [], activeTabId: null }))
  } else {
    assert.equal((await privateProfile.cookies.get({ url: 'https://restore.test' })).length, 0)
    assert.equal(privateProfile.getBrowserTabSession(), null)
  }
  report.privateIsolated = true
  const host = owners[0].window, source = owners[1].window
  assert.equal(source.setBrowserWindowPresentationHost(host), true)
  assert.equal(host.presentBrowserViewportSource(source), true)
  host.showInactive()
  assert.equal(BrowserWindow.getAllWindows().filter(w => w.isVisible()).length, 1)
  if (phase === 'write') {
    const tab = source.getBrowserTabs()[1]
    await source.webContents.executeJavaScript(`(async () => {
      window.acceptClose = false;
      const handle = window.webContents.fromId(${tab.webContentsHandleId}, {adopt:true});
      handle.addEventListener('prompt-request', event => {
        if (event.kind === 'js-beforeunload') event.respond({accept:window.acceptClose});
      });
      window.handle = handle; await handle.whenReady();
    })()`)
    await tab.webContents.executeJavaScript('window.onbeforeunload = () => false; void 0')
    const veto = new Promise(resolve => source.once('browser-window-close-cancelled', resolve))
    app.quit()
    await veto
    await delay(0)
    assert(cancelled)
    for (const owner of owners) assert.equal(owner.profile.getBrowserTabSessionWindow(`window-${owner.name}`).tabs.length, 2)
    await source.webContents.executeJavaScript('window.acceptClose = true')
  }
  checked = true
  app.quit()
}).catch(fail)

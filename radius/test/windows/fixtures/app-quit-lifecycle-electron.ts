import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { app, BrowserWindow, screen, type BrowserTab } from 'electron'
import radiusPackage from '../../../package.json'
import { appQuitPresentation } from '../../../src/main/windows/app-quit-presentation'
import { AppQuitLifecycle, observeWindowQuitCancellation } from '../../../src/main/windows/app-quit-lifecycle'
import { observeWindowCloseDiagnostics } from '../../../src/main/windows/window-close-diagnostics'
import { installQuitSentryFixture } from './quit-sentry-fixture'
import { StableProfileSpacePresentation } from '../../../src/main/features/profiles/window-manager/stable-profile-space-presentation'
import { requestProfileWindowClose } from '../../../src/main/features/profiles/window-manager/request-profile-window-close'
import type { SpacePresentationWindow } from '../../../src/main/features/profiles/window-manager/profile-space-presentation'

// This fixture exercises the companion fork API. The published SDK used by CI
// can lag its generated local declarations; keep the required shape explicit.
type QuitFixtureWindow = SpacePresentationWindow & {
  createBrowserTab(options: { url: string; active: boolean; partition: string }): BrowserTab | null
}

const dir = process.env.RADIUS_QUIT_TEST_DIR!
const documentRace = process.env.RADIUS_QUIT_DOCUMENT_RACE === '1'
const report = { passed: false, cancelledWithServicesRunning: false,
  survivingProfileVisible: false, cleanupCount: 0, preparationCount: 0,
  documentRace, documentChangeCancelled: false,
  quitDiagnosticEvents: 0, explicitFlushes: 0, transportFlushes: 0, deliveredLogs: 0,
  version: process.versions.electron, error: '' }
app.setPath('userData', join(dir, 'profile'))
const sentryFixture = installQuitSentryFixture(dir)
const { diagnostics, quitLogs } = sentryFixture
app.on('window-all-closed', () => app.quit())
const deadline = setTimeout(() => fail(new Error('Native quit validation timed out')), 25000)
function fail(error: unknown) {
  report.error = String(error instanceof Error ? error.stack : error)
  writeFileSync(join(dir, 'result.json'), JSON.stringify(report, null, 2))
  app.exit(1)
}

app.whenReady().then(async () => {
  assert.equal(
    process.versions.electron,
    process.env.RADIUS_EXPECTED_ELECTRON_VERSION || radiusPackage.devDependencies['@sandbox-technologies/electron'],
  )
  app.setActivationPolicy('accessory')
  const display = screen.getAllDisplays().find(d => d.id === Number(process.env.CODEX_VIRTUAL_DISPLAY_ID))
  assert(display, 'Exact isolated display required')
  let quitting = false
  const lifecycle = new AppQuitLifecycle({
    prepare: async () => { diagnostics.setPhase('saving'); report.preparationCount++ },
    closingWindows: () => {
      appQuitPresentation.begin(BrowserWindow.getAllWindows())
      diagnostics.setPhase('voting')
    },
    cleanup: async () => {
      diagnostics.setPhase('cleaning')
      assert.equal(BrowserWindow.getAllWindows().length, 0, 'Do not tear down services before all unload votes')
      report.cleanupCount++
      diagnostics.setPhase('ready')
    },
    requestQuit: () => app.quit(), requested: () => { if (lifecycle.phase === 'idle') diagnostics.begin(); quitting = true },
    cancelled: () => { diagnostics.finish('cancelled'); quitting = false; appQuitPresentation.cancel() }, failed: fail,
  })
  app.on('before-quit', event => lifecycle.beforeQuit(event))
  app.on('will-quit', event => {
    lifecycle.willQuit(event)
    if (lifecycle.phase !== 'ready') return
    assert.equal(report.cleanupCount, 1)
    assert.equal(report.preparationCount, 2)
    assert(quitLogs.some(log => log.event === 'radius.quit.cancelled' && log.attributes.quitAttempt === 1))
    assert(quitLogs.some(log => log.attributes.windowEvent === 'window-close:native-cancelled'))
    assert(quitLogs.some(log => log.event === 'radius.quit.phase' && log.attributes.quitPhase === 'ready' && log.attributes.quitAttempt === 2))
    report.quitDiagnosticEvents = quitLogs.length
    // Emit in the final event dispatch. Only the SDK's last will-quit listener
    // can drain this before native exit; an earlier periodic flush cannot pass.
    diagnostics.record('fixture.final-will-quit')
  })
  app.once('quit', () => {
    if (report.error) return
    try {
      Object.assign(report, sentryFixture.assertDrained())
      diagnostics.finish('exited')
      writeFileSync(join(dir, 'quit-diagnostics.json'), JSON.stringify(quitLogs, null, 2))
      report.passed = true
      clearTimeout(deadline)
      writeFileSync(join(dir, 'result.json'), JSON.stringify(report, null, 2))
    } catch (error) { fail(error) }
  })
  const presentation = new StableProfileSpacePresentation<SpacePresentationWindow>({ present: () => true, focus: () => {} }, {
    cancelSwitches: () => {}, ready: async () => {}, requestClose: requestProfileWindowClose,
    hide: window => window.hide(), show: window => window.showInactive(),
    selected: () => {}, rehost: () => {}, reportError: fail,
  })
  async function makeWindow(name: string) {
    const options = { show: false, width: 640, height: 480,
      x: display!.bounds.x + 40, y: display!.bounds.y + 40,
      webPreferences: { partition: `${name}-shell`, contentviewTag: true, nodeIntegration: true, contextIsolation: false },
      browserTabSessionOptions: { partition: `${name}-guest`, maxTabs: 1 },
      browserTabSessionWindow: { version: 3, groups: [], activeTabId: name,
        tabs: [{ id: name, url: 'data:text/html,<input id=draft value=retained-draft>' }] },
    }
    const w = new BrowserWindow(options) as QuitFixtureWindow
    observeWindowCloseDiagnostics(w, (event, attributes) => diagnostics.windowEvent(event, attributes))
    const bounds = w.getBounds(), d = display!.bounds
    assert(bounds.x >= d.x && bounds.y >= d.y && bounds.x + bounds.width <= d.x + d.width && bounds.y + bounds.height <= d.y + d.height)
    assert.equal(w.isVisible(), false)
    const id = w.id
    w.on('close', () => {
      if (quitting) assert(BrowserWindow.getAllWindows().every(window => !window.isVisible()),
        'No Space teardown may be visible during application quit')
    })
    w.on('closed', () => presentation.closed(id))
    observeWindowQuitCancellation(w, () => {
      if (!lifecycle.cancel()) return
      const host = presentation.host(w)
      if (!host.isDestroyed() && !host.isVisible()) host.showInactive()
    })
    await w.loadURL('data:text/html,<title>Quit test shell</title>')
    for (let i = 0; i < 100 && !w.getBrowserTabs()[0]?.webContents; i++) await delay(20)
    await w.getBrowserTabs()[0].webContents.executeJavaScript('document.querySelector("#draft").value')
    return w
  }
  const host = await makeWindow('host')
  const source = await makeWindow('source')
  presentation.attach(host, source)
  presentation.present(host, source)
  host.showInactive()
  const tab = source.getBrowserTabs()[0]
  const changing = documentRace ? source.createBrowserTab({
    url: 'data:text/html,<title>Before navigation</title>', active: true, partition: 'source-guest',
  }) : null
  if (documentRace) {
    assert(changing?.webContents, 'The navigation race needs a real guest')
    await changing.webContents.executeJavaScript('document.readyState')
    source.setBrowserTabHighlighted(tab.id, true)
    source.on('window-close-diagnostic', (_event, detail) => {
      if (detail.nativeStage === 'guest-document-changed') report.documentChangeCancelled = true
    })
  }
  await source.webContents.executeJavaScript(`(async () => {
    window.allowClose = false;
    window.holdClose = ${documentRace};
    const handle = window.webContents.fromId(${tab.webContentsHandleId}, {adopt:true});
    handle.addEventListener('prompt-request', event => {
      if (event.kind !== 'js-beforeunload') return;
      if (window.holdClose) window.pendingClose = event;
      else event.respond({accept:window.allowClose});
    });
    window.handle = handle;
    await handle.whenReady();
  })()`)
  await tab.webContents.executeJavaScript('window.onbeforeunload = () => false; void 0')
  const cancelled = new Promise<void>(resolve => source.once('browser-window-close-cancelled', resolve))
  app.quit()
  if (documentRace) {
    // Freeze a real unload vote, commit another guest's navigation, then accept
    // the original vote. The native document fence must cancel, never discard
    // the replacement document or treat this as a hung cleanup service.
    for (let i = 0; i < 100 && !await source.webContents.executeJavaScript('Boolean(window.pendingClose)'); i++) await delay(20)
    assert(await source.webContents.executeJavaScript('Boolean(window.pendingClose)'), 'Native unload prompt required')
    assert(changing?.webContents)
    await changing.webContents.loadURL('data:text/html,<title>Replacement document</title>')
    await source.webContents.executeJavaScript('window.pendingClose.respond({accept:true});window.pendingClose=null;void 0')
  }
  await cancelled
  await delay(50)
  assert.equal(quitting, false)
  assert.equal(report.cleanupCount, 0)
  assert.equal(source.isDestroyed(), false)
  assert.equal(await tab.webContents.executeJavaScript('document.querySelector("#draft").value'), 'retained-draft')
  if (documentRace) {
    assert(report.documentChangeCancelled, 'Cancellation must be caused by the native document fence')
    assert(changing?.webContents)
    assert.equal(await changing.webContents.executeJavaScript('document.title'), 'Replacement document')
  }
  report.cancelledWithServicesRunning = true
  report.survivingProfileVisible = presentation.host(source).isVisible()
  assert(report.survivingProfileVisible, 'A cancelled quit must not strand the retained profile in a hidden window')
  await source.webContents.executeJavaScript('window.holdClose = false;window.allowClose = true')
  app.quit()
}).catch(fail)

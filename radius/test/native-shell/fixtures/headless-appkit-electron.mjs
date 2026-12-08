import assert from 'node:assert/strict'
import { app, BrowserWindow, screen, ipcMain, webContents, nativeImage } from 'electron'
import { createServer } from 'node:http'
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { URL } from 'node:url'
import { setTimeout, clearTimeout } from 'node:timers'
import process from 'node:process'
import console from 'node:console'
const load = createRequire(import.meta.url)
const dir = process.env.RADIUS_HEADLESS_APPKIT_DIR
const radius = process.env.RADIUS_HEADLESS_APPKIT_ROOT
const hostBlocked = process.env.RADIUS_HEADLESS_APPKIT_MODE === 'main'
app.setPath('userData', join(dir, 'profile'))
app.getAppPath = () => process.env.RADIUS_HEADLESS_APPKIT_NATIVE_ROOT || radius // Exact development addon root; production loader is unchanged.
app.commandLine.appendSwitch('use-mock-keychain')
app.on('window-all-closed', () => {})
const report = { passed: false, globalInput: false, policyFixture: 'isolated authenticated test profile', events: [] }
// Never let Electron open an uncaught-error modal outside the leased display.
// A teardown exception is a failing run, even after the evidence receipt.
for (const event of ['uncaughtException', 'unhandledRejection']) process.on(event, error => {
  console.error('HEADLESS_APPKIT_UNHANDLED', error?.stack ?? error)
  process.exit(1)
})
let native
const probe = load(join(dir, 'input.node'))
const held = new Set(), sockets = new Set()
let window, capture, server, captureDone, runtime
let authenticated = false
let authorization = async () => authenticated
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
async function wait(check, label, timeout = 10000) {
  const end = Date.now() + timeout
  while (Date.now() < end) { if (await check()) return; await pause(10) }
  throw Error('Timed out: ' + label)
}
const inspect = () => JSON.parse(probe.run(window.getNativeWindowHandle(), 'inspect', ''))
const clock = () => inspect().uptime
const tabs = () => window.getBrowserTabs()
const hostLogs = []
const timer = setTimeout(() => finish(Error('Harness deadline')), 45000)
let finishing = false
async function finish(error) {
  if (finishing) return
  finishing = true
  clearTimeout(timer)
  if (error) { report.error = String(error.stack ?? error); console.error(error) }
  if (capture) {
    capture.stdin.end('\n')
    const [code] = await captureDone
    if (!error) try {
      assert.equal(code, 0, 'ScreenCaptureKit must finish successfully')
      const frames = JSON.parse(readFileSync(join(dir, 'frames/frames.json')))
      const measured = frames.map(frame => {
        const bitmap = nativeImage.createFromPath(join(dir, 'frames', frame.image)).toBitmap()
        let markerPixels = 0
        for (let i = 0; i < bitmap.length; i += 4) {
          if (bitmap[i + 1] > 130 && bitmap[i] < 150 && bitmap[i + 2] < 80) markerPixels++
        }
        let sidebarTextPixels = 0
        for (let y = 80; y < 225; y++) for (let x = 5; x < 105; x++) {
          const i = (y * frame.width + x) * 4
          if (bitmap[i] < 140 && bitmap[i + 1] < 130 && bitmap[i + 2] < 130) sidebarTextPixels++
        }
        return { ...frame, markerPixels, sidebarTextPixels }
      })
      const beforeBoot = measured.filter(frame => frame.received < report.bootStartedUptime)
      const baselineTextPixels = Math.max(0, ...beforeBoot.map(frame => frame.sidebarTextPixels))
      const firstChrome = measured.find(frame => frame.received >= report.bootStartedUptime && frame.sidebarTextPixels > baselineTextPixels + 30)
      const firstContent = measured.find(frame => frame.markerPixels > 5000)
      assert(firstChrome, 'A captured frame must contain native sidebar text beyond the blank-window baseline')
      assert(firstContent, 'A captured frame must contain the actual green webpage, not just native geometry')
      report.firstCapturedChrome = firstChrome
      report.firstCapturedContent = firstContent
      report.capturedFrameCount = frames.length
      writeFileSync(join(dir, 'frame-measurements.json'), JSON.stringify(measured, null, 2))
    } catch (captureError) {
      error = captureError; report.passed = false; report.error = String(captureError); console.error(captureError)
    }
  }
  if (window && !window.isDestroyed()) window.destroy()
  if (runtime) {
    try { assert.throws(runtime.session.getSnapshot, /not running/) }
    catch (disposeError) { error = disposeError; report.passed = false; report.error = String(disposeError) }
  }
  for (const socket of sockets) socket.destroy()
  server?.close()
  report.hostLogs = hostLogs
  writeFileSync(join(dir, 'result.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
  // The receipt does not constitute success unless normal process exit follows.
  console.log('HEADLESS_APPKIT_VALIDATION_COMPLETE')
  app.exit(error ? 1 : 0)
}

app.whenReady().then(async () => {
  app.setActivationPolicy('accessory')
  native = load(join(dir, 'native-shell.cjs'))
  let display
  report.displayObservations = []
  // WindowServer can still be publishing a topology change from another lab
  // lease when Electron becomes ready. Never create/show a window until fresh
  // independent observations agree on this exact display. A mismatch remains
  // diagnostic evidence, not permission to substitute an old rectangle.
  await wait(() => {
    const observed = JSON.parse(execFileSync(process.env.RADIUS_DISPLAY_RUNNER,
      ['--inspect-display', process.env.CODEX_VIRTUAL_DISPLAY_ID], { encoding: 'utf8' }))
    const candidate = screen.getAllDisplays().find(value => value.id === Number(process.env.CODEX_VIRTUAL_DISPLAY_ID))
    assert(candidate, 'The owned display disappeared before launch')
    report.displayObservations.push({ electron: candidate.bounds, appkit: observed.bounds })
    if (['x','y','width','height'].some(key => candidate.bounds[key] !== observed.bounds[key])) return false
    display = candidate
    return true
  }, 'Electron and AppKit agree on current owned-display geometry', 2000)
  report.display = { id: display.id, bounds: display.bounds, scale: display.scaleFactor }
  server = createServer((request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname
    if (path.startsWith('/blocked/')) {
      held.add(path)
      // Keep UI module evaluation pending forever without exhausting the HTTP
      // connection pool needed by the host-reload acceptance check. The host
      // document itself is different: do not send even its response headers.
      if (path.endsWith('.js')) {
        response.setHeader('content-type', 'text/javascript')
        response.end('await new Promise(() => {});')
      }
      return
    }
    if (path.startsWith('/page/')) {
      const name = path.split('/').at(-1)
      response.setHeader('content-type', 'text/html')
      response.end(`<title>Native ${name}</title><body style="margin:0;background:rgb(30,190,110);font:24px sans-serif;padding:60px">
        <h1>Native ${name}</h1><input id="probe" autofocus placeholder="Native input works" style="font:24px sans-serif">
        <p><a id="next" href="/page/navigated">Follow native link</a></p></body>`)
      return
    }
    if (path === '/') {
      response.setHeader('content-type', 'text/html')
      response.end(readFileSync(join(radius, 'src/renderer/index.html'), 'utf8').replace('/main.tsx', '/main.js'))
      return
    }
    if (path === '/startup-splash.css') {
      response.setHeader('content-type', 'text/css')
      response.end(readFileSync(join(radius, 'src/renderer/startup-splash.css')))
      return
    }
    try {
      assert(!path.includes('..'))
      response.setHeader('content-type', 'text/javascript')
      response.end(readFileSync(join(dir, 'renderer', path)))
    } catch { response.writeHead(404); response.end() }
  })
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)) })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  native.registerNativeBrowserShellHandlers({ windowAdapterForSender: () => runtime?.adapter ?? null })
  load(join(dir, 'window-session-ipc.cjs')).registerWindowSessionIpc(owner => owner === window ? runtime?.session ?? null : null)
  const { buildBrowserWindowOptions } = load(join(dir, 'window-options.cjs'))
  const options = buildBrowserWindowOptions({ x: display.bounds.x + 50, y: display.bounds.y + 50, width: 1000, height: 700 },
    join(import.meta.dirname, 'headless-appkit-preload.cjs'), '', false, 'sidebar')
  window = new BrowserWindow({ ...options,
    browserTabSessionWindow: { version: 3, groups: [], activeTabId: 'one', tabs: [
      { id: 'one', url: origin + '/page/one' }, { id: 'two', url: origin + '/page/two' },
    ] }, browserTabSessionOptions: { partition: 'persist:headless-test' },
  })
  window.webContents.on('console-message', (_event, details, message) => {
    const text = typeof details === 'object' ? details.message : message
    hostLogs.push(text); console.log('HOST:', text)
  })
  const bounds = window.getBounds(), d = display.bounds
  assert(bounds.x >= d.x && bounds.y >= d.y && bounds.x + bounds.width <= d.x + d.width && bounds.y + bounds.height <= d.y + d.height)
  window.showInactive()
  inspect() // Independent in-process AppKit containment, before navigation.
  mkdirSync(join(dir, 'frames'))
  // A static blank window need only deliver one complete baseline frame.
  // Requiring animation pre-roll here stalls when WindowServer has no damage.
  capture = spawn(join(dir, 'capture'), [String(process.pid), String(display.id), join(dir, 'frames')], {
    stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, RADIUS_CAPTURE_STATIC_FRAME: '1' },
  })
  captureDone = once(capture, 'exit')
  capture.stderr.on('data', chunk => console.log('CAPTURE:', String(chunk)))
  await wait(() => existsSync(join(dir, 'frames/ready')), 'ScreenCaptureKit ready')
  await wait(() => existsSync(join(dir, 'frames/progress')), 'blank-window capture preroll')
  report.bootStartedUptime = clock()
  {
    const { RadiusWindowRuntime } = load(join(dir, 'window-runtime.cjs'))
    runtime = new RadiusWindowRuntime(window, {
      nativeChrome: true, lastTabDisposition: 'replace', authorize: () => authorization(),
      presentation: () => ({ shellId: `browser-window:${window.id}`, profileName: 'Main-owned test',
        accentColor: '#4285f4', dark: false, privateWindow: false }),
      newTabOptions: (url = origin + '/page/new') => ({ url, active: true, highlighted: true, resultMode: 'details', partition: 'persist:headless-test' }),
      // This framework fixture chooses immediate creation as its application
      // policy. The built-Radius product test exercises the real native picker.
      capabilities: [{ descriptor: { id: 'omnibox', title: 'Fixture new tab', commands: [{ id: 'new-tab', title: 'New tab' }] },
        load: async () => ({ execute: command => {
          if (command !== 'new-tab') throw Error('Unsupported fixture command')
          return runtime.session.execute({ type: 'open' })
        } }) }, { descriptor: { id: 'tab-metadata', title: 'Tab context', commands: [{ id: 'sync-context', title: 'Context' }] },
        load: async () => new (load(join(dir, 'window-tab-metadata.cjs')).WindowTabMetadataService)({
          read: () => window.getBrowserTabModelSnapshot(), authorize: () => runtime.captureAuthorization(), profileId: () => 'headless-test',
          transaction: plan => window.applyBrowserTabModelTransaction(plan),
        }) }],
      confirmBeforeUnload: async () => false,
      ready: () => { report.mainReady = true },
    })
  }
  if (hostBlocked) {
    // Hold the HTTP response forever. No preload, host script, or React executes.
    void window.loadURL(origin + '/blocked/host').catch(() => {})
    await wait(() => held.has('/blocked/host'), 'entire host response blocked')
  } else {
    await window.loadURL(origin)
    report.events.push('late-host-loaded')
    await wait(() => [...held].some(path => path.includes('react.js')), 'React request held indefinitely')
  }
  assert.equal(native.getNativeBrowserShellIdForWebContents(window.webContents), null, 'unauthenticated policy must not expose native tabs')
  report.authGateVerified = true
  report.authReleasedUptime = clock()
  authenticated = true
  await runtime.refreshAuthorization()
  await native.waitForNativeBrowserShell(window.webContents)
  await wait(() => tabs().some(tab => {
    const state = webContents._getContentViewHandleDevToolsTopologyForTest(tab.webContentsHandleId)
    return tab.focused && state.viewportOwner === 'browser-window' && state.viewportVisible
      && state.guestNativeBoundsInWindow?.width > 0
  }), 'restored active viewport presented')
  report.contentViewportReadyUptime = clock()
  await wait(() => tabs().length === 2 && tabs().some(tab => tab.focused && tab.webContents?.getTitle() === 'Native one'), 'restored active native document')
  report.activeContentReadyUptime = clock()
  const original = tabs()
  report.restoredIds = original.map(tab => tab.webContentsHandleId)
  const target = original.find(tab => tab.url.endsWith('/two'))
  let busyFinished = false
  let busy = Promise.resolve()
  if (!hostBlocked) {
    const busyStarted = once(ipcMain, 'test:host-busy')
    busy = window.webContents.executeJavaScript('window.runHeadlessBusyProbe()').then(() => { busyFinished = true })
    await busyStarted
  }
  report.inputDispatchedUptime = clock()
  report.nativeInput = JSON.parse(probe.run(window.getNativeWindowHandle(), 'click', `radius.native-shell.tab.${target.webContentsHandleId}`))
  await wait(() => tabs().some(tab => tab.webContentsHandleId === target.webContentsHandleId && tab.focused), 'native activation while host renderer is busy', 600)
  report.nativeInputAcceptedUptime = clock()
  assert.equal(busyFinished, false, 'activation must not wait for the host renderer')
  report.activationWithoutRenderer = true
  await busy
  await native.waitForNativeBrowserShell(window.webContents)
  await wait(() => {
    const state = webContents._getContentViewHandleDevToolsTopologyForTest(target.webContentsHandleId)
    return state.viewportOwner === 'browser-window' && state.viewportVisible && state.guestNativeBoundsInWindow?.width > 0
  }, 'selected native content visible')
  const guest = tabs().find(tab => tab.webContentsHandleId === target.webContentsHandleId).webContents
  await guest.executeJavaScript('document.getElementById("probe").focus()')
  assert.equal(window.focusBrowserTabViewport(target.webContentsHandleId), true,
    JSON.stringify({ model: window.getBrowserTabModelSnapshot(), topology: webContents._getContentViewHandleDevToolsTopologyForTest(target.webContentsHandleId) }))
  report.textInput = JSON.parse(probe.run(window.getNativeWindowHandle(), 'type', 'headless native input'))
  await wait(async () => await guest.executeJavaScript('document.getElementById("probe").value') === 'headless native input', 'native page accepted text')
  const link = await guest.executeJavaScript('(()=>{const r=document.getElementById("next").getBoundingClientRect();return {x:r.x+10,y:r.y+10}})()')
  guest.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...link })
  guest.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...link })
  await wait(() => guest.getURL().endsWith('/page/navigated'), 'native page link navigation')
  await wait(() => runtime.session.getSnapshot().model.states.some(tab =>
    tab.id === target.webContentsHandleId && tab.url.endsWith('/page/navigated') && !tab.loading), 'main session observes page navigation without a host')
  report.linkNavigation = true
  const row = JSON.parse(probe.run(window.getNativeWindowHandle(), 'click', 'radius.native-shell.new-tab'))
  report.newTabInput = row
  await wait(() => tabs().length === 3, 'native new tab command')
  report.newTabCreated = true
  const created = tabs().find(tab => !report.restoredIds.includes(tab.webContentsHandleId))
  await wait(() => JSON.parse(probe.run(window.getNativeWindowHandle(), 'inspect', `radius.native-shell.tab.${created.webContentsHandleId}`)).present, 'new native tab row presented')
  report.closeTabInput = JSON.parse(probe.run(window.getNativeWindowHandle(), 'close', `radius.native-shell.tab.${created.webContentsHandleId}`))
  await wait(() => tabs().length === 2, 'native close button command')
  assert.deepEqual(tabs().map(tab => tab.webContentsHandleId), report.restoredIds)
  report.nativeCloseVerified = true
  await runtime.session.execute({ type: 'close', tabId: report.restoredIds[0] })
  const lastOriginalId = report.restoredIds[1]
  await wait(() => tabs().length === 1 && JSON.parse(probe.run(window.getNativeWindowHandle(), 'inspect',
    `radius.native-shell.tab.${lastOriginalId}`)).present, 'last original tab presented')
  report.lastTabCloseInput = JSON.parse(probe.run(window.getNativeWindowHandle(), 'close', `radius.native-shell.tab.${lastOriginalId}`))
  await wait(() => tabs().length === 1 && !report.restoredIds.includes(tabs()[0].webContentsHandleId),
    'native last-tab replacement without React or a host document')
  const replacement = tabs()[0]
  await wait(() => replacement.webContents?.getTitle() === 'Native new' && tabs()[0].focused,
    'replacement content is active and ready')
  const expectedIds = tabs().map(tab => tab.webContentsHandleId)
  report.lastTabReplacement = { originalIds: report.restoredIds, replacementId: replacement.webContentsHandleId,
    hostDocumentCommitted: window.webContents.getURL() !== '' }
  if (hostBlocked) assert.equal(report.lastTabReplacement.hostDocumentCommitted, false)
  await pause(250)
  report.heldImports = [...held]
  report.reactUnresolved = (hostBlocked ? held.has('/blocked/host') : held.has('/blocked/react.js')) && !hostLogs.some(line => String(line).includes('renderer:root-create-start'))
  assert(report.reactUnresolved)
  {
    const shellId = native.getNativeBrowserShellIdForWebContents(window.webContents)
    if (hostBlocked) {
    assert.equal(window.webContents.getURL(), '', 'The host document must never commit')
    report.hostDocumentBlocked = true
    void window.loadURL(origin + '/blocked/reload').catch(() => {})
    await wait(() => held.has('/blocked/reload'), 'replacement host response blocked')
    assert.equal(native.getNativeBrowserShellIdForWebContents(window.webContents), shellId, 'host navigation must not tear down native chrome')
    assert.deepEqual(tabs().map(tab => tab.webContentsHandleId), expectedIds)
    }
    // The no-host proof above is complete. Now attach/reload a real host and
    // exercise the production async client against the same native session.
    if (hostBlocked) {
      await window.loadURL(origin)
      await wait(() => hostLogs.some(line => String(line).includes('renderer:window-session-started')), 'late renderer connects to main')
    }
    assert.equal(native.getNativeBrowserShellIdForWebContents(window.webContents), shellId)
    // Attach the production annotation service only after the no-host proof.
    // The fixture supplies product policy; the metadata write/ack is native.
    await window.webContents.executeJavaScript(readFileSync(join(dir, 'renderer/window-client.js'), 'utf8'))
    await window.webContents.executeJavaScript(readFileSync(join(dir, 'renderer/tab-annotations.js'), 'utf8'))
    const chatAnnotation = { conversationId: 'headless-chat', scopeId: 'headless-scope',
      profileId: 'headless-test', projectPath: '/isolated/project', persistenceRootPath: '/isolated/project' }
    await window.webContents.executeJavaScript(`(async () => {
      const client = new WindowRuntimeClient.WindowSessionClient(window.browserShell.windowSession);
      await client.start();
      const id = ${expectedIds[0]};
      const source = { getSnapshot: () => {
        const tab = client.getSnapshot().model.states.find(tab => tab.id === id);
        return { tabs: tab ? [{ ...tab, tabId: id }] : [], tabGroups: [],
          getWebContentsById: () => { throw Error('Managed metadata must not read renderer holders'); } };
      }, subscribe: listener => client.subscribe(listener) };
      const { RendererTabMetadataSyncService } = NativeTabAnnotations;
      const service = new RendererTabMetadataSyncService({ mainOwned: () => true,
        commitManaged: (tabId, base, desired) => client.execute({ type: 'capability', capability: 'tab-metadata', command: 'sync-context',
          argument: { tabId, baseExtras: base?.radius?.tabExtras ?? null, extras: desired?.radius?.tabExtras ?? null,
            baseChat: base?.radius?.chat ?? null, chat: desired?.radius?.chat ?? null } }).then(result => result.accepted === true),
        extras: {
        getSnapshot: () => ({ [id]: { profileId: 'headless-test' } }),
        replacePersistedExtras: (_id, extras) => extras, subscribe: () => () => {},
      } });
      const owner = {}, expected = ${JSON.stringify(chatAnnotation)};
      try {
        service.bind(owner, source, { updateObservedState: () => {} }, { getTabChatRestoreMetadata: () => expected });
        await new Promise((resolve, reject) => {
          const deadline = performance.now() + 5000;
          const check = () => {
            const observed = client.getSnapshot().model.states.find(tab => tab.id === id)?.metadata?.radius?.chat;
            if (observed && Object.keys(observed).length === Object.keys(expected).length
              && Object.keys(expected).every(key => observed[key] === expected[key])) return resolve();
            if (performance.now() >= deadline) return reject(Error('Native annotation acknowledgement timed out: ' + JSON.stringify(observed)));
            setTimeout(check, 10);
          }; check();
        });
      } finally { service.release(owner); client.dispose(); }
    })()`)
    await wait(() => window.getBrowserTabModelSnapshot().states.find(tab => tab.id === expectedIds[0])?.metadata?.radius?.chat?.conversationId
      === chatAnnotation.conversationId, 'main observes native chat annotation after UI service release')
    assert.deepEqual(window.getBrowserTabModelSnapshot().states.find(tab => tab.id === expectedIds[0]).metadata.radius.chat, chatAnnotation)
    report.nativeChatAnnotation = chatAnnotation
    // Inject the test client only after the no-host proof has completed.
    report.events.push('client-module-injected')
    const clientResult = await window.webContents.executeJavaScript(`(async () => {
      console.info('CLIENT: start');
      const { WindowSessionClient } = WindowRuntimeClient;
      const client = new WindowSessionClient(window.browserShell.windowSession);
      await client.start();
      console.info('CLIENT: connected');
      const before = client.getSnapshot();
      const created = await client.execute({ type: 'open', url: ${JSON.stringify(origin + '/page/client')} });
      console.info('CLIENT: created ' + JSON.stringify({ created, snapshot: client.getSnapshot() }));
      if (!client.getSnapshot().model.ids.includes(created.tabId)) {
        await new Promise(resolve => { const off = client.subscribe(() => {
          if (client.getSnapshot().model.ids.includes(created.tabId)) { off(); resolve(); }
        }); });
      }
      const result = { sessionId: before.sessionId, before: before.model.ids, after: client.getSnapshot().model.ids, created };
      client.dispose(); return result;
    })()`)
    report.events.push('client-probe-complete')
    assert.equal(clientResult.sessionId, `browser-window:${window.id}`)
    assert.deepEqual(clientResult.before, expectedIds)
    assert.equal(clientResult.after.length, expectedIds.length + 1)
    await runtime.session.execute({ type: 'close', tabId: clientResult.created.tabId })
    report.events.push('client-created-tab-closed')
    // Target the host document explicitly; its adapter lifetime is under test.
    const reloaded = once(window.webContents, 'did-finish-load')
    window.webContents.reload()
    await Promise.race([reloaded, pause(10000).then(() => { throw Error('Host document reload did not finish') })])
    await wait(() => window.webContents.getURL() === origin + '/' && held.has('/blocked/react.js'), 'host reload while React remains blocked')
    assert.equal(native.getNativeBrowserShellIdForWebContents(window.webContents), shellId)
    assert.deepEqual(tabs().map(tab => tab.webContentsHandleId), expectedIds)
    const afterReload = await runtime.session.execute({ type: 'open', url: origin + '/page/after-reload' })
    assert.equal(tabs().length, expectedIds.length + 1)
    await runtime.session.execute({ type: 'close', tabId: afterReload.tabId })
    report.lateRendererClientVerified = true
    authenticated = false
    await runtime.refreshAuthorization()
  }
  await wait(() => native.getNativeBrowserShellIdForWebContents(window.webContents) === null, 'auth revocation removes native presentation')
  report.authRevocationVerified = true
  let staleReply
  authorization = () => new Promise(resolve => { staleReply = resolve })
  const staleAuthorization = runtime.refreshAuthorization()
  authorization = async () => false
  await runtime.refreshAuthorization()
  staleReply(true)
  await staleAuthorization
  assert.equal(native.getNativeBrowserShellIdForWebContents(window.webContents), null, 'stale authentication cannot reopen the native shell')
  await assert.rejects(runtime.session.execute({ type: 'open' }), /authorized/)
  report.staleAuthorizationFenced = true
  report.passed = true
  await finish()
}).catch(finish)

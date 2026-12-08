/* global process, setTimeout, setImmediate */
// Serialized into the owned product's main inspector. No global input or user data.
export async function exerciseHeadlessResilience({ origin, cycles = 12, nativeTransferOnly = false, desktopTransitions = false,
  desktopIncludeRawTransfers = false, desktopCheckpoint = null }) {
  const { e, w, p, probe, nativeShell } = globalThis.__headlessProduct
  const assert = process.mainModule.require('node:assert/strict')
  const result = globalThis.__headlessResilience = { phase: 'setup', cycles: [], globalInput: false, nativeTransferOnly,
    desktopIncludeRawTransfers, desktopTransitions: [] }
  const wait = async (check, label) => {
    for (let i = 0; i < 250; i++) {
      const value = await check()
      if (value) return value
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    throw Error(`Resilience timeout: ${result.phase}: ${label}`)
  }
  const inspect = (host, control) => JSON.parse(probe.run(host.getNativeWindowHandle(), 'inspect', control))
  const presented = async () => {
    const revision = w.getBrowserTabModelSnapshot().revision
    await wait(() => {
      const trace = JSON.parse(nativeShell.getNativeBrowserShellPerformanceTraceForTest('browser-window:' + w.id))
      return trace.samples.some(sample => sample.stage === 'stateUpdate' && sample.nativeRevision >= revision)
    }, 'AppKit consumed native model')
  }
  const open = async action => {
    const before = w.getBrowserTabModelSnapshot().ids
    probe.run(p.getNativeWindowHandle(), 'click', 'radius.native-shell.new-tab')
    const control = 'radius.omnibar.suggestion.window:action:' + action
    await wait(() => inspect(p, control).present, action)
    probe.run(p.getNativeWindowHandle(), 'click', control)
    const tab = await wait(() => w.getBrowserTabs().find(tab => !before.includes(tab.id)), 'created tab')
    await wait(() => tab.webContents && !tab.webContents.isLoading(), 'loaded tab')
    return tab
  }
  const original = w.getBrowserTabModelSnapshot()
  const chat = await open('new-chat')
  const chatGuest = chat.webContents
  await wait(() => chatGuest.executeJavaScript('Boolean(document.querySelector("[contenteditable=true]"))'), 'composer')
  await chatGuest.executeJavaScript('window.__resilienceIdentity="chat-document";document.querySelector("[contenteditable=true]").focus()')
  assert(w.focusBrowserTabViewport(chat.id))
  probe.run(p.getNativeWindowHandle(), 'type', 'unsent resilience draft')
  const readDraft = () => chatGuest.executeJavaScript('({identity:window.__resilienceIdentity,text:document.querySelector("[contenteditable=true]")?.textContent})')
  await wait(async () => (await readDraft()).text === 'unsent resilience draft', 'typed draft')
  const terminal = await open('new-terminal'), terminalGuest = terminal.webContents
  const terminalId = await wait(async () => {
    result.terminalBoot = await terminalGuest.executeJavaScript('({text:document.body.innerText,hosts:Array.from(document.querySelectorAll("[data-terminal-engine]")).map(n=>({...n.dataset})),bridge:typeof window.browserShell?.terminal})')
    return terminalGuest.executeJavaScript('document.querySelector("[data-terminal-session-state=running]")?.dataset.terminalSessionId')
  }, 'real PTY')
  const list = () => e.ipcMain._invokeHandlers.get('browser-shell:terminal:list')({ sender: w.webContents, senderFrame: w.webContents.mainFrame }, {})
  const initialPty = (await list()).find(session => session.id === terminalId)
  assert(initialPty?.pid, 'real PTY PID required')
  await terminalGuest.executeJavaScript('window.__resilienceIdentity="terminal-document";window.__resilienceOutput="";window.__resilienceUnsubscribe=window.browserShell.terminal.onData('+JSON.stringify(terminalId)+',event=>window.__resilienceOutput+=event.data);document.querySelector(".ghostty-terminal-input").focus()')
  assert(w.focusBrowserTabViewport(terminal.id))
  probe.run(p.getNativeWindowHandle(), 'type', "printf 'resilience-output-ok\\n'")
  terminalGuest.sendInputEvent({ type: 'keyDown', keyCode: 'Return' })
  terminalGuest.sendInputEvent({ type: 'keyUp', keyCode: 'Return' })
  await wait(() => terminalGuest.executeJavaScript('window.__resilienceOutput.includes("resilience-output-ok\\r\\n")'), 'PTY output')
  const web = w.createBrowserTab({ url: origin + '/page/resilience', active: true, partition: 'persist:profile-default' })
  assert(web, 'web fixture creation must succeed')
  await wait(() => web.webContents && !web.webContents.isLoading(), 'web page')
  const guest = web.webContents
  await guest.executeJavaScript('window.__resilienceIdentity="web-document";document.body.style.height="4000px";document.getElementById("probe").value="unsaved web input";window.scrollTo(0,650)')
  const readWeb = () => guest.executeJavaScript('({identity:window.__resilienceIdentity,value:document.getElementById("probe").value,scroll:scrollY})')
  await wait(async () => (await readWeb()).scroll === 650, 'scroll position')
  const expectedWeb = await readWeb(), expectedChat = await readDraft()
  const ids = [chat.id, terminal.id, web.id]
  const allContentsBefore = e.webContents.getAllWebContents().map(contents => contents.id)
  const listenerCounts = () => Object.fromEntries(['browser-tab-model-changed', 'browser-surface-message'].map(name => [name, w.listenerCount(name)]))
  const beforeListeners = listenerCounts()
  const checkState = async () => {
    assert.deepEqual(await readDraft(), expectedChat, 'chat draft/document survived')
    assert.deepEqual(await readWeb(), expectedWeb, 'web document/input/scroll survived')
    assert.equal(await terminalGuest.executeJavaScript('window.__resilienceIdentity'), 'terminal-document')
    const current = (await list()).find(session => session.id === terminalId)
    assert.equal(current?.pid, initialPty.pid, 'same PTY across pane moves')
    assert.equal(current?.state, 'running')
  }
  const recordCycle = cycle => {
    assert.deepEqual(listenerCounts(), beforeListeners, 'no owner listener accumulation')
    result.cycles.push({ cycle, ptyPid: initialPty.pid, listeners: listenerCounts(),
      contents: e.webContents.getAllWebContents().length, memory: process.memoryUsage(),
      renderers: e.app.getAppMetrics().filter(metric => metric.type === 'Tab').length })
  }
  const transitionWindow = async (event, action, settled) => {
    // Observe actual native window events, never manufacture fullscreen/Space
    // notifications. The display-owning runner keeps this window isolated.
    let observed = false
    const listener = () => { observed = true }
    p.on(event, listener)
    try {
      action()
      await wait(() => observed && settled(), event)
      assert.equal(e.screen.getDisplayMatching(p.getBounds()).id, Number(process.env.CODEX_VIRTUAL_DISPLAY_ID))
      // The probe independently rejects a window outside the owned NS screen.
      inspect(p, '')
      await checkState()
      const image = p.isMinimized() ? null : await guest.capturePage()
      if (image) assert(!image.isEmpty(), 'web content still produces a frame')
      result.desktopTransitions.push({ event, bounds: p.getBounds(), fullScreen: p.isFullScreen(), minimized: p.isMinimized(), frame: image?.getSize() })
    } finally {
      p.removeListener(event, listener)
    }
  }
  for (let cycle = 0; cycle < cycles; cycle++) {
    result.phase = `cycle-${cycle}`
    result.currentCycle = { cycle }
    const model = w.getBrowserTabModelSnapshot()
    const leaves = ids.map(id => model.layout.slots.find(slot => slot.root.kind === 'leaf' && slot.root.tabId === id).root)
    const others = model.layout.slots.filter(slot => !ids.includes(slot.root.tabId))
    const layout = { slots: [...others, { id: 'resilience-split', root: { kind: 'split', id: 'resilience-root', axis: 'horizontal',
      children: leaves, sizes: [0.3, 0.3, 0.4] } }], activeSlotId: 'resilience-split', focusedCellId: leaves[0].id }
    const commit = next => {
      const current = w.getBrowserTabModelSnapshot()
      assert(w.applyBrowserTabModelTransaction({ expectedRevision: current.revision, operations: [
        { type: 'setLayout', anchorWcId: chat.id, layoutJson: JSON.stringify(next) },
      ] }).success)
    }
    commit(layout)
    layout.slots.at(-1).root.sizes = [0.4, 0.35, 0.25]
    commit(layout)
    p.setSize(1000 + cycle % 3 * 35, 700 + cycle % 2 * 35)
    await checkState()
    if (desktopTransitions) {
      const expectedLayout = w.getBrowserTabModelSnapshot().layout
      assert(p.isFullScreenable(), 'production presentation window must support fullscreen')
      await transitionWindow('enter-full-screen', () => p.setFullScreen(true), () => p.isFullScreen())
      await transitionWindow('leave-full-screen', () => p.setFullScreen(false), () => !p.isFullScreen())
      assert.deepEqual(w.getBrowserTabModelSnapshot().layout, expectedLayout, 'fullscreen preserves split topology')
      await transitionWindow('minimize', () => p.minimize(), () => p.isMinimized())
      await transitionWindow('restore', () => p.restore(), () => !p.isMinimized())
      probe.run(p.getNativeWindowHandle(), 'click', 'radius.split-header.' + leaves[2].id)
      await wait(() => w.getBrowserTabModelSnapshot().activeTabId === web.id, 'native web pane selection')
      assert(w.focusBrowserTabViewport(w.getBrowserTab(web.id).webContentsHandleId))
      await guest.executeJavaScript('document.getElementById("probe").focus();document.getElementById("probe").select()')
      await wait(() => guest.executeJavaScript('document.hasFocus()'), 'post-transition web focus')
      const typed = 'native desktop input ' + cycle
      probe.run(p.getNativeWindowHandle(), 'type', typed)
      await wait(async () => (await readWeb()).value === typed, 'post-transition native input')
      await guest.executeJavaScript('document.getElementById("probe").value="unsaved web input"')
      // Focusing a scrolled-out input legitimately scrolls it into view.
      await guest.executeJavaScript('window.scrollTo(0,650)')
      probe.run(p.getNativeWindowHandle(), 'click', 'radius.split-header.' + leaves[1].id)
      await wait(() => w.getBrowserTabModelSnapshot().activeTabId === terminal.id, 'native terminal pane selection')
      assert(w.focusBrowserTabViewport(w.getBrowserTab(terminal.id).webContentsHandleId))
      await terminalGuest.executeJavaScript('document.querySelector(".ghostty-terminal-input").focus()')
      await wait(() => terminalGuest.executeJavaScript('document.hasFocus()'), 'post-transition terminal focus')
      const marker = 'desktop-transition-' + cycle
      result.currentCycle.terminalOwner = { tabId: terminal.id, handleId: w.getBrowserTab(terminal.id).webContentsHandleId,
        activeId: w.getBrowserTabModelSnapshot().activeTabId, contentsId: terminalGuest.id }
      result.currentCycle.terminalInput = JSON.parse(probe.run(p.getNativeWindowHandle(), 'type', "printf '" + marker + "\\n'"))
      terminalGuest.sendInputEvent({ type: 'keyDown', keyCode: 'Return' })
      terminalGuest.sendInputEvent({ type: 'keyUp', keyCode: 'Return' })
      await wait(async () => {
        result.currentCycle.terminalOutput = await terminalGuest.executeJavaScript('window.__resilienceOutput.slice(-3000)')
        result.currentCycle.terminalFocus = await terminalGuest.executeJavaScript('({focused:document.hasFocus(),active:document.activeElement?.className,input:document.querySelector(".ghostty-terminal-input")?.value,text:document.body.innerText,hosts:Array.from(document.querySelectorAll("[data-terminal-engine]")).map(n=>({...n.dataset}))})')
        return result.currentCycle.terminalOutput.includes(marker + '\r\n')
      }, 'post-transition PTY output')
      await checkState()
    }
    commit(model.layout)
    // Native presentation is asynchronous; a row still representing the old
    // split is not yet the standalone drag source this scenario requires.
    const flat = node => node.hidden ? [] : [node, ...(node.children ?? []).flatMap(flat)]
    await wait(() => !flat(JSON.parse(probe.run(p.getNativeWindowHandle(), 'tree', '')).tree)
      .some(node => node.identifier?.startsWith('radius.split-header.')), 'flat native presentation')
    if (desktopTransitions && !desktopIncludeRawTransfers) {
      // This lane isolates OS transitions. Raw transfer into an unmanaged
      // BrowserWindow is a separate ownership test, not a product tear-out.
      recordCycle(cycle)
      continue
    }
    const movingId = ids[cycle % ids.length]
    const movingGuestId = w.getBrowserTab(movingId).webContents.id
    const control = 'radius.native-shell.tab.' + movingId
    await presented()
    // Exiting single-tab rows can remain in the view tree during split reflow.
    // Deliver input only to the row AppKit would actually hit, not that replica.
    await wait(() => inspect(p, control).hittable, 'hittable moving row')
    result.currentCycle.before = w.getBrowserTabModelSnapshot()
    result.currentCycle.movingId = movingId
    let target
    if (nativeTransferOnly) {
      // Explicit API-level lane, not a substitute claim for pointer tear-out.
      target = new e.BrowserWindow({ show: false, webPreferences: { partition: 'persist:profile-default', contentviewTag: true },
        browserTabSessionWindow: { version: 3, tabs: [], groups: [], activeTabId: null }, browserTabSessionOptions: { partition: 'persist:profile-default' } })
      assert(target.transferBrowserTabs({ sourceWindowId: w.id, tabIds: [movingId], activeTabId: movingId,
        expectedSourceRevision: w.getBrowserTabModelSnapshot().revision, expectedRevision: target.getBrowserTabModelSnapshot().revision }).success)
    } else {
      probe.run(p.getNativeWindowHandle(), 'drag-begin', control)
      await wait(() => JSON.parse(probe.run(p.getNativeWindowHandle(), 'drag-preview', '')).visible, 'drag preview')
      probe.run(p.getNativeWindowHandle(), 'drag-out', '')
      await new Promise(resolve => setImmediate(resolve))
      await checkState()
      probe.run(p.getNativeWindowHandle(), 'drag-end', '')
      result.currentCycle.after = w.getBrowserTabModelSnapshot()
      result.currentCycle.windows = e.BrowserWindow.getAllWindows().map(candidate => ({ id: candidate.id, visible: candidate.isVisible(), ids: candidate.getBrowserTabModelSnapshot?.().ids }))
      target = await wait(() => e.BrowserWindow.getAllWindows().find(candidate => candidate.id !== w.id && candidate.getBrowserTabModelSnapshot?.().ids.includes(movingId)), 'tear-out owner')
    }
    assert.equal(target.getBrowserTab(movingId).webContents.id, movingGuestId)
    await checkState()
    const targetSnapshot = target.getBrowserTabModelSnapshot(), sourceSnapshot = w.getBrowserTabModelSnapshot()
    assert(w.transferBrowserTabs({ sourceWindowId: target.id, tabIds: [movingId], activeTabId: movingId,
      expectedSourceRevision: targetSnapshot.revision, expectedRevision: sourceSnapshot.revision }).success)
    if (nativeTransferOnly && !target.isDestroyed()) target.destroy()
    // The raw transfer primitive moves tabs, not window-close policy. Close
    // this now-empty fixture through the ordinary close lifecycle explicitly.
    if (!nativeTransferOnly && !target.isDestroyed()) {
      assert.deepEqual(target.getBrowserTabModelSnapshot().ids, [])
      target.close()
    }
    await wait(() => target.isDestroyed(), 'explicit empty-window close cleanup')
    await checkState()
    // Use the production native activation/focus handoff. A bare model setter
    // plus one immediate focus call can precede attachment of its viewport.
    await presented()
    const terminalControl = 'radius.native-shell.tab.' + terminal.id
    await wait(() => inspect(p, terminalControl).hittable, 'returned terminal row')
    probe.run(p.getNativeWindowHandle(), 'click', terminalControl)
    await wait(() => w.getBrowserTabModelSnapshot().activeTabId === terminal.id, 'returned terminal selection')
    await terminalGuest.executeJavaScript('document.querySelector(".ghostty-terminal-input").focus()')
    await wait(async () => {
      result.currentCycle.afterTransferFocus = {
        model: w.getBrowserTabModelSnapshot(), focusedContents: e.webContents.getFocusedWebContents()?.id,
        presentationFocused: p.isFocused(), ownerFocused: w.isFocused(),
        terminal: await terminalGuest.executeJavaScript('({focused:document.hasFocus(),active:document.activeElement?.className})'),
      }
      return result.currentCycle.afterTransferFocus.terminal.focused
    }, 'transferred terminal focus')
    const transferMarker = 'transfer-output-' + cycle
    probe.run(p.getNativeWindowHandle(), 'type', "printf '" + transferMarker + "\\n'")
    terminalGuest.sendInputEvent({ type: 'keyDown', keyCode: 'Return' })
    terminalGuest.sendInputEvent({ type: 'keyUp', keyCode: 'Return' })
    await wait(() => terminalGuest.executeJavaScript('window.__resilienceOutput.includes(' + JSON.stringify(transferMarker + '\r\n') + ')'), 'fresh output after transfer')
    result.currentCycle.freshTerminalOutput = true
    assert.deepEqual(listenerCounts(), beforeListeners, 'no owner listener accumulation')
    const transient = w.createBrowserTab({ url: origin + '/page/transient-' + cycle, active: false, partition: 'persist:profile-default' })
    assert(transient, 'transient fixture creation must succeed')
    const transientGuest = transient.webContents
    await w.requestCloseBrowserTabsSession([transient.id], { captureTabIds: [] }, (_id, _reload, reply) => reply(true), () => true)
    if (transientGuest) await wait(() => transientGuest.isDestroyed(), 'transient renderer retired')
    recordCycle(cycle)
  }
  if (desktopTransitions && desktopCheckpoint) {
    // Optional supervised checkpoint; no automated claim for VoiceOver/IME or
    // sleep/wake. The external operator must restore this fixture's draft.
    const fs = process.mainModule.require('node:fs')
    assert(!fs.existsSync(desktopCheckpoint + '.continue'), 'checkpoint must be fresh')
    const model = w.getBrowserTabModelSnapshot()
    const leaves = ids.map(id => model.layout.slots.find(slot => slot.root.kind === 'leaf' && slot.root.tabId === id).root)
    const layout = { slots: [...model.layout.slots.filter(slot => !ids.includes(slot.root.tabId)),
      { id: 'desktop-checkpoint', root: { kind: 'split', id: 'desktop-checkpoint-root', axis: 'horizontal', children: leaves, sizes: [0.4, 0.35, 0.25] } }],
      activeSlotId: 'desktop-checkpoint', focusedCellId: leaves[0].id }
    assert(w.applyBrowserTabModelTransaction({ expectedRevision: model.revision, operations: [
      { type: 'setLayout', anchorWcId: chat.id, layoutJson: JSON.stringify(layout) },
    ] }).success)
    result.phase = 'supervised-desktop-checkpoint'
    fs.writeFileSync(desktopCheckpoint + '.ready.json', JSON.stringify({ pid: process.pid, origin,
      windowId: p.id, chatId: chat.id, terminalId, webId: web.id, expectedDraft: expectedChat.text }))
    const deadline = Date.now() + 180000
    while (!fs.existsSync(desktopCheckpoint + '.continue')) {
      assert(Date.now() < deadline, 'supervised checkpoint timed out')
      await new Promise(resolve => setTimeout(resolve, 250))
    }
    await checkState()
    result.supervisedCheckpointStatePreserved = true
  }
  result.phase = 'content-crash-recovery'
  const crashed = new Promise(resolve => guest.once('render-process-gone', resolve))
  guest.forcefullyCrashRenderer()
  await crashed
  assert.deepEqual(await readDraft(), expectedChat, 'unrelated chat survives renderer crash')
  const recovered = new Promise(resolve => guest.once('did-finish-load', resolve))
  guest.reload()
  await recovered
  assert.equal(await guest.executeJavaScript('document.getElementById("probe").tagName'), 'INPUT')
  result.contentCrashRecovered = true
  result.phase = 'cleanup'
  globalThis.__headlessQuitTrace?.record('before-cleanup', { snapshot: globalThis.__headlessQuitTrace.snapshot() })
  await terminalGuest.executeJavaScript('window.__resilienceUnsubscribe();true')
  await w.requestCloseBrowserTabsSession(ids, { captureTabIds: [] }, (_id, _reload, reply) => reply(true), () => true)
  await wait(() => [chatGuest, terminalGuest, guest].every(contents => contents.isDestroyed()), 'closed guests destroyed')
  await wait(async () => !(await list()).some(session => session.id === terminalId && ['running', 'starting', 'stopping'].includes(session.state)), 'PTY stopped')
  await wait(() => !e.webContents.getAllWebContents().some(contents => !allContentsBefore.includes(contents.id)), 'no extra live web contents')
  assert.deepEqual(w.getBrowserTabModelSnapshot().ids, original.ids)
  globalThis.__headlessQuitTrace?.record('after-cleanup', { snapshot: globalThis.__headlessQuitTrace.snapshot() })
  result.preserved = { chatDraft: true, webInput: true, scroll: true, documentIdentity: true, terminalPid: initialPty.pid, terminalOutput: true }
  result.cleanup = { guestsDestroyed: true, ptyStopped: true, noExtraWebContents: true, listenerCountsStable: true }
  result.phase = 'complete'
  return result
}

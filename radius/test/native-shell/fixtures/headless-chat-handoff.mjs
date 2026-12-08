// Hold the heavy chat module, not the boot input, then hydrate under three
// different input owners. All input is scoped to the leased native window.
export async function exerciseChatHandoff({ origin, mainChunk }) {
  const { w, p, probe } = globalThis.__headlessProduct
  const assert = process.mainModule.require('node:assert/strict')
  const result = globalThis.__chatHandoff = { cases: [], globalInput: false }
  const wait = async (check, label) => {
    const end = Date.now() + 10000
    while (Date.now() < end) {
      const value = await check()
      if (value) return value
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    throw Error('Chat handoff timeout: ' + label)
  }
  const inspect = () => JSON.parse(probe.run(p.getNativeWindowHandle(), 'inspect', 'radius.omnibar.input'))
  const web = w.getBrowserTabs().find(tab => tab.url.startsWith(origin))
  for (const mode of ['composer', 'search', 'background']) {
    const tab = w.createBrowserTab({ url: 'about:blank', active: true, partition: 'persist:profile-default' })
    const guest = await wait(() => w.getBrowserTab(tab.id)?.webContents, 'guest')
    const held = []
    guest.debugger.attach('1.3')
    guest.debugger.on('message', (_event, method, params) => { if (method === 'Fetch.requestPaused') held.push(params.requestId) })
    try {
      await guest.debugger.sendCommand('Fetch.enable', { patterns: [{ urlPattern: '*'+mainChunk, requestStage: 'Request' }] })
      w.navigateBrowserTabWithOptions(tab.id, 'radius://chat/?radiusInitialComposerFocus=1', {})
      probe.run(p.getNativeWindowHandle(), 'key-window', '')
      // Establish starting input only after the new viewport has attached.
      // No focus call repairs the page after the held module is released.
      await wait(() => w.focusBrowserTabViewport(tab.id), 'initial viewport attached')
      await wait(async () => held.length && await guest.executeJavaScript(`!!document.querySelector('textarea[data-radius-boot-composer-input]') && document.activeElement?.tagName==='TEXTAREA' && document.hasFocus()`), 'focused boot with app blocked')
      const marker = 'draft-before-hydration-'+mode
      probe.run(p.getNativeWindowHandle(), 'type', marker)
      await wait(async () => await guest.executeJavaScript(`document.querySelector('textarea[data-radius-boot-composer-input]')?.value`) === marker, 'native boot input delivery')
      if (mode === 'search') {
        probe.run(p.getNativeWindowHandle(), 'command-t-and-type', 'search-keeps-input')
        await wait(() => inspect().editing, 'search owner')
      } else if (mode === 'background') {
        const row = 'radius.native-shell.tab.'+web.id
        await wait(() => JSON.parse(probe.run(p.getNativeWindowHandle(), 'inspect', row)).present, 'source tab row')
        probe.run(p.getNativeWindowHandle(), 'click', row)
        await wait(async () => w.getBrowserTabModelSnapshot().activeTabId === web.id &&
          await web.webContents.executeJavaScript('document.hasFocus()'), 'source selection and input handoff')
        await web.webContents.executeJavaScript('document.getElementById("probe").focus()')
        await wait(() => JSON.parse(probe.run(p.getNativeWindowHandle(), 'inspect', '')).canType, 'source native input')
        probe.run(p.getNativeWindowHandle(), 'type', 'before-')
      }
      const paused = held.length
      const beforeRelease = await guest.executeJavaScript(`({text:document.querySelector('textarea[data-radius-boot-composer-input]')?.value,url:location.href})`)
      assert.equal(beforeRelease.text, marker, 'switching input owner does not clear the blocked boot draft')
      await guest.debugger.sendCommand('Fetch.disable')
      await wait(() => guest.executeJavaScript(`!!document.querySelector('[contenteditable=true]') && !document.querySelector('textarea[data-radius-boot-composer-input]')`), 'hydrated handoff')
      const state = await guest.executeJavaScript(`({text:document.querySelector('[contenteditable=true]').textContent,focused:document.hasFocus()&&document.activeElement?.getAttribute('contenteditable')==='true'})`)
      const entry = { mode, pausedRequests: paused, beforeRelease, state, activeTabId: w.getBrowserTabModelSnapshot().activeTabId, tabId: tab.id }
      result.cases.push(entry)
      assert.equal(state.text, marker, 'boot draft survives hydration')
      if (mode === 'composer') {
        assert(state.focused, 'composer retains input')
        probe.run(p.getNativeWindowHandle(), 'type', '-after')
        await wait(() => guest.executeJavaScript(`document.querySelector('[contenteditable=true]').textContent.endsWith('-after')`), 'typing after replay startup')
      } else if (mode === 'search') {
        assert.equal(state.focused, false)
        assert.equal(inspect().value, 'search-keeps-input')
        assert(inspect().editing)
        probe.run(p.getNativeWindowHandle(), 'type', '-after')
        assert.equal(inspect().value, 'search-keeps-input-after')
        probe.run(p.getNativeWindowHandle(), 'local-key', 'escape')
      } else {
        assert.equal(state.focused, false)
        assert.equal(w.getBrowserTabModelSnapshot().activeTabId, web.id)
        probe.run(p.getNativeWindowHandle(), 'type', 'background-keeps-input')
        await wait(() => web.webContents.executeJavaScript('document.getElementById("probe").value.includes("background-keeps-input")'), 'background owner retained')
      }
      entry.draftRetained = true; entry.inputOwnerPreserved = true
    } finally {
      if (!guest.isDestroyed() && guest.debugger.isAttached()) guest.debugger.detach()
      await w.requestCloseBrowserTabsSession([tab.id], { captureTabIds: [] }, (_id, _reload, reply) => reply(true), () => true)
    }
  }
  return result
}

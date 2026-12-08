/* global process, setTimeout */
// Observation only, installed in an isolated product fixture before cleanup.
// Keep events in memory; write only on cancellation/exit so tracing does not
// block the native vote with synchronous disk writes.
export function observeHeadlessQuit({ path }) {
  const { e, w } = globalThis.__headlessProduct
  const fs = process.mainModule.require('node:fs')
  const events = [], documents = new Map(), releases = []
  let sequence = 0
  const snapshot = () => w.isDestroyed() ? null : {
    windowId: w.id, activeTabId: w.getBrowserTabModelSnapshot().activeTabId,
    tabs: w.getBrowserTabs().map(tab => {
      const wc = tab.webContents
      return { tabId: tab.id, fixturePage: ['one', 'two', 'lazy'].find(name => tab.url?.endsWith('/page/' + name)) ?? null,
        contentsId: wc?.id ?? null, loading: wc && !wc.isDestroyed() ? wc.isLoadingMainFrame() : null,
        navigation: wc ? documents.get(wc.id)?.navigation ?? 0 : null }
    }),
  }
  const record = (stage, detail = {}) => {
    events.push({ sequence: ++sequence, at: Date.now(), stage, ...detail })
    if (events.length > 256) events.shift()
  }
  const flush = () => fs.writeFileSync(path, JSON.stringify(events, null, 2))
  const on = (emitter, name, listener) => {
    emitter.on(name, listener)
    releases.push(() => emitter.removeListener(name, listener))
  }
  const observe = contents => {
    if (documents.has(contents.id)) return
    const doc = { navigation: 0 }
    documents.set(contents.id, doc)
    on(contents, 'did-start-navigation', (_event, _url, sameDocument, mainFrame) => {
      if (mainFrame && !sameDocument) record('document-navigation-started', { contentsId: contents.id })
    })
    on(contents, 'did-navigate', () => {
      doc.navigation++
      record('document-committed', { contentsId: contents.id, navigation: doc.navigation })
    })
    on(contents, 'destroyed', () => record('document-destroyed', { contentsId: contents.id }))
  }
  for (const contents of e.webContents.getAllWebContents()) observe(contents)
  on(e.app, 'web-contents-created', (_event, contents) => observe(contents))
  on(e.app, 'before-quit', () => record('before-quit', { snapshot: snapshot() }))
  on(w, 'window-close-diagnostic', (_event, detail) => {
    if (!['shell-accepted', 'guest-pass-start', 'guest-document-changed', 'transaction-cancel', 'transaction-commit'].includes(detail.nativeStage)) return
    record(detail.nativeStage, { nativeTimestampMs: detail.nativeTimestampMs, snapshot: snapshot() })
  })
  on(w, 'browser-window-close-cancelled', () => { record('cancelled', { snapshot: snapshot() }); flush() })
  on(e.app, 'quit', () => { record('quit'); flush() })
  return { snapshot, record, dispose: () => { for (const release of releases) release() } }
}

// Cleanup can select an on-demand restored tab whose initial navigation has
// not even started yet. isLoading() === false is not sufficient readiness.
// This is a fixture precondition, not an application quit retry or unload vote.
export async function settleHeadlessQuit({ timeoutMs = 5000 } = {}) {
  const { w } = globalThis.__headlessProduct
  const tabId = w.getBrowserTabModelSnapshot().activeTabId
  const expected = w.getBrowserTab(tabId)
  if (!expected || !/\/page\/(one|two|lazy)$/u.test(expected.url)) throw Error('Expected a restored fixture page after cleanup')
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (w.isDestroyed() || w.getBrowserTabModelSnapshot().activeTabId !== tabId) throw Error('Restored quit target changed')
    const contents = w.getBrowserTab(tabId)?.webContents
    if (contents && !contents.isDestroyed() && contents.getURL() === expected.url && !contents.isLoadingMainFrame()
      && await contents.executeJavaScript('document.readyState === "complete" && Boolean(document.querySelector("#probe"))')) {
      if (w.isDestroyed() || w.getBrowserTabModelSnapshot().activeTabId !== tabId
        || w.getBrowserTab(tabId)?.webContents !== contents || contents.isDestroyed()) throw Error('Restored quit target changed')
      const ready = { tabId, contentsId: contents.id, committed: true }
      globalThis.__headlessQuitTrace?.record('restored-selection-ready', ready)
      return ready
    }
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw Error('Restored selected document did not become ready before quit')
}

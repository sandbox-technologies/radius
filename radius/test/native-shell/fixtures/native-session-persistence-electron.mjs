import { app, BrowserWindow, session } from 'electron'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import process from 'node:process'
import console from 'node:console'
import { setTimeout, setImmediate } from 'node:timers'
import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
const dir = process.env.RADIUS_PERSISTENCE_DIR
const phase = process.env.RADIUS_PERSISTENCE_PHASE
const { default: store } = await import(pathToFileURL(join(dir, 'store.cjs')).href)
const { default: { createProfileSessionWriter } } = await import(pathToFileURL(join(dir, 'writer.cjs')).href)
const { default: { createUndoLedgerClient } } = await import(pathToFileURL(join(dir, 'client.cjs')).href)
const historyLabels = history => ({ ...history, entries: history.entries.map(({ url, title }) => ({ url, ...(title ? { title } : {}) })) })
const { default: { NativeAgentTabsService } } = await import(pathToFileURL(join(dir, 'agents.cjs')).href)
const { default: { nativeAgentTabOwnership: ownership, registerNativeAgentTabsWindow } } = await import(pathToFileURL(join(dir, 'registry.cjs')).href)
const { default: { electronWindowDriver } } = await import(pathToFileURL(join(dir, 'driver.cjs')).href)
app.setPath('userData', join(dir, 'profile'))
app.on('window-all-closed', () => {})
const partition = 'persist:native-persistence'
globalThis.__persistenceRegistry = {
  getDefaultProfileId: () => 'fixture',
  getProfile: id => id === 'fixture' ? { id, partition } : null,
}
const history = { activeIndex: 1, entries: [{ url: 'https://lazy.test/back', title: 'Back' },
  { url: 'https://lazy.test/current', title: 'Current' }, { url: 'https://lazy.test/forward', title: 'Forward' }] }
const favicons = Array.from({ length: 20 }, (_, i) => `https://lazy.test/icon-${i}.png`)
const empty = { opaque: { keep: ['empty', 7] }, radius: { group: {
  id: 'project-chat:/fixture', kind: 'project-chat', projectId: '/fixture', savedGroupId: 'saved-empty', createdAt: 17,
} } }
app.whenReady().then(async () => {
  app.setActivationPolicy('accessory')
  const native = session.fromPartition(partition)
  const saved = phase === 'restart' ? native.getBrowserTabSession().windows[0] : {
    id: 'window-1', updatedAt: 1, activeTabId: 'active',
    tabs: [
      { id: 'lazy', url: history.entries[1].url, favicons, navigationHistory: history, restoreDisposition: 'on-demand', metadata: { opaque: ['lazy'] } },
      { id: 'active', url: 'about:blank', restoreDisposition: 'immediate', metadata: { radius: { chat: { conversationId: 'fixture-chat' } } } },
    ], groups: [
      { id: 'empty-project', name: 'Empty project', collapsed: false, createdAt: 17, tabIds: [], preserveWhenEmpty: true, metadata: empty },
    ],
  }
  const window = new BrowserWindow({ show: false, browserTabSessionWindow: saved,
    browserTabSessionOptions: { partition }, webPreferences: { partition: 'ui-only' } })
  const tabs = window.getBrowserTabs()
  assert.equal(tabs[0].materialized, false)
  assert.equal(window.webContents.getURL(), '')
  if (phase === 'save') {
    assert.equal(tabs.length, 2)
    const active = tabs[1].webContents
    await active.loadURL('data:text/html,<title>First</title>')
    await active.loadURL('data:text/html,<title>Last</title>')
    const driver = electronWindowDriver(window, { newTabOptions: url => ({ url: url || 'about:blank', partition,
      allowPopups: true, resultMode: 'details' }), confirmBeforeUnload: async () => true })
    const agents = new NativeAgentTabsService({ read: () => window.getBrowserTabModelSnapshot(), execute: driver.execute,
      transaction: plan => window.applyBrowserTabModelTransaction(plan) }, ownership)
    registerNativeAgentTabsWindow(window, agents)
    const command = async (kind, input = {}) => {
      console.log('NATIVE_AGENT_STAGE', kind, input.tabId || '')
      const result = await agents.handleCommand({kind, requestId: 'fixture', ownerId: 'fixture-owner', ...input})
      assert.equal(result.ok, true, result.error)
      console.log('NATIVE_AGENT_DONE', kind)
      return result
    }
    await command('commitClaim', {tabId:String(tabs[1].id)})
    assert.equal(ownership.ownership(tabs[1].id), 'borrowed')
    const owned = await command('open', {url:'about:blank',groupTitle:'Native agent task'})
    const ownedId = Number(owned.tab.tabId)
    const second = await command('open', {url:'about:blank',groupTitle:'Native agent task'})
    assert.equal(second.tab.groupId, owned.tab.groupId, 'native task groups are reused')
    await command('release', {tabId:second.tab.tabId,closeOwned:true})
    assert.equal(window.getBrowserTabModelSnapshot().activeTabId, tabs[1].id, 'background open and claim never activate their pages')
    const source = window.getBrowserTab(ownedId).webContents
    await source.loadURL('data:text/html,<title>Agent popup source</title>')
    const popup = async (wc, features = '') => {
      console.log('NATIVE_AGENT_POPUP_REQUEST', wc.id, wc.getURL(), wc.isLoading())
      const opened = once(wc, 'new-window')
      await wc.executeJavaScript(`window.open("about:blank", "_blank", ${JSON.stringify(features)}); true`)
      console.log('NATIVE_AGENT_POPUP_SCRIPT_FINISHED', wc.id, window.getBrowserTabModelSnapshot().ids)
      const [, , , childId] = await opened
      assert.equal(ownership.ownership(childId), 'owned', 'ownership is present at native popup delivery')
      return childId
    }
    const childId = await popup(source)
    const grandchildId = await popup(window.getBrowserTab(childId).webContents)
    const pendingId = await popup(window.getBrowserTab(grandchildId).webContents, 'width=320,height=240')
    assert.equal(window.getBrowserTab(pendingId), null, 'popup windows remain detached until destination adoption')
    await window.requestCloseBrowserTab(grandchildId, (_reload, reply) => reply(true))
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(ownership.ownership(pendingId), 'owned', 'pending handoff survives opener close and model pruning')
    const destination = new BrowserWindow({show:false,browserTabSessionWindow:{tabs:[]},browserTabSessionOptions:{partition},
      webPreferences:{partition:'ui-only'}})
    const destinationDriver = electronWindowDriver(destination, {newTabOptions:()=>({partition}),confirmBeforeUnload:async()=>true})
    const destinationAgents = new NativeAgentTabsService({read:()=>destination.getBrowserTabModelSnapshot(),execute:destinationDriver.execute,
      transaction:plan=>destination.applyBrowserTabModelTransaction(plan)}, ownership)
    registerNativeAgentTabsWindow(destination,destinationAgents)
    assert.equal(destination.promoteDetachedWebContents(pendingId,{highlighted:true,currentWindowCauseJson:'{}'}).promoted,true)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(ownership.ownership(pendingId),'owned','destination adopts the existing policy and exact native id')
    assert.equal(destination.webContents.getURL(),'')
    destination.destroy()
    assert.equal(await window.requestCloseBrowserTab(ownedId, (_reload, reply) => reply(true)), true)
    assert.equal(ownership.ownership(childId), 'owned', 'opener closure cannot erase inherited policy')
    await driver.execute({type:'activate',tabId:tabs[1].id})
    assert.equal(window.getBrowserTabs()[0].materialized, false)
    const expected = {
      ids: tabs.slice(0, 2).map(tab => tab.id), excludedId: childId, popupIds: [childId, grandchildId, pendingId],
      detachedHandoff: true,
      history: { activeIndex: active.navigationHistory.getActiveIndex(), entries: active.navigationHistory.getAllEntries().map(({ url, title }) => ({ url, title })) },
    }
    store.assignTabSessionWindowId(window.id, 'obsolete-window')
    const worker = createUndoLedgerClient(() => new Worker(join(dir, 'worker.cjs')))
    const write = createProfileSessionWriter({
      prepareWindow: async request => {
        const receipt = await worker.service.prepareWindow(request)
        // Change only the destination after the worker prepared the file,
        // before the main process checks current() and commits the rename.
        if (request.sessionId === 'obsolete-window') {
          assert.ok(receipt.token)
          store.assignTabSessionWindowId(window.id, 'window-1')
        }
        return receipt
      },
      discardWindow: token => worker.service.discardWindow(token),
    })
    const context = () => ({ ...store.tabSessionWindowWriteContext('fixture', window), skipPreparedEmpty: false })
    const results = []
    const persistence = window.tabs.managePersistence({
      policy: () => ({ revision: ownership.getVersion(), excludedBrowserTabIds: ownership.ownedTabIds() }),
      context,
      persist: async (capture, excluded, current, captured) => {
        assert.deepEqual(captured, context())
        const result = await write({ ...captured, capture, excludedTabIds: [...excluded] }, current)
        results.push([captured.sessionId, result])
        return result
      },
      observePolicy: changed => ownership.subscribe(changed),
      report: error => { throw error },
    })
    assert.equal(await persistence.flush(), true)
    persistence.dispose()
    await worker.close()
    assert.deepEqual(results, [['obsolete-window', 'stale'], ['window-1', 'written']])
    const { windows } = native.getBrowserTabSession()
    assert.deepEqual(windows.map(entry => entry.id), ['window-1'])
    const readback = windows[0]
    assert.deepEqual(readback.tabs.map(tab => tab.browserTabId), expected.ids)
    assert.deepEqual(historyLabels(readback.tabs[0].navigationHistory), history)
    assert.deepEqual(historyLabels(readback.tabs[1].navigationHistory), expected.history)
    assert(readback.tabs[1].navigationHistory.entries.every(entry => typeof entry.pageState === 'string' && entry.pageState.length > 0))
    expected.nativeHistory = readback.tabs.map(tab => tab.navigationHistory)
    assert.deepEqual(readback.tabs[0].favicons, favicons)
    expected.sessionKeys = readback.tabs.map(tab => tab.sessionKey)
    assert(expected.sessionKeys.every(key => typeof key === 'string' && key.length === 36))
    assert.equal(new Set(expected.sessionKeys).size, readback.tabs.length)
    assert.equal(readback.groups.length, 1)
    assert.equal(JSON.stringify(readback).includes('fixture-owner'), false)
    assert.equal(window.getBrowserTabs()[0].materialized, false)
    writeFileSync(join(dir, 'save.json'), JSON.stringify(expected, null, 2))
  } else {
    const expected = JSON.parse(readFileSync(join(dir, 'save.json'), 'utf8'))
    assert.deepEqual(tabs.map(tab => tab.id), expected.ids)
    assert.deepEqual(saved.tabs.map(tab => tab.navigationHistory), expected.nativeHistory)
    assert.deepEqual(saved.tabs.map(tab => tab.sessionKey), expected.sessionKeys)
    assert.deepEqual(saved.tabs[0].favicons, favicons)
    assert.deepEqual(historyLabels(saved.tabs[0].navigationHistory), history)
    assert.deepEqual(historyLabels(saved.tabs[1].navigationHistory), expected.history)
    assert.equal(saved.tabs[1].metadata.radius.chat.conversationId, 'fixture-chat')
    assert.equal(saved.groups.length, 1)
    assert.deepEqual(saved.groups[0].metadata.opaque, empty.opaque)
    assert.deepEqual(saved.groups[0].metadata.radius, empty.radius)
    assert.equal(window.getBrowserTabModelSnapshot().activeTabId, expected.ids[1])
    writeFileSync(join(dir, 'restart.json'), JSON.stringify({ hostURL: window.webContents.getURL(),
      lazyMaterialized: tabs[0].materialized, agentExcluded: !tabs.some(tab => tab.id === expected.excludedId), ids: tabs.map(tab => tab.id) }, null, 2))
  }
  // Compact model observations intentionally omit favicon lists. Assert the
  // native capture contract, not an optional presentation field.
  let recaptured
  for (let attempt = 0; attempt < 20; attempt++) {
    try { recaptured = await window.captureBrowserTabSession(); break }
    catch (error) {
      if (!/changed during capture/.test(String(error))) throw error
      await new Promise(resolve => setTimeout(resolve, 10))
    }
  }
  assert(recaptured, 'Native capture did not settle')
  assert.deepEqual(JSON.parse(recaptured.sessionJSON).window.tabs.find(tab => tab.browserTabId === tabs[0].id).favicons, favicons)
  console.log(`NATIVE_PERSISTENCE_${phase.toUpperCase()}_PASSED`)
  window.destroy()
  app.quit()
}).catch(error => { console.error(error); app.exit(1) })

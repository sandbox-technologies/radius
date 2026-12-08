/* global require, process, setTimeout, clearTimeout */
/* eslint-disable @typescript-eslint/no-require-imports -- Electron main-process fixture is CommonJS. */
const { app, BrowserWindow, screen } = require('electron')
const assert = require('node:assert/strict')
const { readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { createServer } = require('node:http')
const runDir = process.env.RADIUS_KEYBOARD_FOCUS_RUN_DIR
const probe = require(join(runDir, 'window-probe.node'))
const runtime = readFileSync(join(runDir, 'runtime.js'), 'utf8')
const observe = readFileSync(join(runDir, 'observe.js'), 'utf8').replace(/^"use strict";\s*/, '')
const pageFocus = readFileSync(join(runDir, 'page-focus.js'), 'utf8')
app.setPath('userData', join(runDir, 'profile'))
app.on('window-all-closed', () => {})
const report = { stages: [], inputRestores: [], numberedInputRestores: [], nativeSubmissions: [], versions: process.versions, hiddenWindowsOnly: true, globalInput: false }
const pause = ms => new Promise(r => setTimeout(r, ms))
async function waitFor(check, label) {
  for (let i = 0; i < 200; i++) { if (await check()) return; await pause(10) }
  throw Error(`Timed out: ${label}`)
}
const page = id => 'data:text/html,' + encodeURIComponent(`<input id="editor" autofocus><script>
window.keys=[];addEventListener('keydown',e=>{keys.push({key:e.key,command:e.metaKey});if(e.metaKey)e.preventDefault()})
</script><textarea id="terminal"></textarea><div id="composer" contenteditable="true"></div><script>
${pageFocus}
new PageInputFocus(document,()=>document.getElementById('editor').focus()).start();
</script><title>${id}</title>`)
app.whenReady().then(async () => {
  app.setActivationPolicy('accessory')
  const server = createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html')
    // Like a typing site: no autofocus input, only page-level keyboard handlers.
    res.end(`<!doctype html><title>Owned keyboard page</title><body><main>Press any key to begin typing.</main><script>window.keys=[];addEventListener('keydown',e=>{keys.push({key:e.key,command:e.metaKey});if(e.metaKey)e.preventDefault()})</script></body>`)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  const w = new BrowserWindow({ show: false, width: 800, height: 600,
    webPreferences: { contentviewTag: true, nodeIntegration: true, contextIsolation: false },
    browserTabSessionWindow: { version: 3, groups: [], activeTabId: 'a',
      tabs: ['a', 'b', ...Array.from({ length: 9 }, (_, i) => `extra-${i}`)].map(id => ({ id, url: page(id) })) }, browserTabSessionOptions: { maxTabs: 11 } })
  try {
    // A hidden NSWindow cannot prove a visible-document focus receipt. Place
    // and show only this fixture on the exact leased display, without activation.
    const display = screen.getAllDisplays().find(d => d.id === Number(process.env.CODEX_VIRTUAL_DISPLAY_ID))
    assert(display, 'Visible focus acceptance requires an owned display')
    w.setBounds({ x: display.bounds.x + 40, y: display.bounds.y + 40, width: 800, height: 600 })
    const bounds = w.getBounds(), d = display.bounds
    assert(bounds.x >= d.x && bounds.y >= d.y && bounds.x + bounds.width <= d.x + d.width && bounds.y + bounds.height <= d.y + d.height)
    report.isolatedDisplayId = display.id
    await w.loadURL('data:text/html,<input id="host">')
    await waitFor(() => w.getBrowserTabs().length === 11 && w.getBrowserTabs().every(t => t.webContents && !t.loading), 'restored pages')
    const tabs = w.getBrowserTabs().slice(0, 2)
    // Materialize both disposable pages before observing the inactive page's
    // event log; a never-shown restored tab has no running document yet.
    w.setBrowserTabViewports(tabs.map((t, index) => ({ webContentsHandleId: t.webContentsHandleId,
      visible: true, bounds: { x: index * 400, y: 0, width: 400, height: 600 } })))
    for (const tab of tabs) await waitFor(() => tab.webContents.executeJavaScript('Array.isArray(window.keys)'), 'page fixture ready')
    await w.webContents.executeJavaScript(`(() => {
      // This fixture constructs an unmanaged Electron window; main-owned
      // product navigation is exercised by headless-radius-electron instead.
      const isMainOwnedWindow=()=>false;
      const React={useCallback:callback=>callback,useEffect:effect=>effect()};const manager={list:()=>window.webContents.getAll({adopt:true}),observedState:handle=>handle};
      const managerRef={current:manager},activeTabIdRef={current:null},tabSlotsRef={current:{}};
      const pendingActiveGuestFocusRequestRef={current:null},activeGuestFocusRequestIdRef={current:0},activeGuestFocusAttemptRequestIdRef={current:null};
      const provisionalActiveGuestFocusRequestRef={current:null};
      let currentIntent=null,nextIntent=0,blocked=false,staleId=null;
      const requestBrowserFocus=(targetTabId,target)=>currentIntent={targetTabId,target,requestId:++nextIntent};
      const getBrowserFocusIntent=()=>currentIntent,isCurrentBrowserFocusIntent=intent=>intent===currentIntent;
      const activeGuestFocusCellId=()=>null,resolveActiveGuestFocusMode=(mode)=>mode??'page';
      const shouldFocusActiveGuest=request=>request.focusMode!=='preserve'&&request.activeTabId===request.targetTabId;
      const staleElement={getBoundWebContentsId:()=>staleId,focusGuest:()=>{throw Error('stale DOM focus')}};
      const activeContentViewRegistry={getActive:()=>staleElement,getCell:()=>staleElement,setActiveCellId:()=>{}};
      const rendererOmniboxSessionLifecycleService={isPageFocusBlocked:()=>blocked},rendererOmniboxActivationService={getPendingRequest:()=>null};
      const asTerminalFocusTarget=target=>target,focusTerminalContentView=()=>false,fanOutInternalPageMessage=()=>{};
      window.focusTrace=[];
      const recordBenchmarkEvent=(name,data)=>window.focusTrace.push({name,data}),recordBenchmarkDuration=()=>{},ensureTabEventClientBinding=()=>{},logTabSelectionDebug=()=>{};
      let observedState={},observationCleanup=null;
      const readAcceptedNativeProjection=()=>({statesById:new Map()}),workspaceModel={
        getLatest:()=>({splits:window.webContents.getCurrentWindowSnapshot().layout}),
        activateTabSlot:target=>{const nativeResult=window.webContents.activateTabSlot(target);return {nativeResult,snapshot:{splits:window.webContents.getCurrentWindowSnapshot().layout}}},
        activateAdjacentTabSlot:direction=>{const nativeResult=window.webContents.activateAdjacentTabSlot(direction);return {nativeResult,snapshot:{splits:window.webContents.getCurrentWindowSnapshot().layout}}}};
      const benchmarkTime=(_name,fn)=>fn(),unstable_batchedUpdates=fn=>fn(),tabFromWebContents=handle=>handle,
        browserStateWithProjectedActiveTab=state=>state,rendererTabDisplayMetadataStore={get:()=>null},
        rendererTabContentRuntimeService={getBrowserNavigationHistory:()=>null};
      const browserPresentation={getLatest:()=>({ready:true,loading:!!observedState.loading,loadProgress:observedState.loadProgress??0,
        canGoBack:!!observedState.canGoBack,canGoForward:!!observedState.canGoForward,devToolsOpened:!!observedState.devToolsOpened,
        title:observedState.title??'',currentUrl:observedState.url??'',tabs:[]}),stage:()=>{},publishLatest:()=>{},publish:()=>{throw Error('Fixture mirrors state before the observer')}};
      const getActiveWebContents=()=>{const handle=manager.list().find(t=>t.id===activeTabIdRef.current);return {id:handle.id,
        observeState:callback=>handle.observeState(state=>{observedState=state;callback(state)})}};
      const buildNewtabCommands=()=>({observeStateUrl:()=>false}),refreshTabPresentation=()=>{},toUserFacingInternalPageUrl=url=>url;
      const observedActiveTabUrlByIdRef={current:new Map()},createdChatFocusAwaitingObservedUrlRef={current:new Set()},
        previousLoadingRef={current:false},previousActiveTabIdRef={current:null};
      const activeTabId=null,captureActiveTabThumbnail=()=>{};
      const isLatestWorkspaceTabPinned=()=>false,scheduleActiveTabNavigationHistoryRefresh=()=>{};
      const getWebContentsNamespace=()=>window.webContents,activeTabIdFromNativeSnapshot=s=>s.activeTabId;
      const reconcileNativeWindowHandles=(_ids,snapshot)=>{activeTabIdRef.current=snapshot.activeTabId;manager.list()};
      // Every native page is adopted up front, so slot activation never has a missing handle to reconcile.
      const reconcileActivatedSlotHandles=()=>true;
      const foldWorkspaceSplits=()=>{},stageActiveTabCursor=()=>{},noteAcceptedNativeTabRevision=()=>{},noteAcceptedNativeLayoutRevision=()=>{},tabContentRuntimeOwner={};
      ${runtime}
      window.handoff={select:async(id,oldId)=>{
        const result=window.webContents.activateTab(id);if(!result.success)throw Error('activation failed');
        activeTabIdRef.current=result.activeTabId;staleId=oldId;await switchTab(id);return pendingActiveGuestFocusRequestRef.current===null;
      },number:target=>{switchToTabSlot(target);return {activeId:activeTabIdRef.current,pending:!!pendingActiveGuestFocusRequestRef.current}},
      chooseChrome:()=>{requestBrowserFocus(activeTabIdRef.current,'address-bar');return true},
      viewportReady:()=>{const p=pendingActiveGuestFocusRequestRef.current??provisionalActiveGuestFocusRequestRef.current;if(p)resumeActiveContentViewFocusAfterViewportReady(p);return true},
      navigate:()=>{scheduleActiveContentViewFocus({reason:'active-tab-navigation',targetTabId:activeTabIdRef.current,targetUrl:'https://page.test/'});return pendingActiveGuestFocusRequestRef.current===null},
      block:value=>blocked=value,retry:()=>{const p=pendingActiveGuestFocusRequestRef.current;return p?tryFocusActiveContentView(p):true},
      nativeSubmit:async(url,disposition)=>{
        const source=manager.list().find(t=>t.id===activeTabIdRef.current);
        const result=await source.omnibox.suggest({input:url,currentUrl:source.url,maxResults:8});
        const match=result.suggestions.find(s=>s.destinationUrl===url);if(!match)throw Error('No local URL match: '+JSON.stringify(result));
        const intent=requestBrowserFocus(source.id,'address-bar');
        const opened=await source.omnibox.openSelection({requestId:result.requestId,matchId:match.matchId,index:match.nativeLineIndex,disposition});
        if(!opened.handled)throw Error(opened.error);
        // Native selection is accepted before compatibility state/rendering.
        focusAcceptedOmniboxNavigation(intent);
        observationCleanup?.();observationCleanup=(()=>{return ${observe}})();
        return {opened,activeId:activeTabIdRef.current,pending:!!pendingActiveGuestFocusRequestRef.current};
      },
      closed:(id)=>{activeTabIdRef.current=id;scheduleActiveContentViewFocus({reason:'active-tab-close',targetTabId:id,targetUrl:'radius://terminal'})}};
      return true;
    })()`)
    for (let i = 0; i < 8; i++) {
      const target = tabs[i % 2], old = tabs[1 - i % 2]
      w.setBrowserTabViewports(tabs.map(t => ({ webContentsHandleId: t.webContentsHandleId, visible: t.id === target.id,
        bounds: { x: 0, y: 0, width: 800, height: 600 } })))
      w.webContents.focus()
      const blocked = i >= 4
      await w.webContents.executeJavaScript(`handoff.block(${blocked});true`)
      assert.equal(await w.webContents.executeJavaScript(`handoff.select(${target.webContentsHandleId},${old.webContentsHandleId})`), !blocked)
      if (blocked) {
        await target.webContents.loadURL(page(`navigation-${i}`))
        assert.equal(await w.webContents.executeJavaScript('handoff.navigate()'), false)
        await w.webContents.executeJavaScript('handoff.block(false);handoff.retry()')
      }
      assert.equal(await target.webContents.executeJavaScript('document.hasFocus()'), true)
      // Restore the page's keyboard ownership, not a forced DOM input choice.
      // Autofocus timing belongs to the newly loaded document.
      await target.webContents.executeJavaScript('window.keys=[];true')
      const oldKeyCount = await old.webContents.executeJavaScript('keys.length')
      const responder = probe.typeKey(w.getNativeWindowHandle(), false)
      await waitFor(() => target.webContents.executeJavaScript('keys.some(e=>e.key==="k"&&!e.command)'), 'ordinary key through window responder')
      probe.typeKey(w.getNativeWindowHandle(), true)
      await waitFor(() => target.webContents.executeJavaScript('keys.some(e=>e.key==="k"&&e.command)'), 'Cmd+K through window responder')
      assert.equal(await old.webContents.executeJavaScript('keys.length'), oldKeyCount, 'No key may reach the old tab')
      assert.equal(w.isVisible(), false)
      report.stages.push({ kind: blocked ? 'navigation-after-popup' : 'native-projected-switch', target: target.webContentsHandleId,
        focused: true, keyReceived: true, shortcutReceived: true, responder })
    }
    for (const disposition of ['current-tab', 'new-foreground-tab']) {
      for (const delayedViewport of [false, true]) {
        // The native page is already selected, but the editor owns input.
        w.webContents.focus()
        await w.webContents.executeJavaScript('handoff.block(true);true')
        const url = `${origin}/${disposition}/${delayedViewport}`
        const accepted = await w.webContents.executeJavaScript(`handoff.nativeSubmit(${JSON.stringify(url)},${JSON.stringify(disposition)})`)
        assert.equal(accepted.pending, true)
        await waitFor(() => w.getBrowserTabs().some(t => t.webContentsHandleId === accepted.activeId && t.webContents), 'native destination')
        const target = w.getBrowserTabs().find(t => t.webContentsHandleId === accepted.activeId)
        const viewports = w.getBrowserTabs().map(t => ({ webContentsHandleId: t.webContentsHandleId,
          visible: t.id === target.id, bounds: { x: 0, y: 0, width: 800, height: 600 } }))
        if (!delayedViewport) w.setBrowserTabViewports(viewports)
        await w.webContents.executeJavaScript('handoff.block(false);handoff.retry()')
        if (delayedViewport) {
          w.setBrowserTabViewports(viewports)
          await w.webContents.executeJavaScript('handoff.retry()')
        }
        await waitFor(() => target.webContents.executeJavaScript('location.href===' + JSON.stringify(url) + '&&document.readyState==="complete"&&Array.isArray(window.keys)'), 'loaded keyboard page')
        await waitFor(() => w.webContents.executeJavaScript(`focusTrace.some(e=>e.name==='activeWebContents.observeState.received'&&e.data.url===${JSON.stringify(url)}&&e.data.loading===false)`), 'native load completion delivered')
        assert.equal(await target.webContents.executeJavaScript('document.hasFocus()'), true)
        const responder = probe.typeKey(w.getNativeWindowHandle(), false)
        try {
          await waitFor(() => target.webContents.executeJavaScript('keys.some(e=>e.key==="k"&&!e.command)'), 'page key after native selection')
          probe.typeKey(w.getNativeWindowHandle(), true)
          await waitFor(() => target.webContents.executeJavaScript('keys.some(e=>e.key==="k"&&e.command)'), 'page shortcut after native selection')
        } catch (error) {
          report.failedSubmission = { disposition, delayedViewport, responder, accepted,
            page: await target.webContents.executeJavaScript('({keys,focused:document.hasFocus(),href:location.href})'),
            trace: await w.webContents.executeJavaScript('focusTrace.slice(-25)') }
          throw error
        }
        report.nativeSubmissions.push({ disposition, delayedViewport, focused: true, keyReceived: true, shortcutReceived: true })
      }
    }
    // Restore the owned input fixtures for the existing caret tests.
    for (const tab of tabs) await tab.webContents.loadURL(page('restored-input-fixture'))
    async function seedInput(tab, inputId) {
      assert.equal(w.focusBrowserTabViewport(tab.webContentsHandleId), true)
      // Native focus delivery is asynchronous. Do not seed a caret while the
      // prior focus event is still able to restore the document's old input.
      await waitFor(() => tab.webContents.executeJavaScript('document.hasFocus()'), 'seed native page focus')
      await tab.webContents.executeJavaScript(`(() => {
        const input=document.getElementById(${JSON.stringify(inputId)});input.focus();
        if(input.tagName==='TEXTAREA'){input.value='abcdef';input.setSelectionRange(2,2)}
        else{input.textContent='abcdef';const r=document.createRange();r.setStart(input.firstChild,2);r.collapse(true);getSelection().removeAllRanges();getSelection().addRange(r)}
        document.dispatchEvent(new Event('selectionchange'));return true;
      })()`)
      w.webContents.focus()
      // AppKit/omnibox focus can clear the DOM target as well as blur the page.
      await tab.webContents.executeJavaScript('document.activeElement.blur();getSelection().removeAllRanges();true')
    }
    async function verifyInput(tab, inputId, kind) {
      await waitFor(() => tab.webContents.executeJavaScript(`document.hasFocus()&&document.activeElement.id===${JSON.stringify(inputId)}`), 'last input restored')
      probe.typeKey(w.getNativeWindowHandle(), false)
      await waitFor(() => tab.webContents.executeJavaScript(`(() => {const i=document.getElementById(${JSON.stringify(inputId)});return (i.value??i.textContent)==='abkcdef'})()`), 'key inserted at saved caret')
      report.inputRestores.push({ kind, inputId, keyboardInsertedAtSavedCaret: true })
    }
    for (let i = 0; i < 8; i++) {
      const target=tabs[i%2], old=tabs[1-i%2], inputId=i%3===0?'composer':'terminal'
      w.setBrowserTabViewports(tabs.map(t=>({webContentsHandleId:t.webContentsHandleId,visible:true,bounds:{x:0,y:0,width:800,height:600}})))
      await seedInput(target,inputId)
      w.setBrowserTabViewports(tabs.map(t=>({webContentsHandleId:t.webContentsHandleId,visible:t.id===target.id,bounds:{x:0,y:0,width:800,height:600}})))
      await w.webContents.executeJavaScript(`handoff.select(${target.webContentsHandleId},${old.webContentsHandleId})`)
      await verifyInput(target,inputId,'switch')
    }
    const numberedTabs = w.getBrowserTabs()
    w.showInactive()
    report.hiddenWindowsOnly = false
    for (const tab of numberedTabs) await tab.webContents.loadURL(page('numbered-input-fixture'))
    for (const delayedViewport of [false, true]) for (let i = 0; i < 9; i++) {
      const slot = i === 8 ? 'last' : i
      const target = numberedTabs[i === 8 ? numberedTabs.length - 1 : i]
      const old = numberedTabs[(i + 1) % numberedTabs.length], inputId = i % 3 === 0 ? 'composer' : 'terminal'
      const viewport = active => w.setBrowserTabViewports(w.getBrowserTabs().map(t => ({
        webContentsHandleId: t.webContentsHandleId, visible: t.id === active.id,
        bounds: { x: 0, y: 0, width: 800, height: 600 } })))
      viewport(target)
      await seedInput(target, inputId)
      if (delayedViewport) viewport(old)
      const result = await w.webContents.executeJavaScript(`handoff.number(${JSON.stringify(slot)})`)
      assert.equal(result.activeId, target.webContentsHandleId)
      const beforeViewport = await target.webContents.executeJavaScript('({focused:document.hasFocus(),input:document.activeElement?.id,visibility:document.visibilityState})')
      if (delayedViewport) {
        viewport(target)
        // The app resumes focus on AppKit's presentation receipt, i.e. once the
        // page is actually shown again, not on the request to show it.
        try {
          await waitFor(() => target.webContents.executeJavaScript('document.visibilityState==="visible"'), 'delayed viewport shown')
        } catch (error) {
          const { webContents: namespace } = require('electron')
          report.delayedViewport = { slot, target: target.webContentsHandleId, old: old.webContentsHandleId,
            tabs: w.getBrowserTabs().map(t => ({ id: t.webContentsHandleId, active: t.active, visible: t.visible })),
            topology: namespace._getContentViewHandleDevToolsTopologyForTest?.(target.webContentsHandleId) }
          throw error
        }
        await w.webContents.executeJavaScript('handoff.viewportReady()')
      }
      try { await verifyInput(target, inputId, 'numbered-switch') }
      catch (error) {
        report.failedNumberedSwitch = { delayedViewport, i, result, beforeViewport,
          afterViewport: await target.webContents.executeJavaScript('({focused:document.hasFocus(),input:document.activeElement?.id,visibility:document.visibilityState})'),
          trace: await w.webContents.executeJavaScript('focusTrace.slice(-15)') }
        throw error
      }
      report.numberedInputRestores.push({ delayedViewport, target: slot, inputId,
        keyboardInsertedAtSavedCaret: true })
      report.inputRestores.pop()
    }
    await w.webContents.executeJavaScript(`window.webContents.splitTabs(${tabs[0].webContentsHandleId},${tabs[1].webContentsHandleId},{direction:'right'});true`)
    report.numberedSplitRestores = []
    const splitViewports = () => w.setBrowserTabViewports(tabs.map((t, i) => ({
      webContentsHandleId: t.webContentsHandleId, visible: true,
      bounds: { x: i * 400, y: 0, width: 400, height: 600 } })))
    for (const index of [0, 1]) {
      const target = tabs[index], inputId = index === 0 ? 'composer' : 'terminal'
      splitViewports()
      await w.webContents.executeJavaScript(`handoff.select(${target.webContentsHandleId},${tabs[1-index].webContentsHandleId})`)
      await seedInput(target, inputId)
      const other = numberedTabs[2]
      await w.webContents.executeJavaScript('handoff.number(1)')
      w.setBrowserTabViewports([{webContentsHandleId:other.webContentsHandleId,visible:true,bounds:{x:0,y:0,width:800,height:600}}])
      await w.webContents.executeJavaScript('handoff.viewportReady()')
      const selected = await w.webContents.executeJavaScript('handoff.number(0)')
      assert.equal(selected.activeId, target.webContentsHandleId, 'retain the split slot\'s last focused pane')
      splitViewports()
      await w.webContents.executeJavaScript('handoff.viewportReady()')
      await verifyInput(target, inputId, 'numbered-split-switch')
      report.inputRestores.pop()
      report.numberedSplitRestores.push({ inputId, lastFocusedPane: index, keyboardInsertedAtSavedCaret: true })
    }
    // A delayed receipt must not reclaim focus after a newer omnibox choice.
    await w.webContents.executeJavaScript('handoff.number(1)')
    w.setBrowserTabViewports([{webContentsHandleId:numberedTabs[2].webContentsHandleId,visible:true,bounds:{x:0,y:0,width:800,height:600}}])
    await w.webContents.executeJavaScript('handoff.chooseChrome()')
    assert.equal(probe.focusChrome(w.getNativeWindowHandle()), true)
    await w.webContents.executeJavaScript('handoff.viewportReady()')
    assert.match(probe.typeKey(w.getNativeWindowHandle(), false), /TextView/)
    report.newerChromeFocusPreserved = true
    w.setBrowserTabViewports(tabs.map((t,i)=>({webContentsHandleId:t.webContentsHandleId,visible:true,bounds:{x:i*400,y:0,width:400,height:600}})))
    await seedInput(tabs[0],'terminal')
    w.setBrowserTabHighlighted(tabs[1].id,true)
    w.focusBrowserTabViewport(tabs[1].webContentsHandleId)
    const closed=w.closeBrowserTabFastIfNoBeforeUnload(tabs[1].webContentsHandleId,{activateTabId:tabs[0].webContentsHandleId})
    assert.equal(closed.closed,true)
    w.setBrowserTabViewports([{webContentsHandleId:tabs[0].webContentsHandleId,visible:true,bounds:{x:0,y:0,width:800,height:600}}])
    await w.webContents.executeJavaScript(`handoff.closed(${tabs[0].webContentsHandleId});true`)
    await verifyInput(tabs[0],'terminal','split-close')
    report.passed = true
  } finally { w.destroy(); server.close() }
  finish(0)
}).catch(error => { report.error = error.stack; finish(1) })
const timer = setTimeout(() => { report.error='timeout';finish(1) }, 30_000)
function finish(code) { clearTimeout(timer);writeFileSync(join(runDir,'result.json'),JSON.stringify(report,null,2));app.exit(code) }

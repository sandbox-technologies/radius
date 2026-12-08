/* global require, process, setTimeout, clearTimeout, Response */
/* eslint-disable @typescript-eslint/no-require-imports -- Electron fixture. */
const { app, BrowserWindow, protocol } = require('electron')
const assert = require('node:assert/strict')
const { readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { URL } = require('node:url')
const runDir = process.env.RADIUS_CHAT_SPLIT_FOCUS_RUN_DIR
const probe = require(join(runDir, 'window-probe.node'))
const runtime = readFileSync(join(runDir, 'runtime.js'), 'utf8')
const helpers = readFileSync(join(runDir, 'helpers.js'), 'utf8')
const page = readFileSync(join(runDir, 'page.html'))
app.setPath('userData', join(runDir, 'profile'))
app.on('window-all-closed', () => {})
const report = { cases: [], consoleMessages: [], hiddenWindowsOnly: true, globalInput: false, versions: process.versions }
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
async function waitFor(check, label) {
  for (let i = 0; i < 250; i++) { if (await check()) return; await pause(10) }
  throw Error(`Timed out: ${label}`)
}
app.whenReady().then(async () => {
  app.setActivationPolicy('accessory')
  protocol.handle('radius', request => new Response(
    new URL(request.url).hostname === 'split-probe' ? '<input id="host">' : page,
    { headers: { 'Content-Type': 'text/html' } },
  ))
  for (const direction of ['right', 'down']) for (const entry of ['new-tab', 'url', 'blank-picker', 'page-context', 'page-context-group']) for (const lateEditor of [false, true]) {
    const pageContextCase = entry.startsWith('page-context')
    if (pageContextCase && direction !== 'right') continue
    const window = new BrowserWindow({ show: false, width: 900, height: 700,
      webPreferences: { contentviewTag: true, nodeIntegration: true, contextIsolation: false },
      browserTabSessionWindow: { version: 3, groups: [], activeTabId: 'anchor',
        tabs: [{ id: 'anchor', url: 'data:text/html,<input id="anchor">' }] }, browserTabSessionOptions: { maxTabs: 1 } })
    window.webContents.on('console-message', event => report.consoleMessages.push({ level: event.level, message: event.message }))
    try {
      // The production helper graph includes storage-backed stores. Give the
      // isolated host a real origin instead of data:'s storage-disabled origin.
      await window.loadURL('radius://split-probe/')
      await waitFor(() => window.getBrowserTabs().length === 1, 'anchor')
      await window.webContents.executeJavaScript(`(() => {
        ${helpers}
        const {isMainOwnedWindow,focusTerminalContentView,focusNativeContentView,activeGuestFocusCellId,findSlotContainingCell,findLeaf,
          requestBrowserFocus,getBrowserFocusIntent,isCurrentBrowserFocusIntent,resolveActiveGuestFocusMode,
          shouldFocusActiveGuest,splitInputFocusRequest,subscribeBrowserFocusIntent,publishBrowserFocusIntent,
          fanOutInternalPageMessage,RendererTabSplitService,RendererTabMetadataSyncService,TabWorkspaceModel,performOmnibarDefaultAction,
          openPageChatSplit,buildTabGroupsFromNativeSnapshots,nativeMetadataForGroup,browserShellTabExtrasFromMetadata,RendererChatConversationService,createInitialBrowserShellChatHostState,buildNewtabTabSnapshot}=focusHelpers;
        const React={useCallback:fn=>fn},ns=window.webContents;
        const manager={list:()=>ns.getAll({adopt:true})},managerRef={current:manager};
        const initial=ns.getCurrentWindowSnapshot(),workspaceModel=new TabWorkspaceModel();
        workspaceModel.bindNativeCapabilities({readNativeSnapshot:()=>ns.getCurrentWindowSnapshot(),
          applyTransaction:transaction=>ns.applyTabTransaction(transaction),
          splitWithNewTab:(anchor,url,options)=>{const result=ns.applyTabTransaction({expectedRevision:options.expectedRevision,
            operations:[{type:'createTab',ref:'tab',options:{url,active:true,placement:{after:anchor},metadata:options.metadata}},
              {type:'splitTabs',anchorTab:anchor,targetTab:{ref:'tab'},options:{direction:options.direction}}]});
            return {tabId:result.createdTabs.tab.id,snapshot:result.snapshot,acceptedRevision:result.acceptedRevision,acceptedLayoutRevision:result.acceptedLayoutRevision}}});
        workspaceModel.restoreCommittedSnapshot(initial,{groups:[],splits:initial.layout});
        const activeTabIdRef={current:initial.activeTabId},tabSlotsRef={current:initial.layout};
        const activeContentViewRegistry={getCell:()=>null,getActive:()=>null};
        const pendingActiveGuestFocusRequestRef={current:null},provisionalActiveGuestFocusRequestRef={current:null},
          activeGuestFocusRequestIdRef={current:0},activeGuestFocusAttemptRequestIdRef={current:null};
        let blocked=true;
        const rendererOmniboxSessionLifecycleService={isPageFocusBlocked:()=>blocked},rendererOmniboxActivationService={getPendingRequest:()=>null};
        const asTerminalFocusTarget=x=>x,recordBenchmarkEvent=()=>{},recordBenchmarkDuration=()=>{},
          refreshTabPresentation=()=>{},foldWorkspaceSplits=()=>{},syncSplitViewportRectsForLayout=()=>{};
        const presentWorkspaceSplitSnapshot=snapshot=>{activeTabIdRef.current=snapshot.activeTabId;tabSlotsRef.current=snapshot.splits};
        const activeTabId=initial.activeTabId,initialUrl='radius://chat/',browserPresentation={publish:()=>{}},
          currentNewtabPresentationSeedRef={current:null},clearAutoLastTabReplacement=()=>{},
          resolveTargetUrl=x=>x,resolveInternalPageAlias=x=>x,withCurrentNewtabPresentation=x=>x,toUserFacingInternalPageUrl=x=>x,
          getTargetWebContents=options=>manager.list().find(h=>h.id===options.tabId);
        subscribeBrowserFocusIntent((intent,previous)=>{for(const h of manager.list())if(h.id===intent.targetTabId||h.id===previous?.targetTabId)publishBrowserFocusIntent(h,intent)});
        ${runtime}
        const split=new RendererTabSplitService();split.bind({}, {workspaceModel,tabManager:manager,
          resolveBlankTabUrl:()=> 'radius://chat/',onCommitted,readNativeSnapshot:()=>ns.getCurrentWindowSnapshot()});
        let chatState=createInitialBrowserShellChatHostState();const extrasById={},extrasListeners=new Set();
        const extras={getSnapshot:()=>extrasById,getExtras:id=>extrasById[id],
          updateExtras:(id,patch)=>{extrasById[id]={...extrasById[id],...patch};for(const listener of extrasListeners)listener();return extrasById[id]},
          replacePersistedExtras:(id,value)=>{extrasById[id]=value;for(const listener of extrasListeners)listener();return value},
          subscribe:listener=>{extrasListeners.add(listener);return()=>extrasListeners.delete(listener)},
          removeExtras:id=>delete extrasById[id]};
        const metadataSync=new RendererTabMetadataSyncService({extras}),metadataOwner={};
        const conversations=new RendererChatConversationService({getSnapshot:()=>chatState,
          setState:update=>{chatState=typeof update==='function'?update(chatState):update;return true}},extras);
        let pageChatId=null;
        requestBrowserFocus(initial.activeTabId,'address-bar');
        window.chatSplitProbe={async create(entry,direction){
          if(entry!=='page-context')ns.groupTabs([initial.activeTabId],{title:'Context group',color:'blue',
            metadata:nativeMetadataForGroup({id:'worktree',name:'Worktree',kind:'project-chat',
              projectId:'project:%2Frepo%2Fworktree',workspaceKind:'worktree',tabIds:[initial.activeTabId],createdAt:1,collapsed:false})});
          const current=ns.getCurrentWindowSnapshot();
          workspaceModel.restoreCommittedSnapshot(current,{groups:[],splits:current.layout});
          if(entry.startsWith('page-context')){
            pageChatId='page-context-'+crypto.randomUUID();
            return openPageChatSplit({activeTabId:current.activeTabId,
              tabs:manager.list().map(h=>({tabId:h.id,url:h.url,title:'Source page'})),
              tabGroups:buildTabGroupsFromNativeSnapshots(current.states.map(t=>({tabId:t.id,groupId:t.groupId})),current.groups),
              splitTabWithUrl:split.splitTabWithUrl},extras,()=>pageChatId,conversations);
          }
          const id=await(entry==='new-tab'?split.splitTabWithNewTab(direction):split.splitTabWithUrl(entry==='blank-picker'?'about:blank':'radius://chat/',direction));
          // The real chat host bootstraps profile-only extras before the first
          // metadata reconciliation. Exercise that writer, not just creation.
          extras.updateExtras(id,{profileId:'profile'});
          metadataSync.bind(metadataOwner,{
            getSnapshot:()=>({tabs:ns.getCurrentWindowSnapshot().states.map(s=>({tabId:s.id,pinned:false,metadata:s.metadata})),
              tabGroups:[],getWebContentsById:id=>manager.list().find(h=>h.id===id)}),subscribe:()=>()=>{}
          },{updateObservedState:()=>{}});
          if(entry==='blank-picker'){
            requestBrowserFocus(id,'address-bar');
            await performOmnibarDefaultAction('new-chat',{anchorTabId:id,groupId:null,replaceBlankTab:true},false,
              {tabs:manager.list().map(h=>({tabId:h.id,url:h.url,metadata:ns.getCurrentWindowSnapshot().states.find(s=>s.id===h.id)?.metadata})),tabGroups:[]},undefined,(tabId,url)=>loadAddress(url,{tabId}));
          }
          return id;
        },release(){blocked=false;const r=pendingActiveGuestFocusRequestRef.current;if(r)tryFocusActiveContentView(r);return getBrowserFocusIntent()},
        read:()=>({intent:getBrowserFocusIntent(),pending:pendingActiveGuestFocusRequestRef.current!==null}),
        pageSnapshot:tabId=>buildNewtabTabSnapshot(tabId,extrasById[tabId]??null,null,x=>x),
        workspace:tabId=>({native:browserShellTabExtrasFromMetadata(ns.getCurrentWindowSnapshot().states.find(t=>t.id===tabId)?.metadata),
          conversation:Object.values(chatState.conversationsByScopeId).flat().find(c=>c.id===pageChatId)?.workspace,
          extras:extrasById[tabId]}),
        chatIdentity:tabId=>({sourceConversation:chatState.activeConversationIdByBrowserTabId[initial.activeTabId]??null,
          newConversation:chatState.activeConversationIdByBrowserTabId[tabId],expected:pageChatId})};
        return true;
      })()`)
      let tabId
      // Initial page observation can advance the engine revision while the
      // test window is being prepared. Retry only rejected, uncommitted setup.
      await waitFor(async () => {
        try {
          tabId = await window.webContents.executeJavaScript(`chatSplitProbe.create(${JSON.stringify(entry)},${JSON.stringify(direction)})`)
          return typeof tabId === 'number'
        } catch (error) {
          if (!String(error).includes('expected revision is stale')) throw error
          assert.equal(window.getBrowserTabs().length, 1)
          return false
        }
      }, 'revision-fenced split create')
      const tabs = window.getBrowserTabs(), chat = tabs.find(tab => tab.webContentsHandleId === tabId)
      assert.ok(chat)
      chat.webContents.on('console-message', event => report.consoleMessages.push({ level: event.level, message: event.message }))
      await waitFor(() => chat.webContents.executeJavaScript('Boolean(window.chatProbe)'), 'chat document ready')
      if (pageContextCase) {
        const seed = await window.webContents.executeJavaScript(`chatSplitProbe.pageSnapshot(${tabId})`)
        const identity = await window.webContents.executeJavaScript(`chatSplitProbe.chatIdentity(${tabId})`)
        assert.equal(identity.sourceConversation, null)
        assert.equal(identity.newConversation, identity.expected)
        assert.notEqual(seed.chatPageContext.page.tabId, `tab:${tabId}`)
        // Assert the very first page state before delivering any host snapshot.
        // A late card followed by waitFor used to hide the first-paint defect.
        const initialCard = await chat.webContents.executeJavaScript('chatProbe.pageContext()')
        assert.equal(initialCard.cardTitle, 'Source page')
        assert.equal(initialCard.mentions[0].tabId, seed.chatPageContext.page.tabId)
        await chat.webContents.executeJavaScript(`chatProbe.attachPage(${JSON.stringify(seed)});true`)
        try {
          await waitFor(() => chat.webContents.executeJavaScript('chatProbe.pageContext().cardTitle === "Source page"'), 'attached page card')
        } catch (error) {
          report.pageDebug = await chat.webContents.executeJavaScript('({state:chatProbe.pageContext(),html:document.getElementById("page-context-cards").innerHTML,url:location.href})')
          report.seed = seed
          throw error
        }
        const sent = await chat.webContents.executeJavaScript('chatProbe.pageContext()')
        assert.equal(sent.mentions[0].tabId, seed.chatPageContext.page.tabId)
        assert.equal(sent.attachments[0].url, seed.chatPageContext.page.url)
        assert.equal(sent.cardTitle, seed.chatPageContext.page.label)
        const placement = await window.webContents.executeJavaScript('(() => { const s=window.webContents.getCurrentWindowSnapshot(); return { activeTabId:s.activeTabId,layout:s.layout,tabs:s.states.map(t=>({id:t.id,groupId:t.groupId})) }; })()')
        assert.equal(placement.activeTabId, tabId)
        const root = placement.layout.slots.find(slot => slot.id === placement.layout.activeSlotId).root
        assert.equal(root.axis, 'horizontal')
        assert.equal(root.children.at(-1).tabId, tabId)
        if (entry === 'page-context-group') {
          assert.ok(placement.tabs.find(tab => tab.id === tabId).groupId > 0)
          assert.equal(placement.tabs.find(tab => tab.id === tabId).groupId,
            placement.tabs.find(tab => tab.id !== tabId).groupId)
        }
      }
      if (entry !== 'page-context') {
        const presentation = await chat.webContents.executeJavaScript('({attached:new URL(location.href).searchParams.get("projectAttached"),label:new URL(location.href).searchParams.get("projectLabel")})')
        assert.equal(presentation.attached, '1', 'workspace must be seeded before any page snapshot')
        assert.equal(presentation.label, 'Worktree')
        const workspace = await window.webContents.executeJavaScript(`chatSplitProbe.workspace(${tabId})`)
        assert.equal(workspace.native.projectPath, '/repo/worktree')
        assert.equal(workspace.native.workspaceKind, 'worktree')
        assert.equal(workspace.native.persistenceRootPath, '/repo/worktree')
        assert.equal(workspace.extras.projectPath, '/repo/worktree')
        const pageSnapshot = await window.webContents.executeJavaScript(`chatSplitProbe.pageSnapshot(${tabId})`)
        assert.equal(pageSnapshot.projectAttachment.projectPath, '/repo/worktree')
        if (entry === 'page-context-group') {
          assert.equal(workspace.conversation.kind, 'project')
          assert.equal(workspace.conversation.cwdPath, '/repo/worktree')
          assert.equal(workspace.extras.workspaceKind, 'worktree')
        }
      }
      if (!lateEditor) await chat.webContents.executeJavaScript('chatProbe.mount();true')
      window.setBrowserTabViewports(tabs.map((tab, index) => ({ webContentsHandleId: tab.webContentsHandleId, visible: true,
        bounds: { x: direction === 'right' ? index * 450 : 0, y: direction === 'down' ? index * 350 : 0,
          width: direction === 'right' ? 450 : 900, height: direction === 'down' ? 350 : 700 } })))
      const intent = await window.webContents.executeJavaScript('chatSplitProbe.release()')
      assert.equal(intent.targetTabId, tabId)
      assert.equal(intent.target, 'chat-composer')
      if (lateEditor) await chat.webContents.executeJavaScript('chatProbe.mount();true')
      await waitFor(() => chat.webContents.executeJavaScript('chatProbe.read().focused'), 'composer owns keyboard')
      probe.typeKey(window.getNativeWindowHandle(), false)
      await waitFor(() => chat.webContents.executeJavaScript('chatProbe.read().text==="k"'), 'native key into Tiptap')
      assert.equal(window.isVisible(), false)
      if (pageContextCase) {
        await chat.webContents.executeJavaScript('chatProbe.dismissPage();true')
        const removed = await chat.webContents.executeJavaScript('chatProbe.pageContext()')
        assert.deepEqual(removed.mentions, [])
        assert.deepEqual(removed.attachments, [])
      }
      report.cases.push({ direction, entry, lateEditor, text: 'k', focusOwner: intent.target, pageContextVerified: pageContextCase, workspaceVerified: entry !== 'page-context' })
    } finally { window.destroy() }
  }
  report.passed = true
  finish(0)
}).catch(error => { report.error = error.stack; finish(1) })
const timer = setTimeout(() => { report.error = 'timeout'; finish(1) }, 50_000)
function finish(code) { clearTimeout(timer); writeFileSync(join(runDir, 'result.json'), JSON.stringify(report, null, 2)); app.exit(code) }

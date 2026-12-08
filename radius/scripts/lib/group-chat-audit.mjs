// Diagnostic-only mode of radius-multitab-benchmark. Attach exclusively to an
// explicitly identified, disposable app on a leased display. Never use a user's
// manual session: this fixture creates groups/tabs and discards its typed drafts.
import { writeFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const expectedPid = Number(process.env.RADIUS_GROUP_AUDIT_PID)
const port = Number(process.env.RADIUS_GROUP_AUDIT_PORT || 9230)
const sampleCount = Number(process.env.AUDIT_SAMPLES || 10)
const counts = JSON.parse(process.env.AUDIT_COUNTS || '[1,30,40,70]')
const probePath = process.env.RADIUS_GROUP_AUDIT_INPUT_PROBE
if (!process.env.CODEX_VIRTUAL_DISPLAY_ID || !Number.isSafeInteger(expectedPid) || expectedPid <= 0
  || !Number.isSafeInteger(port) || port < 1 || port > 65535 || !probePath
  || !process.env.AUDIT_RESULT || !Number.isSafeInteger(sampleCount) || sampleCount < 1
  || !Array.isArray(counts) || !counts.length || counts.some((n, i) => ![1,30,40,70].includes(n) || (i > 0 && n <= counts[i-1]))) {
  throw Error('Grouped-chat audit requires a leased display, owned PID, native input probe, result path and ascending tab counts')
}
const response = await fetch('http://127.0.0.1:'+port+'/json/list', {signal:globalThis.AbortSignal.timeout(10000)})
if (!response.ok) throw Error('Inspector discovery failed: '+response.status)
const targets = await response.json()
if (!Array.isArray(targets) || targets.length !== 1 || !targets[0]?.webSocketDebuggerUrl) throw Error('Expected one owned main inspector target')
const ws = new WebSocket(targets[0].webSocketDebuggerUrl, {handshakeTimeout:10000})
await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject})
const expression = `(${audit.toString()})(${JSON.stringify({root, expectedPid, probePath, sampleCount, counts, profile:process.env.AUDIT_PROFILE === '1', profileRenderer:process.env.AUDIT_RENDERER_PROFILE === '1'})})`
const timer=setTimeout(()=>{ws.close();process.exitCode=1},180000)
ws.onmessage=({data})=>{const message=JSON.parse(data);if(message.id!==1)return;clearTimeout(timer);
  writeFileSync(process.env.AUDIT_RESULT || 'tmp/group-chat-speed-audit-result.json',JSON.stringify(message.result,null,2));
  if(message.error || message.result?.exceptionDetails || message.result?.result?.value?.passed !== true){
    console.error(message.error || message.result?.exceptionDetails || 'Incomplete grouped-chat audit');process.exitCode=1}
  else console.log(JSON.stringify(message.result?.result?.value,null,2));ws.close()}
ws.send(JSON.stringify({id:1,method:'Runtime.evaluate',params:{expression,awaitPromise:true,returnByValue:true}}))

async function audit({root,expectedPid,probePath,sampleCount,counts,profile,profileRenderer}) {
  // Attribution only. Bounded state/timing observations, never draft text.
  function observeBoot() {
    // Serialized into the page; this file itself executes in Node/main.
    const { document, MutationObserver } = globalThis
    const window = globalThis
    if (window.__groupAuditBootTrace) return
    const entries = window.__groupAuditBootTrace = []
    let last = ''
    const observe = () => {
      const state = {boot:!!document.querySelector('[data-radius-boot-composer-input]'),
        ready:!!document.documentElement?.dataset.radiusChatCreationReady,
        focused:document.hasFocus(),active:document.activeElement?.tagName,
        editor:!!document.querySelector('[contenteditable=true]')}
      const key = JSON.stringify(state)
      if (key !== last && entries.length < 128) { entries.push({at:performance.now(),...state}); last = key }
    }
    const observer = new MutationObserver(observe)
    observer.observe(document,{subtree:true,childList:true,attributes:true,attributeFilter:['data-radius-chat-creation-ready']})
    window.addEventListener('focus',observe,true)
    window.addEventListener('blur',observe,true)
    window.addEventListener('pagehide',()=>observer.disconnect(),{once:true})
    observe()
  }
  if (process.pid !== expectedPid || !process.env.RADIUS_LAB_RUN_DIR || !process.env.CODEX_VIRTUAL_DISPLAY_ID) {
    throw Error('Refusing to mutate an unidentified/non-lab process')
  }
  const e=process.mainModule.require('electron'),assert=process.mainModule.require('node:assert/strict')
  const fs=process.mainModule.require('node:fs')
  const w=e.BrowserWindow.getAllWindows().find(w=>w.getBrowserTabs?.().length)
  const p=e.BrowserWindow.getAllWindows().find(w=>w.isVisible())
  const probe=process.mainModule.require(probePath)
  const trace = process.env.AUDIT_CHROMIUM_TRACE === '1'
  const pause=ms=>new Promise(r=>setTimeout(r,ms))
  const wait=async(fn,label)=>{const end=Date.now()+10000;while(Date.now()<end){const value=await fn();if(value)return value;await pause(5)}throw Error(label)}
  await wait(()=>w.webContents.executeJavaScript('Boolean(window.__browserShellBenchmark?.addTabToGroupRight)'), 'product renderer ready')
  const observer=process.mainModule.require(root+'/radius/scripts/lib/window-session-benchmark-observer.cjs').observeWindowSessionClients(e)
  const command=async value=>{
    const token=await wait(()=>observer.token(w),'existing product subscription')
    return w.webContents.executeJavaScript('window.browserShell.windowSession.command('+JSON.stringify(token)+','+JSON.stringify(value)+')')
  }
  const report=globalThis.groupChatAudit={runtime:'diagnostic TestingSisoLocal',sampleCount,pid:process.pid,profile,profileRenderer,trace,cases:[],warmups:[],
    boundary:'real renderer windowSession IPC using its observed existing token; no benchmark helper sleep or diagnostic snapshots; DOM observations not physical pixels',globalInput:false}
  const nativeRead=w.getBrowserTabModelSnapshot,nativeCreate=w.createPlacedBrowserTab
  let span=null
  w.getBrowserTabModelSnapshot=function(...args){const t=performance.now();const r=nativeRead.apply(this,args);if(span){span.snapshotReads++;span.snapshotMs+=performance.now()-t}return r}
  w.createPlacedBrowserTab=function(...args){const t=performance.now();const r=nativeCreate.apply(this,args);if(span){span.nativeCreateMs+=performance.now()-t;span.nativeCreates++}return r}
  const projectPath=process.env.RADIUS_LAB_RUN_DIR+'/workspace';fs.mkdirSync(projectPath,{recursive:true})
  let profiler
  if(profile){const {Session}=process.mainModule.require('node:inspector');profiler=new Session();profiler.connect();await new Promise((r,j)=>profiler.post('Profiler.enable',e=>e?j(e):r()));await new Promise((r,j)=>profiler.post('Profiler.start',e=>e?j(e):r()))}
  let traceStarted=false
  try {
    if(trace){await e.contentTracing.startRecording({included_categories:['devtools.timeline','loading','blink','v8','disabled-by-default-devtools.timeline']});traceStarted=true}
    const anchor=nativeRead.call(w).activeTabId
    for(const count of counts) {
      while(nativeRead.call(w).ids.length<count)w.createBrowserTab({url:'about:blank',active:false,partition:'persist:profile-default'})
      await pause(300)
      for(const kind of ['ordinary','project']) {
        w.ungroupBrowserTabs([anchor])
        const group=w.groupBrowserTabs([anchor])
        const alias='audit-'+kind
        w.updateBrowserTabGroup(group.id,{title:'Speed audit',metadata:{radius:{group:{id:alias,createdAt:1,
          ...(kind==='project'?{kind:'project-chat',managed:true,pinned:true,workspaceKind:'project',projectId:'project:'+encodeURIComponent(projectPath)}:{kind:'user'})}}}})
        await pause(300)
        const observedGroup=nativeRead.call(w).groups.find(item=>item.id===group.id)
        assert(observedGroup && JSON.parse(observedGroup.metadataJson).radius.group.id===alias,'fixture group annotation retained')
        for(let i=0;i<sampleCount+2;i++) {
          await pause(300)
          const item={count,kind,index:i-2,snapshotReads:0,snapshotMs:0,nativeCreateMs:0,nativeCreates:0}
          const t=performance.now();span=item
          const {tabId:id}=await command({type:'capability',capability:'group-creation',command:'open',argument:{groupId:alias}})
          item.commandMs=performance.now()-t;span=null
          assert(Number.isSafeInteger(id)&&id>0,'accepted grouped tab')
          const state=w.getBrowserTab(id),guest=state.webContents
          if(profileRenderer){
            guest.debugger.attach('1.3')
            await guest.debugger.sendCommand('Page.enable')
            await guest.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', {source:`(${observeBoot.toString()})()`,runImmediately:true})
            await guest.debugger.sendCommand('Profiler.enable');await guest.debugger.sendCommand('Profiler.start')
          }
          assert.equal(nativeRead.call(w).ids.length,count+1)
          assert.equal(state.groupId,group.id)
          assert.equal(nativeRead.call(w).activeTabId,id)
          const inspect=()=>guest.executeJavaScript(`(()=>{const boot=document.querySelector('textarea[data-radius-boot-composer-input]');const editor=document.querySelector('[contenteditable=true]');const active=document.activeElement;return {boot:!!boot,editor:!!editor,focused:document.hasFocus()&&(active===boot||active===editor||!!editor?.contains(active)),text:editor?.textContent||boot?.value||'',ready:document.readyState}})()`)
          let first=await inspect()
          while(!first.focused){await pause(5);first=await inspect();if(performance.now()-t>10000)throw Error('input focus timeout')}
          item.inputFocusedMs=performance.now()-t;item.firstInput=first.boot?'boot-textarea':'hydrated-editor'
          const marker='groupaudit'+i
          probe.run(p.getNativeWindowHandle(),'type',marker)
          await wait(async()=>{first=await inspect();return first.editor&&first.focused&&first.text.includes(marker)},'editor retains native typing')
          item.editorReadyMs=performance.now()-t;item.typingPreserved=true
          if(profileRenderer){
            const cpu=await guest.debugger.sendCommand('Profiler.stop')
            fs.writeFileSync(process.env.RADIUS_LAB_RUN_DIR+`/renderer-${count}-${kind}-${i}.cpuprofile`,JSON.stringify(cpu.profile))
            item.performance=await guest.executeJavaScript(`({origin:performance.timeOrigin,now:performance.now(),entries:performance.getEntries().map(e=>e.toJSON()),boot:window.__groupAuditBootTrace})`)
            guest.debugger.detach()
          }
          if(kind==='project')assert.equal(nativeRead.call(w).states.find(tab=>tab.id===id)?.metadata?.radius?.tabExtras?.projectPath,projectPath)
          ;(i<2?report.warmups:report.cases).push(item)
          await w.requestCloseBrowserTabsSession([id],{captureTabIds:[]},(_id,_reload,reply)=>reply(true),()=>true)
          await wait(()=>!nativeRead.call(w).ids.includes(id),'closed tab')
          assert.equal(nativeRead.call(w).ids.length,count)
        }
      }
    }
    // Outside timing: prove the live public native subscription still delivers
    // changes after removal of the legacy main-process IPC snapshot broadcast.
    await w.webContents.executeJavaScript(`window.__groupAuditEvents=[];
      window.__groupAuditOff=window.browserShell.nativeBrowser.onTabsChanged(s=>window.__groupAuditEvents.push(s.tabs.map(t=>t.id))); true`)
    try {
      const existing=new Set(nativeRead.call(w).ids)
      w.createBrowserTab({url:'about:blank',active:false,partition:'persist:profile-default'})
      const added=nativeRead.call(w).ids.find(id=>!existing.has(id))
      assert(added, 'subscription probe creates exactly one native identity')
      await wait(()=>w.webContents.executeJavaScript(`window.__groupAuditEvents.some(ids=>ids.includes(${added}))`), 'public native tab subscription')
      await w.requestCloseBrowserTabsSession([added],{captureTabIds:[]},(_id,_reload,reply)=>reply(true),()=>true)
      await wait(()=>!nativeRead.call(w).ids.includes(added),'subscription probe cleanup')
      report.publicTabSubscriptionPassed=true
    } finally {
      await w.webContents.executeJavaScript('window.__groupAuditOff(); delete window.__groupAuditOff; delete window.__groupAuditEvents; true')
    }
    report.productCommands=observer.productCommands();report.subscriptions=observer.snapshot();report.passed=true
    return report
  } finally {w.getBrowserTabModelSnapshot=nativeRead;w.createPlacedBrowserTab=nativeCreate;observer.dispose();
    if(traceStarted)report.chromiumTrace=await e.contentTracing.stopRecording(process.env.RADIUS_LAB_RUN_DIR+'/chromium-trace.json')
    if(profiler){const r=await new Promise((r,j)=>profiler.post('Profiler.stop',(e,v)=>e?j(e):r(v)));fs.writeFileSync(process.env.RADIUS_LAB_RUN_DIR+'/main.cpuprofile',JSON.stringify(r.profile));profiler.disconnect()}
    fs.writeFileSync(process.env.RADIUS_LAB_RUN_DIR+'/audit.json',JSON.stringify(report,null,2))}
}

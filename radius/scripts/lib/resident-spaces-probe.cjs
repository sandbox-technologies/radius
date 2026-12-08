// Evaluate through the owned app's main-process inspector after native startup.
// Requires the isolated resident-agent fixture, RADIUS_LAB_* configuration and
// the existing tmp/pane-final-clock.node native input helper. Never run against
// a user's profile. Timings are main command/DOM observations, not input pixels.
(async()=>{
 const e=process.mainModule.require('electron'),assert=process.mainModule.require('node:assert/strict'),fs=process.mainModule.require('node:fs');
 const cp=process.mainModule.require('node:child_process');
 const readCommand=(cmd,args=[])=>new Promise((resolve,reject)=>cp.execFile(cmd,args,{encoding:'utf8'},(error,stdout)=>error?reject(error):resolve(stdout)));
 const count=Number(process.env.RADIUS_LAB_SPACE_COUNT),tabs=Number(process.env.RADIUS_LAB_SPACE_TABS),dir=process.env.RADIUS_LAB_RUN_DIR;
 const switchOnly=process.env.RADIUS_LAB_SWITCH_ONLY==='1';
 const layoutOnly=process.env.RADIUS_LAB_LAYOUT_ONLY==='1';
 const report={harnessVersion:layoutOnly?7:switchOnly?6:5,mode:layoutOnly?'layout-transitions':switchOnly?'switch-only':'mixed',passed:false,count,tabs,resident:process.env.RADIUS_LAB_SPACE_RESIDENT==='1',profiles:process.env.RADIUS_LAB_SPACE_PROFILES,
   firstEntries:[],switches:[],activations:[],opens:[],closes:[],windowResizes:[],dividerDrags:[],errors:[],crashes:[]};
 report.memory=[];report.traceEnabled=process.env.RADIUS_NATIVE_SHELL_TRACE==='1';report.profiled=process.env.RADIUS_LAB_CPU_PROFILE==='1';report.agentMebibytes=Number(process.env.RADIUS_LAB_AGENT_MIB||0);report.agentBusyMs=Number(process.env.RADIUS_LAB_AGENT_BUSY_MS||2);report.agentBefore=[];report.agentAfter=[];
 let profileSession=null,profilePost=null;
 async function memory(label){
   const [sysctl,vm]=await Promise.all([readCommand('/usr/sbin/sysctl',['vm.swapusage','kern.memorystatus_vm_pressure_level']),readCommand('/usr/bin/vm_stat')]);
   const swap=Number(sysctl.match(/used = ([0-9.]+)M/)[1]),pressure=Number(sysctl.match(/pressure_level: (\d+)/)[1]);
   const pages={};for(const line of vm.split('\n')){const match=line.match(/^([^:]+):\s+([0-9]+)\./);if(match)pages[match[1]]=Number(match[2])}
   const point={label,at:performance.now(),swapUsedMiB:swap,pressure,vm:pages,pageBytes:Number(vm.match(/page size of (\d+)/)[1]),processes:e.app.getAppMetrics().map(p=>({pid:p.pid,type:p.type,cpu:p.cpu,memory:p.memory}))};
   report.memory.push(point);
   assert.equal(pressure,1,'Memory pressure left normal range; stop fixture');assert(swap<=128,'Low-swap fixture exceeded 128 MiB');assert((pages.Swapouts||0)===(report.memory[0].vm.Swapouts||0),'Swap-outs increased');
 }
 const pause=ms=>new Promise(r=>setTimeout(r,ms)),wait=async(fn,label)=>{const until=performance.now()+10000;while(performance.now()<until){if(await fn())return;await pause(2)}throw Error('Timeout: '+label)};
 const frames=async(guest,label)=>{
   let timer;try{return await Promise.race([guest.executeJavaScript('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))'),
     new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Frame timeout: '+label)),5000)})])}finally{clearTimeout(timer)}
 };
 const crash=(_event,details)=>report.crashes.push(details);e.app.on('child-process-gone',crash);
 let w=e.BrowserWindow.getAllWindows().find(w=>w.getBrowserTabs().some(t=>t.url.endsWith('/space/0/tab/0'))),p=e.BrowserWindow.getAllWindows().find(w=>w.isVisible());
 assert(w&&p);const origin=new URL(w.getBrowserTabs()[0].url).origin;
 const clock=process.mainModule.require(process.cwd()+'/../tmp/pane-final-clock.node');clock(p.getNativeWindowHandle());
 const flat=n=>n.hidden||n.alpha===0?[]:[n,...(n.children||[]).flatMap(flat)];
 const divider=()=>flat(JSON.parse(clock.tree())).find(n=>{
   if(!n.class.endsWith('RadiusNativeSplitResizeHandleView'))return false;
   const[x,y,width,height]=n.windowFrame;
   return width>0&&height>0&&clock.hitTest(x+width/2,y+height/2).endsWith('RadiusNativeSplitResizeHandleView');
 });
 const event=()=>({sender:w.webContents,senderFrame:w.webContents.mainFrame});
 const observer=process.mainModule.require(process.cwd()+'/scripts/lib/window-session-benchmark-observer.cjs').observeWindowSessionClients(e);
 const command=c=>observer.command(w,c);
 const ids=Array.from({length:count},(_,i)=>i?'bench-space-'+i:'default'),owners=new Map(),baselines=new Map();
 const currentPage=()=>w.getBrowserTab(w.getBrowserTabModelSnapshot().activeTabId).webContents;
 async function select(index,expectedTabs=tabs){
   const from=w.id,at=performance.now();
   const reply=await e.ipcMain._invokeHandlers.get('browser-shell:spaces:switch')(event(),ids[index]);
   assert(Number.isInteger(reply.windowId),JSON.stringify(reply));w=e.BrowserWindow.fromId(reply.windowId);assert(w);
   const commandMs=performance.now()-at;
   await wait(()=>w.getBrowserTabModelSnapshot().ids.length===expectedTabs,'Space cardinality');
   if(owners.has(index))assert.equal(w.id,owners.get(index));else owners.set(index,w.id);
   const guest=currentPage();
   await wait(async()=>await guest.executeJavaScript(`Boolean(document.querySelector('input')) && document.visibilityState==='visible'`).catch(()=>false),'visible Space page');
   await frames(guest,'Space '+index);
   return {index,from,to:w.id,commandMs,readyMs:performance.now()-at};
 }
 async function verify(index){
   const model=w.getBrowserTabModelSnapshot(),base=baselines.get(index);assert.deepEqual(model.ids,base.ids);
   assert.equal(model.layout.slots.length,tabs-1);assert.equal(model.layout.slots.filter(s=>s.root.kind==='split').length,1);
   assert.deepEqual(model.layout.slots.find(s=>s.root.kind==='split').root.sizes,base.sizes,'Space lost its split proportions');
   for(const [id,state]of base.documents){const guest=w.getBrowserTab(id).webContents;
     const now=await guest.executeJavaScript(`({documentId:window.benchmarkDocumentId,draft:document.querySelector('input').value})`);assert.deepEqual(now,state);}
 }
 try{
  await memory('before-residency');
  // Force one setup-only native observation so the already connected product
  // client delivers its next event. Never replace its subscription to get a
  // benchmark token. Later windows are watched at browser-window-created.
  const seed=w.getBrowserTabModelSnapshot();
  const other=seed.ids.find(id=>id!==seed.activeTabId);
  assert(other);w.setBrowserTabHighlighted(other,true);
  await wait(()=>observer.token(w),'initial product subscription');
  await command({type:'activate',tabId:seed.activeTabId});
  report.initialRuntimes=e.BrowserWindow.getAllWindows().filter(v=>v.getBrowserTabs().length).map(v=>({id:v.id,tabs:v.getBrowserTabs().length,materialized:v.getBrowserTabs().filter(t=>t.materialized).length}));
  for(let i=0;i<count;i++){
    report.firstEntries.push(await select(i));
    await wait(()=>observer.token(w),'product subscription for Space '+i);
    const model=w.getBrowserTabModelSnapshot(),documents=[];
    // Restoration disposition is advisory: explicitly activate all resident
    // fixture pages, and validate actual materialization before timing.
    for(const id of report.resident?model.ids:model.ids.slice(0,3)){
      await command({type:'activate',tabId:id});const guest=w.getBrowserTab(id).webContents;guest.setBackgroundThrottling(false);
      await wait(()=>guest.executeJavaScript('Boolean(document.querySelector("input"))').catch(()=>false),'document ready');
      if(report.agentMebibytes){await wait(()=>guest.executeJavaScript('Boolean(window.agentSimulation?.ready)'),'agent memory allocated');assert.equal(await guest.executeJavaScript('window.agentSimulation.bytes'),report.agentMebibytes*1024*1024)}
      documents.push([id,await guest.executeJavaScript(`(()=>{document.querySelector('input').value=${JSON.stringify('draft-'+i+'-')}+${id};return {documentId:window.benchmarkDocumentId,draft:document.querySelector('input').value}})()`)]);
      if(documents.length%10===0)await memory('loading-space-'+i+'-tabs-'+documents.length);
    }
    await command({type:'activate',tabId:model.ids[0]});await wait(()=>divider(),'split divider');
    baselines.set(i,{ids:model.ids,documents,sizes:model.layout.slots.find(s=>s.root.kind==='split').root.sizes});await verify(i);await memory('loaded-space-'+i);
  }
  report.warmRuntimes=e.BrowserWindow.getAllWindows().filter(v=>v.getBrowserTabs().length).map(v=>({id:v.id,tabs:v.getBrowserTabs().length,materialized:v.getBrowserTabs().filter(t=>t.materialized).length}));
  if(report.resident)assert(report.warmRuntimes.every(v=>v.materialized===tabs),'Resident fixture not actually loaded');
  for(const [index,id]of owners){const owner=e.BrowserWindow.fromId(id);for(const tab of owner.getBrowserTabs()){const state=await tab.webContents.executeJavaScript('({...window.agentSimulation,stop:undefined})');assert(state.ready&&!state.error);report.agentBefore.push({index,id:tab.id,documentId:await tab.webContents.executeJavaScript('window.benchmarkDocumentId'),...state})}}
  await memory('resident-before');
  if(process.env.RADIUS_LAB_CPU_PROFILE==='1'){
    profileSession=new (process.mainModule.require('node:inspector').Session)();profileSession.connect();
    profilePost=(method,params={})=>new Promise((resolve,reject)=>profileSession.post(method,params,(error,result)=>error?reject(error):resolve(result)));
    await profilePost('Profiler.enable');await profilePost('Profiler.setSamplingInterval',{interval:1000});await profilePost('Profiler.start');
  }
  report.processesBefore=e.app.getAppMetrics().map(v=>({type:v.type,kb:v.memory.workingSetSize}));
  // Switch-only isolates repeated selection from create/close/resize work. It
  // uses the same native selection command as AppKit, but direct main dispatch
  // and two page rAFs are still diagnostic proxies, not key-to-visible pixels.
  report.boundary='main handler dispatch to native state and two page animation frames; not physical input/pixels';
  if(layoutOnly){
    const {runResidentLayoutScenarios}=process.mainModule.require(process.cwd()+'/scripts/lib/resident-layout-scenarios.cjs');
    const bridge=Object.values(process.mainModule.require('node:module')._cache).find(m=>m.filename?.endsWith('native_browser_shell_bridge.node')).exports;
    await runResidentLayoutScenarios({getWindow:()=>w,command,selectSpace:select,baselines,count,origin,wait,frames,memory,verify,report,
      resize:(splitId,delta)=>bridge.performNativeBrowserShellSplitResizeForTest('browser-window:'+w.id,splitId,0,delta),
      capture:async label=>{
        const path=dir+'/'+label+'.png';await readCommand('/usr/sbin/screencapture',['-x','-l',p.getMediaSourceId().split(':')[1],path]);
        const image=e.nativeImage.createFromPath(path),bitmap=image.toBitmap();let painted=0;
        for(let j=0;j<bitmap.length;j+=4)if([[204,221,255],[187,235,204],[255,204,221]].some(rgb=>Math.abs(bitmap[j]-rgb[2])<8&&Math.abs(bitmap[j+1]-rgb[1])<8&&Math.abs(bitmap[j+2]-rgb[0])<8))painted++;
        const fraction=painted/(bitmap.length/4);assert(fraction>.2,'Layout window capture is blank');return{label,path,fraction,size:image.getSize()};
      }});
  }
  for(let iteration=0;iteration<(layoutOnly||process.env.RADIUS_LAB_WARM_ONLY==='1'?0:switchOnly?53:23);iteration++){
    const index=iteration%count,keep=iteration>=3;
    const switched=await select(index);if(keep)report.switches.push(switched);await verify(index);
    const base=baselines.get(index);
    if(switchOnly){
      // Traverse the whole resident set, including split and single-pane slots.
      // Use two distinct targets so a one-Space run still measures real work.
      const start=(Math.floor(iteration/count)*7)%tabs;
      for(const position of [start,(start+Math.ceil(tabs/2))%tabs]){
        const id=base.ids[position];
        const before=w.getBrowserTabModelSnapshot().activeTabId;
        const at=performance.now();
        const receipt=await command({type:'select',target:{kind:'tab',tabId:id}});
        const commandMs=performance.now()-at;
        assert.equal(receipt.activeTabId,id);assert.equal(w.getBrowserTabModelSnapshot().activeTabId,id);
        const guest=currentPage();
        await wait(()=>guest.executeJavaScript("document.visibilityState==='visible'"),'selected tab visibility');
        await frames(guest,'selected resident tab '+iteration);
        const ms=performance.now()-at;
        if(keep)report.activations.push({index,position,changed:before!==id,commandMs,ms});
      }
      await verify(index);
      if(iteration%10===0)await memory('switch-cycle-'+iteration);
      continue;
    }
    let at=performance.now();await command({type:'activate',tabId:base.ids[2]});
    assert.equal(w.getBrowserTabModelSnapshot().activeTabId,base.ids[2]);
    await frames(currentPage(),'activation '+iteration);
    if(keep)report.activations.push({index,ms:performance.now()-at});
    at=performance.now();await command({type:'capability',capability:'tab-creation',command:'open',argument:{url:origin+'/temporary/'+iteration}});
    const after=w.getBrowserTabModelSnapshot(),id=after.activeTabId;assert.equal(after.ids.length,tabs+1);
    if(keep)report.opens.push({index,ms:performance.now()-at});
    at=performance.now();assert.equal((await command({type:'close',tabId:id})).closed,true);
    assert.deepEqual(w.getBrowserTabModelSnapshot().ids,base.ids);if(keep)report.closes.push({index,ms:performance.now()-at});
    await command({type:'activate',tabId:base.ids[0]});await wait(()=>divider(),'divider after activation');
    const b=p.getBounds(),width=iteration%2?1280:1120,height=iteration%2?840:760;
    const left=w.getBrowserTab(base.ids[0]).webContents,right=w.getBrowserTab(base.ids[1]).webContents;
    const old=await left.executeJavaScript('innerWidth');const startNs=process.hrtime.bigint().toString();at=performance.now();p.setBounds({...b,width,height},false);
    const nativeCallMs=performance.now()-at;
    await wait(async()=>await left.executeJavaScript('innerWidth')!==old,'window resize page width');
    const leftWidthObservedMs=performance.now()-at;
    await frames(right,'window resize '+iteration);
    const readyMs=performance.now()-at;
    if(keep)report.windowResizes.push({index,ms:readyMs,width,height,nativeCallMs,leftWidthObservedMs,rightFrameWaitMs:readyMs-leftWidthObservedMs,startNs,endNs:process.hrtime.bigint().toString()});
    await wait(()=>divider(),'hittable divider after window resize');
    const d=divider(),[x,y,a,h]=d.windowFrame,dx=iteration%2?-20:20;
    clock.splitPointer(0,x+a/2,y+h/2);at=performance.now();clock.splitPointer(1,x+a/2+dx,y+h/2);
    await wait(()=>clock.hitTest(x+a/2+dx,y+h/2).endsWith('RadiusNativeSplitResizeHandleView')
      &&!clock.hitTest(x+a/2,y+h/2).endsWith('RadiusNativeSplitResizeHandleView'),'targeted drag geometry');const geometryMs=performance.now()-at;
    const revision=w.getBrowserTabModelSnapshot().layoutRevision;at=performance.now();clock.splitPointer(2,x+a/2+dx,y+h/2);
    await wait(()=>w.getBrowserTabModelSnapshot().layoutRevision!==revision,'drag commit');
    if(keep)report.dividerDrags.push({index,geometryMs,commitMs:performance.now()-at});
    base.sizes=w.getBrowserTabModelSnapshot().layout.slots.find(s=>s.root.kind==='split').root.sizes;
    await verify(index);
    if(iteration%5===0)await memory('cycle-'+iteration);
  }
  if(profileSession){const result=await profilePost('Profiler.stop');fs.writeFileSync(dir+'/main.cpuprofile',JSON.stringify(result.profile));profileSession.disconnect();profileSession=null}
  for(const before of report.agentBefore){
    const owner=e.BrowserWindow.fromId(owners.get(before.index)),guest=owner.getBrowserTab(before.id).webContents;
    if(process.env.RADIUS_LAB_WARM_ONLY==='1')await wait(async()=>await guest.executeJavaScript('window.agentSimulation.ticks')>before.ticks+5,'warm worker progress');
    const after=await guest.executeJavaScript('({...window.agentSimulation,stop:undefined,documentId:window.benchmarkDocumentId})');
    assert.equal(after.documentId,before.documentId);assert.equal(after.bytes,before.bytes);assert(after.ticks>before.ticks+5,'Background agent stopped progressing');assert(!after.error);
    report.agentAfter.push({index:before.index,id:before.id,...after});
  }
  await memory('resident-after');
  report.paintChecks=[];
  for(let i=0;i<count;i++){
    await select(i);await verify(i);
    if(switchOnly){await command({type:'select',target:{kind:'tab',tabId:baselines.get(i).ids[0]}});await frames(currentPage(),'final split paint')}
    const path=dir+'/space-'+i+'.png';
    await readCommand('/usr/sbin/screencapture',['-x','-l',p.getMediaSourceId().split(':')[1],path]);
    const image=e.nativeImage.createFromPath(path),bitmap=image.toBitmap(),rgb=[[204,221,255],[187,235,204],[255,204,221]][i%3];let painted=0;
    const matches=j=>Math.abs(bitmap[j]-rgb[2])<8&&Math.abs(bitmap[j+1]-rgb[1])<8&&Math.abs(bitmap[j+2]-rgb[0])<8;
    for(let j=0;j<bitmap.length;j+=4)if(matches(j))painted++;
    const size=image.getSize(),panePixels=[.4,.82].map(x=>matches((Math.floor(size.height*.5)*size.width+Math.floor(size.width*x))*4));
    const fraction=painted/(bitmap.length/4);report.paintChecks.push({index:i,path,fraction,size,panePixels});
    // Capture is diagnostic, not a replacement for compositor receipt timing.
    if(!(fraction>.2&&panePixels.every(Boolean)))report.paintWarning=true;
  }
  report.finalRuntimes=e.BrowserWindow.getAllWindows().filter(v=>v.getBrowserTabs().length).map(v=>({id:v.id,tabs:v.getBrowserTabs().length,materialized:v.getBrowserTabs().filter(t=>t.materialized).length}));
  report.processesAfter=e.app.getAppMetrics().map(v=>({type:v.type,kb:v.memory.workingSetSize}));
  const native=Object.values(process.mainModule.require('node:module')._cache).find(m=>m.filename?.endsWith('native_browser_shell_bridge.node')).exports;
  report.nativeTraces=[...owners].map(([index,id])=>({index,id,trace:JSON.parse(native.getNativeBrowserShellPerformanceTraceForTest('browser-window:'+id))}));
  report.productSubscriptions=observer.snapshot();
  report.productCommands=observer.productCommands();
  assert(report.productCommands.some(c=>c.capability==='tab-metadata'&&c.settled&&!c.rejected),'Real renderer metadata commands must keep working');
  assert(!report.productCommands.some(c=>c.rejected),'Product command rejection during benchmark');
  assert([...owners.values()].every(id=>report.productSubscriptions.some(s=>s.windowId===id&&s.events>0)));
  assert.equal(report.crashes.length,0);
  assert(!layoutOnly||report.layoutTransitions.passed,'Layout transitions have recorded correctness failures');
  report.passed=true;
 }catch(error){report.errors.push(String(error.stack));fs.writeFileSync(dir+'/failure-tree.json',clock.tree());throw error}
 finally{report.productSubscriptions=observer.snapshot();report.productCommands=observer.productCommands();observer.dispose();if(profileSession){try{const r=await profilePost('Profiler.stop');fs.writeFileSync(dir+'/main.cpuprofile',JSON.stringify(r.profile))}catch{}profileSession.disconnect()}fs.writeFileSync(dir+'/spaces.json',JSON.stringify(report,null,2));e.app.removeListener('child-process-gone',crash)}
 return {passed:report.passed,count,tabs,samples:report.switches.length};
})()

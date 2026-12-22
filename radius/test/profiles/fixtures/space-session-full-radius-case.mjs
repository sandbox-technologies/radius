import assert from 'node:assert/strict'
import console from 'node:console'
import { readFile, writeFile, mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { setTimeout } from 'node:timers'
import { RadiusProcess, makeFixture, until, json, repoRoot, buildFingerprint } from './space-session-full-radius-harness.mjs'

const lane = process.env.RADIUS_FULL_SESSION_EXPECT
const name = process.env.RADIUS_FULL_SESSION_CASE || 'legacy-six-five'
await mkdir(join(repoRoot,'tmp'), {recursive:true})
const runDir = await mkdtemp(join(repoRoot, 'tmp/space-session-fullapp-'+lane+'-'+name+'-'))
console.log(JSON.stringify({lane,name,runDir}))
const fixture = await makeFixture(runDir)
fixture.allowIncomplete = name.startsWith('fault')
const profiles = ['default','work'].map(id=>({id,name:id,avatar:'',partition:'persist:w08-full-'+id,createdAtMs:1}))
const spaces = profiles.map(profile=>({id:profile.id,profileId:profile.id,name:profile.name,color:'purple',createdAtMs:1}))
const rows = (space,n)=>Array.from({length:n},(_,i)=>({id:space==='default'?'legacy-'+i:'space:work:root-'+i,updatedAt:i+1,groups:[],activeTabId:space+'-'+i+'-0',tabs:Array.from({length:space==='default'?3:1},(_,j)=>({id:space+'-'+i+'-'+j,browserTabId:(space==='default'?1000:2000)+i*10+j,url:'about:blank#w08-'+space+'-'+i+'-'+j,restoreDisposition:j?'on-demand':'immediate'}))}))
const personalCount = name==='legacy-six-five'?6:name.startsWith('fault')?2:3
const workCount = name==='legacy-six-five'?5:name.startsWith('fault')?1:3
const personal=rows('default',personalCount),work=rows('work',workCount)
const reference=(space,row)=>({spaceId:space,profileId:space,sessionId:row.id,durable:true})
let associations=null
if(name!=='legacy-six-five'&&name!=='missing-associations')associations={version:1,surfaces:work.map((row,i)=>[reference('work',row),reference('default',personal[i])])}
if(name.startsWith('fault'))associations.surfaces.push([reference('default',personal[1])])
if(name==='independent-window-intent')associations={version:1,surfaces:[...work.map(row=>[reference('work',row)]),...personal.map(row=>[reference('default',row)])]}
await json(join(fixture.profile,'browser-shell-profiles.json'),{version:1,defaultProfileId:'work',profiles})
await json(join(fixture.profile,'browser-shell-space-catalog.json'),{version:1,spaces})
await json(join(fixture.profile,'browser-shell-spaces.json'),{version:2,activeSpaceId:'work'})
if(associations)await json(join(fixture.profile,'browser-shell-space-sessions.json'),associations)
await writeFile(join(fixture.radiusHome,'config.toml'),'version = 1\n[browser]\ndefault_profile = "work"\n[preferences]\nwarn_before_quitting = false\nupdate_automatically = false\nshare_chat_telemetry = false\n')
const originalBootstrap=await readFile(fixture.bootstrap,'utf8')
const seeder=`import {app,session} from 'electron';
import {writeFileSync,existsSync} from 'node:fs';
Error.stackTraceLimit=60;
app.setPath('userData',${JSON.stringify(fixture.profile)});
app.once('ready',()=>{
  const seed=${JSON.stringify([{profile:profiles[0],rows:personal},{profile:profiles[1],rows:work}])};
  if(!existsSync(${JSON.stringify(join(runDir,'seed-completed'))})){
    for(const {profile,rows} of seed)session.fromPartition(profile.partition).setBrowserTabSession({version:3,windows:rows,lastActiveWindowId:rows.at(-1).id});
    writeFileSync(${JSON.stringify(join(runDir,'seed-completed'))},'seeded');
  }
  globalThis.__w08NativeSeed=seed;
  const fault=${JSON.stringify(name)};
  const native=session.fromPartition(${JSON.stringify(profiles[0].partition)}),original=native.getBrowserTabSession.bind(native);
  globalThis.__w08Fault={enabled:fault.startsWith('fault')&&!existsSync(${JSON.stringify(join(runDir,'fault-recovered'))}),reads:0,throwCount:0};
  native.getBrowserTabSession=function(){
    const state=globalThis.__w08Fault,stack=new Error().stack;
    const target=fault==='fault-collection'?stack.includes('createSpaceRuntime'):stack.includes('SpaceSessionRouter');
    if(state.enabled&&target){state.throwCount++;throw Error('W08 injected native read failure');}
    state.reads++;return original();
  };
});
`
await writeFile(fixture.bootstrap,seeder+originalBootstrap.replace("import {app} from 'electron'; ",''))
let app=new RadiusProcess({electron:process.env.RADIUS_ELECTRON_EXEC_PATH,fixture,runDir,generation:1})
const result={lane,name,runDir,passed:false,scope:'Complete built Radius .63; all windows hidden; production renderer/preload/native assets; synthetic auth/profile/session fixtures'}
try {
  result.fingerprint=await buildFingerprint()
  // Faulted startup may intentionally produce no ready shell. Inspect via the
  // real app's main debugger without inventing a replacement runtime.
  const start=app.start()
  if(name.startsWith('fault')){
    await start
    await until('main router seam',async()=>await app.main('return Boolean(globalThis.__w08FullApp&&globalThis.__w08Fault)'))
    await until('injected router read',async()=>await app.main('return __w08Fault.throwCount>0'))
    await new Promise(resolve=>setTimeout(resolve,1200))
  }else await start
  await app.assertHidden()
  const observe=()=>app.main('return {windows:__w08FullApp.windows(),fault:__w08Fault,saved:{personal:__w08FullApp.read("default"),work:__w08FullApp.read("work")},electron:process.versions.electron}')
  result.beforeRecovery=await observe()
  if(name.startsWith('fault')){
    await app.main('globalThis.__w08Fault.enabled=false;return true')
    if(name==='fault-collection') await app.main('await __w08FullApp.retry();return true')
    const workWindow=(await app.main('return __w08FullApp.windows()')).find(w=>w.reference?.spaceId==='work')
    if(workWindow)await app.switchSpace(workWindow.id,'default')
    if((await app.shells()).length){await until('full renderer after retry',async()=>{const s=await app.shells();return s.length&&s.every(x=>x.ready)});await app.main('await __w08FullApp.flush();return true')}
    result.afterRecovery=await observe()
    const before=result.beforeRecovery,after=result.afterRecovery
    if(lane==='B'){
      assert(before.windows.every(w=>w.published.length===0||w.published.length===spaces.length),'Never publish a partial collection')
      assert(before.windows.filter(w=>w.reference?.sessionId==='legacy-0').length===0,'Unknown session cannot own a replacement runtime')
      const canonical=rows=>rows.map(w=>({id:w.id,urls:w.tabs.map(t=>t.url)})).sort((a,b)=>a.id.localeCompare(b.id))
      assert.deepEqual(canonical(after.saved.personal.windows),canonical(personal))
    }
  }else{
    const windows=result.beforeRecovery.windows.filter(w=>w.reference)
    const roots=[...new Set(windows.map(w=>w.hostId))]
    const expected=name==='legacy-six-five'?6:name==='independent-window-intent'?6:3
    result.rootCount=roots.length;result.expectedRoots=expected
    result.savedNativeRoots=personal.length+work.length
    result.reachable=personal.map(saved=>({id:saved.id,windows:windows.filter(w=>w.reference.sessionId===saved.id).map(w=>w.id)}))
    if(lane==='A')assert.equal(roots.length,expected,'Logical roots follow durable window intent, not Profile count')
    assert.equal(new Set(windows.map(w=>w.reference.profileId+':'+w.reference.sessionId)).size,windows.length,'No duplicate associated session owners')
    if(lane==='A')assert(result.reachable.every(row=>row.windows.length===1),'Every saved inactive session is reachable once')
    assert(windows.every(w=>w.published.length===spaces.length),'Every ready surface publishes the entire Space collection')
    const projections=[]
    for(const w of windows){const native=await app.nativeSnapshot(w.id);projections.push({window:w.id,session:w.reference.sessionId,native:native.ids.length,projected:native.projectedCount,valid:native.validation?.valid,urls:native.states.map(t=>t.url)})}
    result.projections=projections
    assert(projections.every(p=>p.native===p.projected&&p.valid),'Full renderer agrees with native membership')
  }
  if(lane!=='baseline'){
    await writeFile(join(runDir,'fault-recovered'),'recovered')
    await app.main('setTimeout(()=>e.app.quit(),100);return true')
    await app.waitForCleanExit()
    result.firstExit=app.exit
    fixture.allowIncomplete=false
    app=new RadiusProcess({electron:process.env.RADIUS_ELECTRON_EXEC_PATH,fixture,runDir,generation:2})
    await app.start()
    result.restart=await app.main('return {windows:__w08FullApp.windows(),personal:__w08FullApp.read("default"),work:__w08FullApp.read("work")}')
    const owned=result.restart.windows.filter(w=>w.reference)
    if(lane==='A')assert.equal(new Set(owned.map(w=>w.hostId)).size,result.expectedRoots,'Restart cannot multiply or collapse independent roots')
    assert(owned.every(w=>w.published.length===spaces.length),'Restart publishes only complete collections')
    assert.equal(new Set(owned.map(w=>w.reference.profileId+':'+w.reference.sessionId)).size,owned.length,'Restart preserves unique associations')
    for(const saved of personal){
      const live=owned.find(w=>w.reference.sessionId===saved.id)
      assert(live,'Restart retains every saved inactive session')
      const native=await app.nativeSnapshot(live.id)
      assert.deepEqual(native.states.map(t=>t.url),saved.tabs.map(t=>t.url),'Restart retains original URL content')
      assert.equal(native.projectedCount,saved.tabs.length)
    }
    assert.deepEqual(await buildFingerprint(),result.fingerprint,'Shared runtime assets cannot change during validation')
  }
  await app.main('setTimeout(()=>e.app.quit(),100);return true')
  await app.waitForCleanExit()
  result.passed=true
}catch(error){result.error=String(error.stack||error)}
finally{
  await json(join(runDir,'result.json'),result)
  if(!result.passed)await app.cleanupFailure()
  result.exit=app.exit;result.forcedCleanup=app.forcedCleanup
  await json(join(runDir,'result.json'),result)
  console.log(JSON.stringify({lane,name,runDir,passed:result.passed,error:result.error,rootCount:result.rootCount,expectedRoots:result.expectedRoots,reachable:result.reachable,exit:result.exit,forcedCleanup:result.forcedCleanup,counts:result.afterRecovery?.saved.personal.windows.map(w=>({id:w.id,tabs:w.tabs.length}))}))
  if(!result.passed)process.exitCode=1
}

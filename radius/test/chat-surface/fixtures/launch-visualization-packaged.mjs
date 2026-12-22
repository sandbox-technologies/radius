/* global Buffer, WebSocket, clearTimeout, console, fetch, process, setTimeout */
import assert from 'node:assert/strict'
import { createVisualizationChildLifecycle } from './visualization-child-lifecycle.mjs'
import { createServer } from 'node:net'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
const [app, output, mode] = process.argv.slice(2)
assert(app && output && ['before', 'after'].includes(mode), 'Usage: launch-visualization-packaged.mjs <Radius.app> <new-output-directory> <before|after>')
assert(process.env.CODEX_VIRTUAL_DISPLAY_ID)
await mkdir(output, { recursive: false, mode: 0o700 })
const home=join(output,'home'), profile=join(output,'profile'), radiusHome=join(output,'radius-home')
for(const directory of [home,profile,radiusHome,join(profile,'agent-runtimes')])await mkdir(directory,{recursive:true,mode:0o700})
const now=Date.now(), encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url')
await writeFile(join(profile,'workos-auth-session.json'),JSON.stringify({session:{accessToken:[encode({alg:'none',typ:'JWT'}),encode({exp:Math.floor(now/1000)+86400,sid:'local-visualization-fixture'}),'fixture-signature'].join('.'),refreshToken:'local-fixture-only',sessionId:'local-visualization-fixture',expiresAt:now+86400000,user:{id:'local-visualization-fixture',email:'visualization@example.test',firstName:'Synthetic',lastName:'Visualization'}},pkce:null}),{mode:0o600})
await writeFile(join(profile,'native-nux-startup-state.json'),JSON.stringify({version:1,startedAtMs:now-10000,completedAtMs:now-9000}))
await writeFile(join(profile,'agent-runtimes','.radius-provisioning.json'),JSON.stringify({schemaVersion:1,agents:{codex:{retention:'evicted'},'claude-code':{retention:'evicted'}}}))
await writeFile(join(radiusHome,'config.toml'),'version = 1\n[preferences]\nwarn_before_quitting = false\nupdate_automatically = false\nshare_chat_telemetry = false\n')
const server=createServer();await new Promise(done=>server.listen(0,'127.0.0.1',done));const port=server.address().port;await new Promise(done=>server.close(done))
const env=Object.fromEntries(['PATH','TMPDIR','LANG','LC_ALL','TZ'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]))
Object.assign(env,{HOME:home,CFFIXED_USER_HOME:home,CODEX_HOME:join(home,'codex'),RADIUS_HOME:radiusHome,BROWSER_SHELL_USER_DATA_DIR:profile,RADIUS_AGENT_RUNTIME_ROOT:join(profile,'agent-runtimes'),RADIUS_SECURE_JSON_STORE_ALLOW_PACKAGED_PLAINTEXT_READ:'1',BSHELL_TEST_BRIDGE:'1',BROWSER_SHELL_SKIP_STARTUP_NUX:'1',BROWSER_SHELL_SUPPRESS_WINDOW_ACTIVATION:'1',BROWSER_SHELL_KEEP_WINDOWS_HIDDEN:'1',RELEASE_KIT_UPDATE_CHECKS_ENABLED:'0',INSPECTOR_API_BASE_URL:'http://127.0.0.1:1',MAIN_VITE_INSPECTOR_API_BASE_URL:'http://127.0.0.1:1'})
let log='',url
const lifecycle=createVisualizationChildLifecycle({onSignal:()=>writeFile(join(output,'app.log'),log)})
const child=lifecycle.spawn(join(app,'Contents/MacOS/Radius'),[`--inspect=127.0.0.1:${port}`,'--use-mock-keychain','--disable-background-networking'],{env,stdio:['ignore','pipe','pipe']})
child.stdout.on('data',v=>log+=v);child.stderr.on('data',v=>log+=v)
async function until(read,label){const end=Date.now()+60000;let error;while(Date.now()<end){assert.equal(child.exitCode,null,log.slice(-1000));try{const v=await read();if(v)return v}catch(e){error=e}await delay(150)}throw Error(`${label}: ${error?.message}`)}
async function main(body){return new Promise((done,reject)=>{const ws=new WebSocket(url),timer=setTimeout(()=>{ws.close();reject(Error('Timeout'))},20000);ws.addEventListener('open',()=>ws.send(JSON.stringify({id:1,method:'Runtime.evaluate',params:{expression:`(async()=>{const M=process.getBuiltinModule('module');if(!M._cache.electron?.loaded)throw Error('Bootstrap pending');const require=M.createRequire(process.cwd()+'/package.json'),e=require('electron');if(!e.app.isReady())throw Error('Not ready');${body}})()`,returnByValue:true,awaitPromise:true}})));ws.addEventListener('message',ev=>{const r=JSON.parse(ev.data);if(r.id!==1)return;clearTimeout(timer);ws.close();if(r.error||r.result?.exceptionDetails)reject(Error(JSON.stringify(r.error||r.result.exceptionDetails)));else done(r.result.result.value)});ws.addEventListener('error',reject)})}
try{
  url=(await until(async()=>{const targets=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();return targets[0]},'inspector')).webSocketDebuggerUrl
  const display=await until(()=>main(`return e.screen.getAllDisplays().find(d=>d.id===${Number(process.env.CODEX_VIRTUAL_DISPLAY_ID)})`),'display')
  const point=Object.fromEntries(['X','Y','WIDTH','HEIGHT'].map(k=>[k.toLowerCase(),Number(process.env[`CODEX_VIRTUAL_DISPLAY_POINT_BOUNDS_${k}`])]))
  const primary=await main('return e.screen.getPrimaryDisplay().bounds')
  assert.deepEqual(display.bounds,{x:point.x,y:primary.height-point.y-point.height,width:point.width,height:point.height})
  const bounds={x:display.bounds.x+40,y:display.bounds.y+40,width:1280,height:820}
  assert(bounds.width+80<=display.bounds.width&&bounds.height+80<=display.bounds.height)
  await until(()=>main(`return e.BrowserWindow.getAllWindows().some(w=>w.webContents.getURL().includes('/out/renderer/'))`),'host')
  const windows=await main(`const windows=e.BrowserWindow.getAllWindows();if(windows.some(w=>w.isVisible()))throw Error('Unexpected early visible window');for(const w of windows){w.setBounds(${JSON.stringify(bounds)});if(w.webContents.getURL().includes('/out/renderer/'))w.showInactive()}return windows.map(w=>({id:w.id,bounds:w.getBounds(),visible:w.isVisible(),url:w.webContents.getURL()}))`)
  await writeFile(join(output,'isolation.json'),JSON.stringify({display,point,windows,pid:child.pid,profile,radiusHome,home},null,2))
  let recordingDone
  if(process.env.RADIUS_VISUALIZATION_RECORDER){
    const capture=join(output,'capture');await mkdir(capture,{mode:0o700})
    const recorder=lifecycle.spawn(process.env.RADIUS_VISUALIZATION_RECORDER,[String(child.pid),capture,process.env.RADIUS_VISUALIZATION_BUTTON_REVIEW ? '55' : '40'],{stdio:'inherit'})
    recordingDone=new Promise((done,reject)=>{recorder.once('error',reject);recorder.once('exit',code=>code===0?done():reject(Error(`Recorder exited ${code}`)))})
    // Attach the rejection immediately; the original promise is awaited below.
    recordingDone.catch(()=>{})
    await until(async()=>{assert.equal(recorder.exitCode,null,'Recorder stopped before readiness');return await readFile(join(capture,'recording-ready'),'utf8')},'recorder ready')
  }
  const fixture=join(import.meta.dirname,'verify-visualization-packaged.mjs')
  const probe=lifecycle.spawn(process.execPath,[fixture,url,join(output,'evidence'),mode],{env:{...process.env,RADIUS_VISUALIZATION_ISOLATED_HOST:'1'},stdio:'inherit'})
  const code=await new Promise(done=>probe.once('exit',done));assert.equal(code,0,'Visualization probe failed')
  console.log(await readFile(join(output,'evidence/result.json'),'utf8'))
  if(recordingDone)await recordingDone
}finally{
  if(url&&!lifecycle.cancelled)await main('setTimeout(()=>e.app.quit(),100);return true').catch(()=>{})
  await lifecycle.stop()
  await writeFile(join(output,'app.log'),log)
  if(!lifecycle.cancelled)lifecycle.dispose()
}

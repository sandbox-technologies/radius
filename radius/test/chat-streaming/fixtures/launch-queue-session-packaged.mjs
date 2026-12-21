/* global WebSocket, fetch */
// Dedicated local synthetic-account fixture; no production credentials/profile.
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Buffer } from 'node:buffer'
import process from 'node:process'
import { setTimeout, clearTimeout } from 'node:timers'
import { setTimeout as delay } from 'node:timers/promises'
const [app, output, mode = 'before'] = process.argv.slice(2)
const repo = resolve(import.meta.dirname, '../../../..')
assert(process.env.CODEX_VIRTUAL_DISPLAY_ID)
await mkdir(output, { recursive: false, mode: 0o700 })
const home=join(output,'home'), profile=join(output,'profile'), radiusHome=join(output,'radius-home')
for(const directory of [home,profile,radiusHome,join(profile,'agent-runtimes')])await mkdir(directory,{recursive:true,mode:0o700})
const now=Date.now(), encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url')
await writeFile(join(profile,'workos-auth-session.json'),JSON.stringify({session:{accessToken:[encode({alg:'none',typ:'JWT'}),encode({exp:Math.floor(now/1000)+86400,sid:'local-queue-fixture'}),'fixture-signature'].join('.'),refreshToken:'local-fixture-only',sessionId:'local-queue-fixture',expiresAt:now+86400000,user:{id:'local-queue-fixture',email:'queue@example.test',firstName:'Synthetic',lastName:'Queue'}},pkce:null}),{mode:0o600})
await writeFile(join(profile,'native-nux-startup-state.json'),JSON.stringify({version:1,startedAtMs:now-10000,completedAtMs:now-9000}))
await writeFile(join(profile,'agent-runtimes','.radius-provisioning.json'),JSON.stringify({schemaVersion:1,agents:{codex:{retention:'evicted'},'claude-code':{retention:'evicted'}}}))
await writeFile(join(radiusHome,'config.toml'),'version = 1\n[preferences]\nwarn_before_quitting = false\nupdate_automatically = false\nshare_chat_telemetry = false\n')
const server=createServer();await new Promise(done=>server.listen(0,'127.0.0.1',done));const port=server.address().port;await new Promise(done=>server.close(done))
const env=Object.fromEntries(['PATH','TMPDIR','LANG','LC_ALL','TZ'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]))
Object.assign(env,{HOME:home,CFFIXED_USER_HOME:home,CODEX_HOME:join(home,'codex'),RADIUS_HOME:radiusHome,BROWSER_SHELL_USER_DATA_DIR:profile,RADIUS_AGENT_RUNTIME_ROOT:join(profile,'agent-runtimes'),RADIUS_SECURE_JSON_STORE_ALLOW_PACKAGED_PLAINTEXT_READ:'1',BSHELL_TEST_BRIDGE:'1',BROWSER_SHELL_SKIP_STARTUP_NUX:'1',BROWSER_SHELL_SUPPRESS_WINDOW_ACTIVATION:'1',BROWSER_SHELL_KEEP_WINDOWS_HIDDEN:'1',RELEASE_KIT_UPDATE_CHECKS_ENABLED:'0',RADIUS_TELEMETRY_DISABLED:'1',INSPECTOR_API_BASE_URL:'http://127.0.0.1:1',MAIN_VITE_INSPECTOR_API_BASE_URL:'http://127.0.0.1:1'})
const child=spawn(join(app,'Contents/MacOS/Radius'),[`--inspect=127.0.0.1:${port}`,'--use-mock-keychain','--disable-background-networking'],{env,stdio:['ignore','pipe','pipe']})
let log='',url
child.stdout.on('data',v=>log+=v);child.stderr.on('data',v=>log+=v)
async function until(read,label){const end=Date.now()+60000;let error;while(Date.now()<end){assert.equal(child.exitCode,null,log.slice(-1000));try{const v=await read();if(v)return v}catch(e){error=e}await delay(150)}throw Error(`${label}: ${error?.message}`)}
async function main(body){return new Promise((done,reject)=>{const ws=new WebSocket(url),timer=setTimeout(()=>{ws.close();reject(Error('Timeout'))},20000);ws.addEventListener('open',()=>ws.send(JSON.stringify({id:1,method:'Runtime.evaluate',params:{expression:`(async()=>{const M=process.getBuiltinModule('module');if(!M._cache.electron?.loaded)throw Error('Bootstrap pending');const require=M.createRequire(process.cwd()+'/package.json'),e=require('electron');if(!e.app.isReady())throw Error('Not ready');${body}})()`,returnByValue:true,awaitPromise:true}})));ws.addEventListener('message',ev=>{const r=JSON.parse(ev.data);if(r.id!==1)return;clearTimeout(timer);ws.close();if(r.error||r.result?.exceptionDetails)reject(Error(JSON.stringify(r.error||r.result.exceptionDetails)));else done(r.result.result.value)});ws.addEventListener('error',reject)})}
try{
  url=(await until(async()=>{const targets=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();return targets[0]},'inspector')).webSocketDebuggerUrl
  const display=await until(()=>main(`return e.screen.getAllDisplays().find(d=>d.id===${Number(process.env.CODEX_VIRTUAL_DISPLAY_ID)})`),'display')
  const inspect=join(repo, '.agents/skills/macos-virtual-display-lab/scripts/virtual-display-run')
  const fresh=JSON.parse(execFileSync(inspect,['--inspect-display',process.env.CODEX_VIRTUAL_DISPLAY_ID],{encoding:'utf8'}))
  const point=fresh
  assert.deepEqual(display.bounds,fresh.bounds)
  const bounds={x:display.bounds.x+40,y:display.bounds.y+40,width:1280,height:820}
  assert(bounds.width+80<=display.bounds.width&&bounds.height+80<=display.bounds.height)
  await until(()=>main(`return e.BrowserWindow.getAllWindows().some(w=>w.webContents.getURL().includes('/out/renderer/'))`),'host')
  const windows=await main(`const windows=e.BrowserWindow.getAllWindows();if(windows.some(w=>w.isVisible()))throw Error('Unexpected early visible window');for(const w of windows){w.setBounds(${JSON.stringify(bounds)});if(w.webContents.getURL().includes('/out/renderer/'))w.showInactive()}return windows.map(w=>({id:w.id,bounds:w.getBounds(),visible:w.isVisible(),url:w.webContents.getURL()}))`)
  await writeFile(join(output,'isolation.json'),JSON.stringify({display,point,windows,pid:child.pid,profile,radiusHome,home},null,2))
  const fixture=join(import.meta.dirname, 'queue-session-packaged.mjs')
  const probe=spawn(process.execPath,[fixture,url,join(output,'evidence'),mode],{env:{...process.env,RADIUS_QUEUE_ISOLATED_HOST:'1'},stdio:'inherit'})
  const code=await new Promise(done=>probe.once('exit',done));assert.equal(code,0,'Queue probe failed')
}finally{
  if(url)await main('setTimeout(()=>e.app.exit(0),100);return true').catch(()=>{})
  await Promise.race([new Promise(done=>child.exitCode!==null?done():child.once('exit',done)),delay(8000)])
  if(child.exitCode===null)child.kill('SIGTERM')
  await writeFile(join(output,'app.log'),log)
}

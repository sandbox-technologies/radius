import { performance } from 'node:perf_hooks'
import { Buffer } from 'node:buffer'
import { clearTimeout, setTimeout } from 'node:timers'
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'

// For the two-vCPU disposable macOS VM only. Launch before the packaged app.
// Use the packaged helper and asar, not a second build or a Node stand-in.
export async function launch(root, env) {
  const home = env.RADIUS_HOME, state = join(home, 'state')
  assert.equal(home, join(root, 'radius-replay-guest'))
  const socket = join(state, 'radiusd-v2.sock')
  mkdirSync(state, { recursive:true })
  assert.ok(Buffer.byteLength(socket) < 103)
  const resources = join(root, 'Radius.app/Contents/Resources')
  const app = join(resources, 'app.asar')
  const helper = join(root, 'Radius.app/Contents/Frameworks/Radius Helper.app/Contents/MacOS/Radius Helper')
  const child = fork(join(import.meta.dirname, 'radiusd-replay-child.mjs'), [socket, join(state, 'agent-chat.sqlite'), join(app, 'out/main')], {
    execPath: helper, execArgv: [], env: { ...env, ELECTRON_RUN_AS_NODE:'1',
      RADIUSD_APP_PATH:app, RADIUSD_PACKAGED:'1', RADIUS_USER_DATA_PATH:env.BROWSER_SHELL_USER_DATA_DIR, RADIUSD_RESOURCES:resources },
    stdio:['ignore','inherit','inherit','ipc'],
  })
  const requests = new Map()
  let id = 0, last
  const ready = Promise.withResolvers()
  const readyTimer = setTimeout(()=>ready.reject(Error('Daemon startup timeout')), 30000)
  child.on('message', msg => {
    if (msg.ready) { clearTimeout(readyTimer);ready.resolve(msg.hello);return }
    const pending = requests.get(msg.id)
    if (!pending) return
    requests.delete(msg.id)
    clearTimeout(pending.timer)
    if (msg.error) pending.reject(Error(msg.error))
    else pending.resolve(msg.value)
  })
  function fail(error) {
    clearTimeout(readyTimer)
    ready.reject(error)
    for (const entry of requests.values()) { clearTimeout(entry.timer);entry.reject(error) }
    requests.clear()
  }
  child.once('error',fail)
  child.once('exit',(code,signal)=>fail(Error('radiusd exited '+code+' '+signal)))
  function call(action,arg) {
    if (!child.connected) throw Error('radiusd disconnected')
    const next = ++id
    return new Promise((resolve,reject)=>{
      const journalCheck = action === 'verify' || action === 'verifyClosedCycles'
      const timer=setTimeout(()=>{requests.delete(next);reject(Error('radiusd fixture deadline '+action))},journalCheck?120000:30000)
      requests.set(next,{resolve,reject,timer})
      child.send({id:next,action,arg})
    })
  }
  async function initialize(config) {
    const hello = await ready.promise
    assert.equal(hello.op, 'hello')
    const result=await call('init',{ ...config, hello })
    assert.equal(result.pid,child.pid)
    return result
  }
  async function sample(point) {
    const m=await call('metrics')
    const at=performance.now()
    const cpu=m.cpuMicros.user+m.cpuMicros.system
    const pct=last ? (cpu-last.cpu)/((at-last.at)*1000)*100 : null
    last={cpu,at}
    assert.equal(m.pid, child.pid)
    point.radiusd={...m,intervalCpuPercent:pct,at}
    const matches=point.processes.filter(p=>p.pid===m.pid)
    assert.ok(matches.length<=1)
    if(!matches.length)point.processes.push({pid:m.pid,type:'radiusd',
      memory:{workingSetSize:m.rssBytes/1024,peakWorkingSetSize:m.peakRssKiB},
      cpu:{percentCPUUsage:pct===null?null:pct/2,cumulativeCPUUsage:cpu/1e6}})
    point.radiusd.accounting=matches.length?'already included in app metrics':'added daemon RSS and cumulative CPU once'
    point.radiusd.totalWorkingSetKiB=point.processes.reduce((sum,p)=>sum+p.memory.workingSetSize,0)
    assert.ok(Number.isFinite(point.radiusd.totalWorkingSetKiB))
  }
  try { await ready.promise } catch(e){child.kill();throw e}
  return {initialize,call,sample,stop(){if(child.connected)child.disconnect()}}
}

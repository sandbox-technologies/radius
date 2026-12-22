#!/usr/bin/env node
/* global Buffer, WebSocket, clearTimeout, console, fetch, process, setTimeout */
// Genuine packaged Radius, synthetic local account + permission events.
// No UI replacement, IPC handler replacement, model request, or command execution.
// Run only after the coordinator grants the approval-cards GUI slot.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'

const isolatedHost = Boolean(process.env.CODEX_VIRTUAL_DISPLAY_ID)
assert(isolatedHost || process.env.RADIUS_TART_GUEST === '1', 'Disposable Tart guest or leased virtual display only')
assert.equal(process.env.RADIUS_QA_SLOT, 'approval-cards', 'Coordinator must grant the QA slot')
if (!isolatedHost) assert(existsSync('/Volumes/My Shared Files/inputs'), 'Expected coordinator-owned guest input share')
const [appArg, outputArg, expectation = 'before'] = process.argv.slice(2)
assert(appArg && outputArg, 'Usage: approval-shortcuts-packaged-guest.mjs <Radius.app> <new-output-directory> [before|after]')
assert(['before', 'after'].includes(expectation))
const app = resolve(appArg), output = resolve(outputArg)
await mkdir(output, { recursive: false, mode: 0o700 })
// SQLite WAL state belongs on the guest's local disk, not its VirtioFS share.
// Only evidence is written to the shared output directory.
const fixtureRoot = await mkdtemp(join(tmpdir(), 'radius-approval-fixture-'))
const home = join(fixtureRoot, 'home'), profile = join(fixtureRoot, 'profile'), radiusHome = join(fixtureRoot, 'radius-home')
for (const directory of [home, profile, radiusHome]) await mkdir(directory, { mode: 0o700 })
const now = Date.now(), conversationId = `approval-fixture-${now}`
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
const sessionId = 'local-approval-fixture'
await writeFile(join(profile, 'workos-auth-session.json'), JSON.stringify({ session: {
  accessToken: [encode({ alg: 'none', typ: 'JWT' }), encode({ exp: Math.floor(now / 1000) + 86400, sid: sessionId }), 'fixture-signature'].join('.'),
  refreshToken: 'local-fixture-only', sessionId, expiresAt: now + 86400000,
  user: { id: sessionId, email: 'approval@example.test', firstName: 'Synthetic', lastName: 'Approval' },
}, pkce: null }), { mode: 0o600 })
await writeFile(join(profile, 'native-nux-startup-state.json'), JSON.stringify({ version: 1, startedAtMs: now - 10000, completedAtMs: now - 9000 }))
await writeFile(join(radiusHome, 'config.toml'), 'version = 1\n[preferences]\nwarn_before_quitting = false\nupdate_automatically = false\nshare_chat_telemetry = false\n')
await mkdir(join(profile, 'agent-runtimes'))
await writeFile(join(profile, 'agent-runtimes', '.radius-provisioning.json'), JSON.stringify({ schemaVersion: 1,
  agents: { codex: { retention: 'evicted' }, 'claude-code': { retention: 'evicted' } } }))
const server = createServer()
await new Promise(done => server.listen(0, '127.0.0.1', done))
const inspector = server.address().port
await new Promise(done => server.close(done))
const env = Object.fromEntries(['PATH', 'TMPDIR', 'LANG', 'LC_ALL', 'TZ'].filter(key => process.env[key]).map(key => [key, process.env[key]]))
Object.assign(env, {
  HOME: home, CFFIXED_USER_HOME: home, CODEX_HOME: join(home, 'codex'), RADIUS_HOME: radiusHome,
  BROWSER_SHELL_USER_DATA_DIR: profile, RADIUS_AGENT_RUNTIME_ROOT: join(profile, 'agent-runtimes'),
  RADIUS_SECURE_JSON_STORE_ALLOW_PACKAGED_PLAINTEXT_READ: '1',
  BSHELL_TEST_BRIDGE: '1', RADIUS_TELEMETRY_DISABLED: '1', BROWSER_SHELL_SKIP_STARTUP_NUX: '1',
  BROWSER_SHELL_INITIAL_WINDOW_BOUNDS: '40,40,1280,820', RELEASE_KIT_UPDATE_CHECKS_ENABLED: '0',
  INSPECTOR_API_BASE_URL: 'http://127.0.0.1:1', MAIN_VITE_INSPECTOR_API_BASE_URL: 'http://127.0.0.1:1',
  ...(isolatedHost ? {
    BROWSER_SHELL_SUPPRESS_WINDOW_ACTIVATION: '1',
    BROWSER_SHELL_KEEP_WINDOWS_HIDDEN: '1',
    BROWSER_SHELL_INITIAL_WINDOW_BOUNDS: `${process.env.CODEX_VIRTUAL_DISPLAY_BOUNDS_X},${process.env.CODEX_VIRTUAL_DISPLAY_BOUNDS_Y},1280,820`,
  } : {}),
})
const child = spawn(join(app, 'Contents/MacOS/Radius'), [`--inspect=127.0.0.1:${inspector}`, '--use-mock-keychain', '--disable-background-networking'],
  { env, stdio: ['ignore', 'pipe', 'pipe'] })
let appLog = '', client, pageId, recording
child.stdout.on('data', value => { appLog += value })
child.stderr.on('data', value => { appLog += value })
const report = {
  setup: 'Seeded LOCAL test account and synthetic permission events; genuine packaged Radius UI, permission transport, router and journal. No production login, model turn or shell command execution claimed.',
  app, output, fixtureRoot, isolatedHost, expectation, stages: [],
}
async function until(read, label, timeout = 45000) {
  const end = Date.now() + timeout
  let lastError
  while (Date.now() < end) {
    assert.equal(child.exitCode, null, `App exited before ${label}`)
    try { const value = await read(); if (value) return value } catch (error) { lastError = error }
    await delay(100)
  }
  throw Error(`Timed out: ${label}: ${lastError?.message ?? ''}`)
}
async function connect(url) {
  const socket = new WebSocket(url)
  await new Promise((done, reject) => { socket.addEventListener('open', done, { once: true }); socket.addEventListener('error', reject, { once: true }) })
  let sequence = 0
  const pending = new Map()
  socket.addEventListener('message', message => {
    const data = JSON.parse(message.data), request = pending.get(data.id)
    if (!request) return
    pending.delete(data.id)
    clearTimeout(request.timer)
    if (data.error || data.result?.exceptionDetails) request.reject(Error(JSON.stringify(data.error ?? data.result.exceptionDetails)))
    else request.done(data.result.result.value)
  })
  return { close: () => socket.close(), evaluate: expression => new Promise((done, reject) => {
    const id = ++sequence
    const timer = setTimeout(() => { pending.delete(id); reject(Error('Inspector timeout')) }, 20000)
    pending.set(id, { done, reject, timer })
    socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }))
  }) }
}
const main = body => client.evaluate(`(async () => {
  const Module=process.getBuiltinModule('module');
  if(!Module._cache.electron?.loaded)throw Error('Bootstrap pending');
  const require=Module.createRequire(process.resourcesPath+'/app.asar/package.json');
  const e=require('electron');if(!e.app.isReady())throw Error('App pending');
  ${body}
})()`)
const inPage = (id, expression) => main(`return e.webContents.fromId(${Number(id)}).executeJavaScript(${JSON.stringify(expression)})`)
async function placeOwnedWindow(hostId) {
  const observer = process.env.RADIUS_DISPLAY_INSPECTOR
  assert(observer, 'Host display runs require the lab display observer')
  return until(async () => {
    const observation = JSON.parse(execFileSync(observer, ['--inspect-display', process.env.CODEX_VIRTUAL_DISPLAY_ID], { encoding: 'utf8' }))
    return main(`const display=e.screen.getAllDisplays().find(d=>d.id===${Number(process.env.CODEX_VIRTUAL_DISPLAY_ID)});
      if(!display)throw Error('Leased display disappeared');
      const expected=${JSON.stringify(observation.bounds)};
      if(['x','y','width','height'].some(k=>display.bounds[k]!==expected[k]))return null;
      const w=e.BrowserWindow.fromWebContents(e.webContents.fromId(${hostId}));
      w.setBounds({x:display.bounds.x+20,y:display.bounds.y+20,width:Math.min(1280,display.bounds.width-40),height:Math.min(820,display.bounds.height-40)});
      const b=w.getBounds();if(b.x<display.bounds.x||b.y<display.bounds.y||b.x+b.width>display.bounds.x+display.bounds.width||b.y+b.height>display.bounds.y+display.bounds.height)throw Error('Window outside lease');
      process.env.BROWSER_SHELL_KEEP_WINDOWS_HIDDEN='0';w.showInactive();return {id:display.id,bounds:display.bounds,windowBounds:b};`)
  }, 'fresh display geometry agreement')
}
const inspect = () => inPage(pageId, `({text:document.body.innerText,
  cards:document.querySelectorAll('[data-permission-approval-card]').length,
  focused:document.activeElement?.outerHTML.slice(0,400),
  draft:document.querySelector('.ProseMirror[contenteditable="true"]')?.innerText.trim(),
  keys:window.__approvalObservedKeys,
  errors:[...document.querySelectorAll('[role="alert"]')].map(e=>e.textContent)})`)
async function checkpoint(name) {
  await delay(1300)
  const observation = await inspect()
  const decisions = await main('return globalThis.__approvalFixture.decisions')
  report.stages.push({ name, atMs: Date.now(), observation, decisions })
  const png = await main(`return (await e.webContents.fromId(${pageId}).capturePage()).toPNG().toString('base64')`)
  await writeFile(join(output, `${name}.png`), Buffer.from(png, 'base64'))
  await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify({ stage: name, observation, decisions }))
  return { observation, decisions }
}
async function key(keyCode, modifiers = [], isAutoRepeat = false) {
  await main(`const wc=e.webContents.fromId(${pageId});
    wc.sendInputEvent(${JSON.stringify({ type: 'keyDown', keyCode, modifiers: isAutoRepeat ? [...modifiers, 'isautorepeat'] : modifiers })});
    wc.sendInputEvent(${JSON.stringify({ type: 'keyUp', keyCode, modifiers })});return true`)
}
async function seedPermission(name) {
  const id = `${conversationId}-${name}`
  await main(`const f=globalThis.__approvalFixture;
    const request={permissionId:${JSON.stringify(id)},requestId:f.turn.requestId,provider:'codex',
      summary:'Synthetic local approval: print approval-shortcut-ok',
      details:{command:"printf 'approval-shortcut-ok\\n'",cwd:process.env.HOME,reason:'Synthetic test only; command will NOT execute.'},
      decisions:[{id:'allow_always',label:'Always allow'},{id:'deny',label:'Deny'},{id:'allow_once',label:'Allow once'}]};
    void f.router.awaitPermissionDecision(request).then(result=>f.decisions.push({permissionId:request.permissionId,...result}));
    f.turn.sink.emitCanonicalEvents([{kind:'permission.requested',status:'blocked',payload:{permissionId:request.permissionId,toolId:request.permissionId,toolName:'CodexCommandExec',request}}],f.model);
    return true;`)
  await until(async () => (await inspect()).cards === 1, 'approval card')
  return id
}

try {
  const target = await until(async () => (await (await fetch(`http://127.0.0.1:${inspector}/json/list`)).json())[0], 'inspector')
  client = await connect(target.webSocketDebuggerUrl)
  report.identity = await until(() => main(`return {version:e.app.getVersion(),packaged:e.app.isPackaged,profile:e.app.getPath('userData'),home:process.env.RADIUS_HOME,pid:process.pid,
    asarSha256:require('node:crypto').createHash('sha256').update(require('original-fs').readFileSync(e.app.getAppPath())).digest('hex')}`), 'identity')
  assert.equal(report.identity.packaged, true)
  assert.equal(report.identity.profile, profile)
  assert.equal(report.identity.home, radiusHome)
  if (expectation === 'before') assert.equal(report.identity.asarSha256, 'acc2ba67de5993e0cda3851086ee3960ed4f184292641f98d4ba4a1541128705')
  const hostId = await until(() => main(`return e.BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('/out/renderer/'))?.webContents.id`), 'host')
  if (isolatedHost) {
    report.display = await placeOwnedWindow(hostId)
  }
  await until(() => inPage(hostId, 'Boolean(window.__browserShellBenchmark?.seedChatConversation && window.webContents)'), 'test bridge')
  const tabId = await inPage(hostId, "window.webContents.createTab({url:'about:blank',active:true,reusePrewarmed:false}).id")
  const binding = await inPage(hostId, `(async()=>{
    window.__browserShellBenchmark.seedChatConversation({browserTabId:${tabId},conversationId:${JSON.stringify(conversationId)},label:'Synthetic approval fixture — real Radius UI'});
    const state=JSON.parse(localStorage.getItem('browser-shell.chat.host.v2'));
    const [scopeId,conversations]=Object.entries(state.conversationsByScopeId).find(([,cs])=>cs.some(c=>c.id===${JSON.stringify(conversationId)}));
    const c=conversations.find(c=>c.id===${JSON.stringify(conversationId)});
    const persistenceRootPath=c.workspace?.persistenceRootPath||scopeId;
    await window.browserShell.saveChatHistory({scopeId,sessionId:c.id,persistenceRootPath,state:{messages:[{id:'fixture-user',role:'user',parts:[{type:'text',text:'LOCAL SYNTHETIC FIXTURE: approval keyboard verification; no command executes.'}],createdAt:${now}}],persistence:{updatedAt:Date.now()}}});
    return {scopeId,persistenceRootPath};
  })()`)
  report.binding = binding
  await main(`const fs=require('node:fs'),path=require('node:path');
    const chunks=path.join(e.app.getAppPath(),'out/main/chunks');
    const automation=require(path.join(chunks,fs.readdirSync(chunks).find(n=>/^automation-server-.*\\.js$/.test(n))));
    const service=Object.values(automation).find(v=>typeof v?.startAgentInitiatedTurn==='function');
    if(!service)throw Error('Production turn-service export not found');
    const router=require(path.join(chunks,fs.readdirSync(chunks).find(n=>/^permission-router-.*\\.js$/.test(n))));
    const model='codex/gpt-6-astra',conversationId=${JSON.stringify(conversationId)};
    const turn=service.startAgentInitiatedTurn({conversationId,source:'codex-bridge',modelId:model,reason:'auto-continuation',baseRequest:{
      requestId:'synthetic-base',conversationId,sessionId:conversationId,chatTitle:'Synthetic approval fixture',
      context:{identity:{browserTabId:${tabId},conversationId,sessionId:conversationId,...${JSON.stringify(binding)},cwdPath:process.env.HOME},
        runtime:{provider:'codex-bridge',model,intelligenceLevel:'low',speed:'standard',agentExecutionMode:'no-project-browsing',permissionMode:'default',chatMode:'agent'},openBrowserTabs:[]},
      request:{messages:[],activeTurnIndex:0}}});
    if(!turn)throw Error('Synthetic domain turn not created');
    globalThis.__approvalFixture={turn,router,service,model,decisions:[]};return {turnId:turn.turnId};`)
  await inPage(hostId, `window.webContents.fromId(${tabId}).loadURL(${JSON.stringify(`radius://chat/?id=${conversationId}`)})`)
  pageId = await until(() => main(`return e.webContents.getAllWebContents().find(w=>w.getURL().includes(${JSON.stringify(conversationId)}))?.id`), 'chat target')
  await until(() => inPage(pageId, 'Boolean(document.querySelector(".ProseMirror[contenteditable=true]"))'), 'composer')
  await inPage(pageId, `window.__approvalObservedKeys=[];document.addEventListener('keydown',event=>{window.__approvalObservedKeys.push({key:event.key,meta:event.metaKey,ctrl:event.ctrlKey,repeat:event.repeat,target:event.target.closest('[data-permission-approval-card]')?'card':'composer',trusted:event.isTrusted})},true)`)
  if (!isolatedHost) await main(`e.BrowserWindow.getAllWindows().find(w=>w.webContents.id===${hostId})?.focus();return true`)
  await delay(3000)
  for (const [name, targetFocus, code, modifiers, decision] of [
    ['cmd-enter-composer', 'composer', 'Enter', ['meta'], 'allow_once'],
    ['cmd-enter-card', 'card', 'Enter', ['meta'], 'allow_once'],
    ['escape-composer', 'composer', 'Escape', [], 'deny'],
  ]) {
    const id = await seedPermission(name)
    await inPage(pageId, `(document.querySelector(${JSON.stringify(targetFocus === 'card' ? '[data-permission-approval-card]' : '.ProseMirror[contenteditable=true]')})).focus()`)
    // Baseline uses an empty composer: the broken shortcut must not enqueue
    // a follow-up for a provider that this local fixture never starts.
    if (name === 'cmd-enter-composer' && expectation === 'after') await main(`await e.webContents.fromId(${pageId}).insertText('Preserve this draft');return true`)
    if (!recording && process.env.RADIUS_APPROVAL_RECORDER) {
      if (isolatedHost) report.recordingDisplay = await placeOwnedWindow(hostId)
      const capture = join(output, 'capture')
      await mkdir(capture)
      const recorder = spawn(process.env.RADIUS_APPROVAL_RECORDER, [String(report.identity.pid), capture, '30'], { stdio: ['ignore', 'ignore', 'pipe'] })
      let diagnostics = ''
      recorder.stderr.on('data', value => { diagnostics += value })
      recording = new Promise(done => {
        const timeout = setTimeout(() => recorder.kill('SIGTERM'), 45000)
        recorder.once('error', error => { clearTimeout(timeout); done({capture, error: String(error)}) })
        recorder.once('exit', (code, signal) => { clearTimeout(timeout); done({capture, code, signal, diagnostics}) })
      })
      await until(() => existsSync(join(capture, 'recording-ready')), 'native recording ready', 15000)
    }
    await checkpoint(`${name}-ready`)
    if (expectation === 'after' && name === 'cmd-enter-composer') {
      await key('Enter', ['meta'], true)
      const repeated = await checkpoint('repeat-while-card-pending')
      assert.equal(repeated.observation.cards, 1)
      assert.equal(repeated.decisions.length, 0)
      assert.equal(repeated.observation.draft, 'Preserve this draft')
      assert.equal(repeated.observation.keys.at(-1).repeat, true)
    }
    await key(code, modifiers)
    const result = await checkpoint(`${name}-pressed`)
    const replies = result.decisions.filter(value => value.permissionId === id)
    if (expectation === 'after') {
      assert.equal(replies.length, 1, `${name}: exactly one response`)
      assert.equal(replies[0].decision, decision)
      assert.equal(result.observation.cards, 0, `${name}: card removed`)
      assert.equal(result.observation.draft, 'Preserve this draft')
      if (name === 'cmd-enter-composer') {
        await key('Enter', ['meta'], true)
        const held = await checkpoint('held-enter-after-card-removal')
        assert.equal(held.observation.draft, 'Preserve this draft')
        assert.equal(held.observation.keys.at(-1).repeat, true)
        assert.equal(held.decisions.length, 1)
      }
    } else {
      assert.equal(replies.length, 0, `${name}: baseline shortcut does not reply`)
      assert.equal(result.observation.cards, 1)
      await inPage(pageId, `document.querySelector('[data-permission-approval-card] button[aria-label="${decision === 'deny' ? 'Deny' : 'Allow once'}"]').click()`)
      await until(async () => (await inspect()).cards === 0, 'mouse control resolves permission')
      const clicked = await checkpoint(`${name}-mouse-control`)
      assert.equal(clicked.decisions.filter(value => value.permissionId === id && value.decision === decision).length, 1)
    }
  }
  report.journal = await main(`return globalThis.__approvalFixture.service.readConversationJournal(${JSON.stringify(conversationId)},null,100)`)
  await main(`const f=globalThis.__approvalFixture;f.turn.sink.emitCanonicalEvents([{kind:'message.completed',status:'completed',payload:{itemId:'approval-finished',phase:'final_answer',text:'APPROVAL_CHECK_COMPLETE — synthetic permissions resolved; no commands executed.'}}],f.model);f.turn.sink.end({ok:true});return true`)
  await checkpoint('complete')
  report.ok = true
} catch (error) {
  report.ok = false
  report.error = String(error.stack || error)
  if (client && pageId) await checkpoint('failure').catch(() => {})
  if (client) report.failureJournal = await main(`return globalThis.__approvalFixture?.service.readConversationJournal(${JSON.stringify(conversationId)},null,100)`).catch(() => null)
  process.exitCode = 1
} finally {
  if (recording) report.recording = await recording
  await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2))
  await writeFile(join(output, 'app.log'), appLog)
  if (client) {
    // The synthetic sink has no real runner to abort during normal quit.
    // End only this disposable app process after all evidence is persisted.
    await main('setTimeout(()=>e.app.exit(0),100);return true').catch(()=>{})
    client.close()
  }
  await Promise.race([new Promise(done=>{if(child.exitCode!==null||child.signalCode!==null)done();else child.once('exit',done)}),delay(3000)])
  if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL')
}

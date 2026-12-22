// Run from radius/ after the production build, with the pinned native CLIs in RADIUS_AGENT_RUNTIME_ROOT.
// Set RADIUS_PREVIOUS_BUILD to the radius/ folder of an older build to start from that version.
// Real desktop, private profile and loopback-only provider responses. No account credentials.
const fs = require('node:fs'),
  { spawn } = require('node:child_process'),
  http = require('node:http'),
  net = require('node:net'),
  assert = require('node:assert/strict')
const root = fs.mkdtempSync('/tmp/demo-'),
  home = root + '/home',
  profile = root + '/profile'
for (const part of [
  home + '/state',
  home + '/.codex',
  home + '/.claude',
  profile + '/Partitions/profile-default',
  root + '/project',
])
  fs.mkdirSync(part, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const wait = async (f, ms = 20000) => {
  const start = Date.now()
  do {
    const r = await f()
    if (r) return r
    await sleep(80)
  } while (Date.now() - start < ms)
  throw Error('timeout: ' + String(f).slice(0, 130))
}
let streamTail, restartTurn
let requests = 0,
  delay = 300
const server = http.createServer(async (req, res) => {
  let body = ''
  for await (const part of req) body += part
  const claude = req.url.startsWith('/v1/messages')
  if (req.url.includes('count_tokens')) return res.end('{"input_tokens":20}')
  if (!claude && !req.url.endsWith('/responses')) {
    res.writeHead(404)
    return res.end()
  }
  const data = JSON.parse(body),
    id = 'm' + ++requests,
    prefix = 'Reply-' + id,
    tail = streamTail ? Array.from({ length: 65 }, (_, i) => '\n\nStreamed paragraph ' + i).join('') : '',
    text = prefix + tail
  if (claude && !data.stream) {
    res.setHeader('content-type', 'application/json')
    return res.end(
      JSON.stringify({
        id,
        type: 'message',
        role: 'assistant',
        model: data.model,
        content: [{ type: 'text', text }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 5, output_tokens: 2 },
      }),
    )
  }
  const item = {
    id,
    type: 'message',
    role: 'assistant',
    status: 'completed',
    phase: 'final_answer',
    content: [{ type: 'output_text', text, annotations: [] }],
  }
  const events = claude
    ? [
        {
          type: 'message_start',
          message: {
            id,
            type: 'message',
            role: 'assistant',
            model: data.model,
            content: [],
            stop_reason: null,
            usage: { input_tokens: 10, output_tokens: 0 },
          },
        },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } },
        { type: 'message_stop' },
      ]
    : [
        { type: 'response.created', response: { id: 'r' + id, status: 'in_progress', output: [] } },
        { type: 'response.output_item.added', output_index: 0, item: { ...item, content: [], status: 'in_progress' } },
        { type: 'response.output_text.delta', item_id: id, output_index: 0, content_index: 0, delta: prefix },
        { type: 'response.output_item.done', output_index: 0, item },
        {
          type: 'response.completed',
          response: {
            id: 'r' + id,
            status: 'completed',
            output: [item],
            usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
          },
        },
      ]
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  for (const [i, ev] of events.entries()) {
    if (i === 3 && tail) {
      const control = streamTail
      streamTail = null
      await control.hidden.promise
      res.write('event: response.output_text.delta\ndata: ' + JSON.stringify({ ...events[2], delta: tail }) + '\n\n')
      await control.finish.promise
    } else if (i === 3) await (restartTurn?.promise ?? sleep(delay))
    res.write('event: ' + ev.type + '\ndata: ' + JSON.stringify(ev) + '\n\n')
  }
  res.end()
})
function config() {
  const url = 'http://127.0.0.1:' + server.address().port
  fs.writeFileSync(
    home + '/.codex/config.toml',
    'model = "gpt-5.4"\nmodel_provider = "fixture"\n[model_providers.fixture]\nname = "Fixture"\nbase_url = "' +
      url +
      '/v1"\nwire_api = "responses"\nrequires_openai_auth = false\nsupports_websockets = false\nstream_max_retries = 1\nrequest_max_retries = 0\n',
  )
  fs.writeFileSync(
    home + '/.claude/settings.json',
    JSON.stringify({ env: { ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: 'test-fixture' } }),
  )
  fs.writeFileSync(
    profile + '/native-nux-startup-state.json',
    JSON.stringify({ version: 1, startedAtMs: Date.now() - 2e3, completedAtMs: Date.now() - 1e3 }),
  )
  fs.writeFileSync(home + '/.claude/.credentials.json', JSON.stringify({ claudeAiOauth: { accessToken: 'test-fixture' } }))
  return {
    BROWSER_SHELL_SKIP_QUIT_CONFIRMATION: '1',
    HOME: home,
    PATH: process.env.PATH,
    TMPDIR: process.env.TMPDIR,
    RADIUS_AGENT_RUNTIME_ROOT: process.env.RADIUS_AGENT_RUNTIME_ROOT,
    RADIUS_USER_DATA_PATH: profile,
    BROWSER_SHELL_USER_DATA_DIR: profile,
    RADIUS_HOME: home,
    RADIUS_AUTH_BYPASS: '1',
    RADIUS_CLOUD_AGENTS_ENABLED: '0',
    BSHELL_TEST_BRIDGE: '1',
    BROWSER_SHELL_SKIP_STARTUP_NUX: '1',
    BROWSER_SHELL_SUPPRESS_WINDOW_ACTIVATION: '1',
    RADIUS_NATIVE_SIDEBAR_PREFERENCE_SUITE: 'test.' + root.slice(-6),
    CODEX_HOME: home + '/.codex',
    CLAUDE_CONFIG_DIR: home + '/.claude',
    ANTHROPIC_API_KEY: 'test-fixture',
    ANTHROPIC_BASE_URL: url,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_TELEMETRY: '1',
    OTEL_SDK_DISABLED: 'true',
    RADIUS_CLAUDE_SKIP_CLI_AUTH: '1',
    RADIUS_CHAT_DEBUG: '1',
  }
}
const electron = process.env.RADIUS_ELECTRON_EXEC_PATH || require('electron')
function request(provider, id, req = 'first') {
  const model = provider === 'claude-code' ? 'claude-code/opus-5-5' : 'codex-bridge/configured'
  const identity = {
    scopeId: 'scope:project:' + root + '/project',
    sessionId: id,
    conversationId: id,
    projectPath: root + '/project',
    cwdPath: root + '/project',
    browserTabId: 1,
    tabId: 1,
    profileId: 'default',
  }
  const runtime = {
    model,
    provider,
    credentialSource: provider === 'claude-code' ? 'claude-native-config' : 'codex-config',
    intelligenceLevel: 'high',
    chatMode: 'agent',
    permissionMode: 'bypass',
    agentExecutionMode: 'local',
  }
  return {
    requestId: id + req,
    conversationId: id,
    sessionId: id,
    context: {
      identity,
      runtime,
      surfaceMode: 'chat-page',
      openBrowserTabs: [],
      visibleBrowserTabs: [],
      capabilities: {},
    },
    request: {
      ...runtime,
      id,
      scopeId: identity.scopeId,
      messages: [
        {
          id: id + req,
          role: 'user',
          metadata: { clientMessageId: id + req },
          parts: [{ type: 'text', text: 'test ' + req }],
        },
      ],
    },
  }
}
// Use isolated installations so an update changes the desktop and daemon
// build together without modifying the production output or the running server.
let version = 1
function installation() {
  const dir = root + '/build-' + version
  if (fs.existsSync(dir)) return dir
  const source = version === 1 && process.env.RADIUS_PREVIOUS_BUILD || process.cwd()
  fs.mkdirSync(dir + '/out', { recursive: true })
  for (const name of ['node_modules', 'native', 'resources', 'assets', 'lib',
    ...fs.readdirSync(source + '/out').filter(name => name !== 'main').map(name => 'out/' + name)]) {
    fs.symlinkSync(source + '/' + name, dir + '/' + name, 'junction')
  }
  fs.cpSync(source + '/out/main', dir + '/out/main', { recursive: true })
  const build = '1.0.' + version
  fs.writeFileSync(dir + '/package.json', JSON.stringify({ ...require(source + '/package.json'), version: build }))
  const chunks = dir + '/out/main/chunks/'
  const protocol = fs.readdirSync(chunks).find(name => name.startsWith('protocol-') && name.endsWith('.js'))
  assert(protocol, 'Missing built radiusd protocol chunk')
  fs.appendFileSync(chunks + protocol, '\nhello.build = ' + JSON.stringify(build) + '\n')
  // Inspect the actual main-owned AppKit publication, not a renderer echo.
  fs.appendFileSync(dir + '/out/main/main.js', `
    globalThis.prepareRestart = prepareUpdateRestartBrowserRestore
    globalThis.chromeState = id => browserWindowRuntimes.get(id)?.adapter?.state
  `)
  return dir
}
// A daemon calls itself only "radiusd": find each one through the workers it started.
const workers = () => require('node:child_process').execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' })
  .split('\n').filter(line => line.includes(root + '/build-') && line.includes('agent-harness-worker.js'))
  .map(line => line.trim().split(/\s+/, 2).map(Number))
const running = (pid) => {
  try { return process.kill(pid, 0) } catch { return false }
}
const daemonSocket = () => fs.statSync(home + '/state/radiusd-v2.sock', { throwIfNoEntry: false })?.ino
const chromeState = () => app.evaluate('chromeState(e.BrowserWindow.fromWebContents(e.webContents.fromId(' + app.host + ')).id)')
let child, inspector
const ws = require('ws')
async function openApp(env) {
  const reservation = net.createServer()
  await new Promise((resolve) => reservation.listen(0, '127.0.0.1', resolve))
  const port = reservation.address().port
  await new Promise((resolve) => reservation.close(resolve))
  const log = fs.openSync(root + '/main.log', 'a')
  const startOffset = fs.fstatSync(log).size
  child = spawn(
    electron,
    ['--inspect=127.0.0.1:' + port, installation(), '--use-mock-keychain', '--disable-background-networking'],
    { env, stdio: ['ignore', log, log] },
  )
  fs.closeSync(log)
  const url = await wait(async () => {
    try {
      return (await (await fetch('http://127.0.0.1:' + port + '/json/list')).json())[0]?.webSocketDebuggerUrl
    } catch {}
  }, 8000)
  // Attaching the main-process debugger during native window construction
  // can interrupt libuv inside Electron. Observe startup before evaluating.
  await wait(() => {
    if (child.exitCode !== null || child.signalCode) throw Error('Electron exited during startup')
    return fs.readFileSync(root + '/main.log').subarray(startOffset).includes('renderer:module-start')
  })
  inspector = new ws(url)
  await new Promise((r) => inspector.once('open', r))
  let i = 0
  const pending = new Map()
  inspector.on('message', (d) => {
    const m = JSON.parse(d)
    if (m.id) {
      pending.get(m.id)?.(m.result)
      pending.delete(m.id)
    }
  })
  const evaluate = async (expression) => {
    const res = await new Promise((r) => {
      pending.set(++i, r)
      inspector.send(
        JSON.stringify({
          method: 'Runtime.evaluate',
          id: i,
          params: { expression, returnByValue: true, awaitPromise: true },
        }),
      )
    })
    if (res.exceptionDetails) throw Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text)
    return res.result?.value
  }
  await wait(() =>
    evaluate("!!(process.mainModule && (globalThis.e=process.mainModule.require('electron'))?.webContents)"),
  )
  const windows = () => evaluate('e.webContents.getAllWebContents().map(w=>[w.id,w.getURL(),w.isLoading()])')
  await wait(async () => (await windows()).find((w) => w[1].includes('index.html') && !w[2]), 18000)
  const run = (id, code) => evaluate('e.webContents.fromId(' + id + ').executeJavaScript(' + JSON.stringify(code) + ')')
  const host = await wait(async () => {
    for (const w of await windows()) {
      if (w[1].includes('index.html') && !w[2] && (await run(w[0], '!!(window.browserShell?.chatWrite || window.browserShell?.chatTurnStart)'))) return w[0]
    }
  }, 12000)
  await wait(() => run(host, '!!window.__browserShellBenchmark'))
  return { evaluate, windows, run, host, exec: (code) => run(host, code) }
}
async function quit() {
  if (!child) return
  if (app && inspector?.readyState === ws.OPEN) await app.evaluate('setImmediate(()=>e.app.quit());true').catch(() => {})
  inspector?.close()
  await wait(() => child.exitCode !== null || child.signalCode, 6000).catch(() => child.kill('SIGKILL'))
}
let app
const invoke = (name, ...args) => app.exec('browserShell.' + name + '(...' + JSON.stringify(args) + ')')
const watch = (id, limit = 8) =>
  app.exec(
    `(() => {
      window.unwatch?.()
      window.rows = {}
      window.last = null
      let receivedTail = false
      window.unwatch = browserShell.onConversation("${id}", ${limit}, [], u => {
        window.receipts = (window.receipts || 0) + 1
        for (const t of u.changed.map(row => JSON.parse(row))) rows[t.id] = t
        // Incremental text arrives as an opaque suffix, not a full changed row.
        // The actual chat page must still reconstruct and render it on reveal.
        receivedTail ||= [...u.changed, ...(u.itemPatches ?? [])].some(row => row.includes('Streamed paragraph 64'))
        // A steer can arrive in a patch, whose turn carries the full message list.
        for (const { turn } of (u.itemPatches ?? []).map(row => JSON.parse(row))) rows[turn.id] = { ...rows[turn.id], ...turn }
        window.last = {
          order: u.order, active: u.active, queued: u.queueUnchanged ? window.last?.queued : u.queued, more: u.hasEarlier, receivedTail,
          states: u.order.map(id => rows[id].status), transcript: JSON.stringify(u.order.map(id => rows[id]))
        }
      })
      return true
    })()`,
  )
const state = () => app.exec('window.last')
const until = (cond) =>
  wait(async () => {
    const t = await state()
    if (t && cond(t)) return t
  }).catch(async (error) => {
    // Say what the watcher last saw; the bare condition does not.
    console.log('last update', String(cond), JSON.stringify(await state()).slice(0, 6000))
    throw error
  })
async function finished(n) {
  const t = await until((t) => !t.active && t.order.length === n)
  assert.equal(t.states.at(-1), 'completed')
  return t
}
async function send(provider, id, suffix, extra = {}, queued = false) {
  const r = request(provider, id, suffix)
  Object.assign(r.request, extra)
  if (queued)
    r.queue = { id: r.requestId, text: suffix, inputText: suffix, html: '', imageAttachments: [], quoteAttachments: [] }
  // Builds before chatWrite start a turn with their own call.
  const result = await app.exec('!browserShell.chatWrite') ? await invoke('chatTurnStart', r)
    : await invoke('chatWrite', { type: 'submit', request: r })
  assert(result.ok)
  return result
}
async function restart(env, update = false) {
  const intent = profile + '/browser-shell/update-restart-restore.json'
  if (update) {
    await app.evaluate('prepareRestart("1.0.' + ++version + '")')
    assert(fs.existsSync(intent))
  }
  await app.evaluate('setImmediate(()=>e.app.quit());true')
  inspector.close()
  await wait(() => child.exitCode === 0, 10000)
  const start = Date.now()
  app = await openApp(env)
  assert(!fs.existsSync(intent))
  console.log(update ? 'update' : 'cold', version, 'host ready ms', Date.now() - start)
}
async function submit(wc, message, action = 'Send message') {
  await app.run(wc, `(() => {
    const editor = document.querySelector('.ProseMirror')
    editor.focus()
    document.execCommand('insertText', false, ${JSON.stringify(message)})
  })()`)
  await wait(() => app.run(wc, `(() => {
    const send = [...document.querySelectorAll('button')].find(b =>
      b.ariaLabel === ${JSON.stringify(action)} && !b.disabled)
    send?.click()
    return send?.ariaLabel
  })()`))
}
async function providers(env) {
  for (const p of ['claude-code', 'codex-bridge']) {
    const id = 'chat:' + p
    await watch(id)
    const bench = command => app.exec('window.__browserShellBenchmark.' + command)
    const tabs = () => bench('snapshot()')
    const matches = t => decodeURIComponent(t.url).includes('id=' + id)
    await bench('addTab("radius://chat/?id=' + id + '")')
    const projectTab = await wait(async () => (await tabs()).find(matches))
    await bench('attachProjectToNewtab(' + JSON.stringify({
      browserTabId: projectTab.tabId, projectPath: root + '/project', projectLabel: 'project', workspaceKind: 'project',
    }) + ')')
    await bench('seedChatConversation(' + JSON.stringify({
      browserTabId: projectTab.tabId, conversationId: id, label: 'New Chat',
    }) + ')')
    const link = 'http://127.0.0.1:' + server.address().port + '/closed-' + p
    await bench('addTab("' + link + '")')
    const closed = await wait(async () => (await tabs()).find(t => t.url === link))
    await bench('closeTabs([' + closed.tabId + '])')
    await wait(async () => !(await tabs()).some(t => t.url === link))
    await wait(async () => (await invoke('listRecentlyClosedTabs')).tabs.filter(t => t.url === link).length === 1)
    await bench('focusTab(' + projectTab.tabId + ')')
    const projectPage = await wait(async () =>
      (await app.windows()).find(w => !w[2] && decodeURIComponent(w[1]).includes(id))?.[0])
    await wait(() => app.run(projectPage, '!!window.chrome?.corona?.agent'))
    await app.run(projectPage, '(chrome.corona.agent.mutate ?? chrome.corona.agent.sendCommand)(' + JSON.stringify({
      type: 'select-runtime', conversationId: id, chatId: id, runtime: request(p, id).context.runtime,
    }) + ')')
    await wait(() => app.run(projectPage, 'document.body.innerText.includes("Full access")'))
    restartTurn = Promise.withResolvers()
    let before = requests
    const t = await send(p, id, 'slow')
    await wait(() => requests > before)
    await until((t) => t.active)
    async function verifyIndex() {
      const entry = await invoke('lookupChatConversation', { conversationId: id })
      assert.equal(entry.label, 'test slow')
      assert.equal(entry.runtime.selection.permissionMode, 'bypass')
    }
    await verifyIndex()
    await wait(async () => (await tabs()).find(matches)?.title === 'test slow')
    assert.equal(await app.run(projectPage, 'document.title'), 'test slow')
    const firstId = t.turnId
    const original = daemonSocket()
    const beforeTabs = await tabs()
    const chatTitles = tabs => tabs.filter(t => /[?&]id=chat(:|%3A)/.test(t.url)).map(t => t.title)
    await restart(env)
    await watch(id)
    await until(t => t.active?.turnId === firstId)
    assert.equal(daemonSocket(), original)
    async function checkChrome() {
      const state = await chromeState()
      const active = state.tabs.find(matches)
      assert.equal(state.activeTabId, active.tabId)
      assert.equal(active.title, 'test slow')
      assert.equal(state.addressBarPresentation.displayTitle, 'test slow')
      assert.equal(state.tabs.length, beforeTabs.length)
      assert.deepEqual(chatTitles(state.tabs), chatTitles(beforeTabs))
      assert(!state.tabs.some(t => t.url === link))
      console.log('restored chrome', p, state.tabs.map(t => t.title), state.addressBarPresentation.displayTitle)
    }
    const cold = await wait(async () => (await tabs()).find(t => matches(t) && t.active && t.title === 'test slow'))
    await wait(() => app.run(cold.tabId, 'document.body.innerText.includes("test slow") && document.body.innerText.includes("Full access")'))
    await checkChrome()
    await restart(env, true)
    const restored = await wait(async () => {
      const state = await tabs()
      return state.some(matches) && state
    })
    assert.equal(restored.filter(matches).length, 1)
    assert(!restored.some(t => t.url === link))
    await verifyIndex()
    await watch(id)
    await until((t) => t.active?.turnId === firstId)
    const tab = restored.find(matches)
    const groups = await bench('tabGroups()')
    assert.equal(groups.filter(g => g.kind === 'project-chat' && g.tabIds.includes(tab.tabId)).length, 1)
    assert(tab.active)
    assert.equal(daemonSocket(), original)
    await wait(async () => {
      const wc = (await app.windows()).find(w => !w[2] && decodeURIComponent(w[1]).includes(id))?.[0]
      if (!wc) return false
      try {
        const body = await app.run(wc, 'document.body.innerText')
        return body.includes('Full access') && (await app.run(wc, 'document.title')) === 'test slow'
      } catch (error) {
        if (!/frame was disposed|destroyed/i.test(error.message)) throw error
        return false
      }
    })
    await wait(async () => (await tabs()).find(matches)?.title === 'test slow')
    await checkChrome()
    // The turn still belongs to the radiusd from before the update.
    const updatedPage = (await app.windows()).find(w => !w[2] && decodeURIComponent(w[1]).includes(id))[0]
    const mutate = command => app.run(updatedPage, 'chrome.corona.agent.mutate(' + JSON.stringify({ conversationId: id, ...command }) + ')')
    const savedMode = async () => (await invoke('lookupChatConversation', { conversationId: id })).runtime.selection.permissionMode
    for (const permissionMode of ['ask', 'bypass']) {
      assert((await mutate({ type: 'select-runtime', runtime: { permissionMode } })).ok)
      await wait(async () => await savedMode() === permissionMode)
    }
    assert((await mutate({ type: 'steer', text: 'after update', clientMessageId: id + 'after-update' })).ok)
    assert((await mutate({ type: 'steer', text: 'to this turn', clientMessageId: id + 'to-this-turn', expectedTurnId: firstId })).ok)
    assert.equal(daemonSocket(), original)
    restartTurn.resolve()
    restartTurn = undefined
    const a = await finished(1)
    assert.match(a.transcript, /after update/)
    assert.match(a.transcript, /to this turn/)
    await wait(() => daemonSocket() && daemonSocket() !== original)
    await verifyIndex()
    await checkChrome()
    console.log('busy handoff', original, daemonSocket())
    await watch(id)
    assert.equal((await finished(1)).transcript, a.transcript)
    const beforeReconnect = await app.exec('window.receipts')
    const lost = await app.evaluate(`(() => {
   const sockets = process._getActiveHandles().filter(s=>s.constructor.name === 'Socket' && s.listeners('readable').some(fn=>fn.toString().includes('readUInt32BE')))
   if(sockets.length!==1)return false
   sockets[0].destroy()
   return true
 })()`)
    assert(lost)
    await wait(async () => (await app.exec('window.receipts')) > beforeReconnect)
    assert.equal((await state()).transcript, a.transcript)
    delay = 2200
    await send(p, id, 'queue')
    await send(p, id, 'queued', {}, true)
    await until((t) => t.queued?.length === 1)
    delay = 150
    await finished(3)
    delay = 1500
    before = requests
    const c = await send(p, id, 'cancel')
    await wait(() => requests > before)
    assert(
      (
        await app.run((await app.windows()).find(w => !w[2] && decodeURIComponent(w[1]).includes(id))[0],
          'chrome.corona.agent.mutate(' + JSON.stringify({
            type: 'steer', conversationId: id, expectedTurnId: c.turnId, text: 'steered', clientMessageId: id + 'steer',
          }) + ')')
      ).ok,
    )
    const steered = await until((t) => !t.active)
    assert.equal(steered.order.at(-1), c.turnId)
    assert.equal(steered.states.at(-1), 'completed')
    assert.match(steered.transcript, /steered/)
    assert.doesNotMatch(steered.transcript, /Inference provider turn failed|turn\.error/)
    const db = new (require('node:sqlite').DatabaseSync)(home + '/state/agent-chat.sqlite', { readOnly: true })
    try {
      assert.equal(db.prepare("SELECT count(*) AS n FROM events WHERE turn_id=? AND kind='turn.error'").get(c.turnId).n, 0)
    } finally { db.close() }
    before = requests
    await send(p, id, 'stop')
    await wait(() => requests > before)
    const restoredPage = (await app.windows()).find(w => !w[2] && decodeURIComponent(w[1]).includes(id))[0]
    await wait(() => app.run(restoredPage, `(() => {
      const button = document.querySelector('button[aria-label="Stop run"]')
      if (!button || button.disabled) return false
      const scroll = document.querySelector('[data-streaming-style-part="chat-scroll-container"]')
      scroll.dispatchEvent(new WheelEvent('wheel', { deltaY: -400 }))
      scroll.scrollTop = 0
      button.click()
      return true
    })()`))
    const cancelled = await until((t) => !t.active)
    assert.equal(cancelled.states.at(-1), 'cancelled')
    assert.match(cancelled.transcript, /You stopped/)
    await wait(() => app.run(restoredPage, `(() => {
      const notice = [...document.querySelectorAll('output')].find(el => el.innerText.includes('You stopped'))
      const scroll = document.querySelector('[data-streaming-style-part="chat-scroll-container"]')
      if (!notice || !scroll) return false
      const rect = notice.getBoundingClientRect()
      const bounds = scroll.getBoundingClientRect()
      const gap = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight
      return rect.height > 0 && rect.top >= bounds.top && rect.bottom <= bounds.bottom && gap <= 4 && { gap }
    })()`))
    await until((t) => !t.active)
    delay = 50
    for (let i = 6; i <= 9; i++) {
      const sent = await send(p, id, String(i))
      await until((t) => !t.active && t.order.at(-1) === sent.turnId)
    }
    assert((await state()).more)
    await watch(id, 16)
    await finished(9)
    await send(p, id, 'edit', { replacesMessageId: id + 'slow' })
    assert.match((await finished(1)).transcript, /test edit/)
    async function reopen() {
      const count = (await tabs()).length
      const old = (await tabs()).find(matches).tabId
      const closedChats = async () => (await invoke('listRecentlyClosedTabs')).tabs.filter(matches).length
      await bench('closeTabs([' + old + '])')
      await wait(async () => !(await tabs()).some(matches))
      // A closed WebContents can still exist. Consult the fork, then
      // address the restored tab by id instead of finding the old URL.
      const native = () => app.evaluate('e.BrowserWindow.fromWebContents(e.webContents.fromId(' +
        app.host + ')).getBrowserTabModelSnapshot()')
      await wait(async () => !(await native()).ids.includes(old))
      await wait(async () => await closedChats() === 1)
      assert.equal((await tabs()).length, count - 1)
      await bench("runShortcut('tabs.reopen-closed')")
      const wc = await wait(async () => (await tabs()).find(t => matches(t) && t.active)?.tabId)
      await wait(async () => (await native()).activeTabId === wc)
      await wait(() => app.run(wc, 'document.body.innerText.includes("test edit") && document.body.innerText.includes("Full access") && !!document.querySelector(".ProseMirror")'))
      await wait(async () => await closedChats() === 0)
      assert.equal((await tabs()).length, count)
      console.log('reopened', p, old, wc)
      return wc
    }
    const completedPage = await reopen()
    delay = 7000
    const reply = 'Reply-m' + (requests + 1)
    await submit(completedPage, 'live after restore')
    const live = await until(t => t.active && t.transcript.includes('live after restore'))
    await wait(() => app.run(completedPage, 'document.body.innerText.includes("' + reply + '")'))
    const livePage = await reopen()
    assert.equal((await state()).active.turnId, live.active.turnId)
    delay = 500
    await submit(livePage, 'steer after restore', 'Steer message')
    const result = await finished(2)
    assert.equal(result.order.at(-1), live.active.turnId)
    assert.match(result.transcript, /steer after restore/)
    delay = 4000
    await submit(livePage, 'stop after restore')
    await until(t => t.active && t.transcript.includes('stop after restore'))
    await wait(() => app.run(livePage, `(() => {
      const stop = document.querySelector('button[aria-label="Stop run"]:enabled')
      stop?.click()
      return !!stop
    })()`))
    assert.equal((await until(t => !t.active)).states.at(-1), 'cancelled')
    delay = 500
    await submit(livePage, 'send after stop')
    await until(t => t.active && t.transcript.includes('send after stop'))
    await finished(4)
    await restart(env)
    await watch(id)
    assert.match((await finished(4)).transcript, /send after stop/)
    const idle = daemonSocket()
    const retired = workers().flat()
    assert(p === 'claude-code' || retired.length, 'Codex runs in a worker')
    await restart(env, true)
    await watch(id)
    await finished(4)
    assert.notEqual(daemonSocket(), idle)
    await wait(() => !retired.some(running))
    console.log('retired', p, retired)
    await verifyIndex()
    await checkChrome()
    console.log('idle handoff', idle, daemonSocket())
  }
}
async function tabs() {
  const marker = requests
  delay = 300
  const bench = (cmd, host = app.host) => app.run(host, 'window.__browserShellBenchmark.' + cmd)
  const page = async (id, other) =>
    await wait(
      async () =>
        (await app.windows()).find((w) => w[0] !== other && decodeURIComponent(w[1]).includes(id) && !w[2])?.[0],
    )
  const body = (wc) => app.run(wc, 'document.body.innerText')
  const transcript = (wc) => app.run(wc, `Array.from(document.querySelectorAll('[data-chat-turn-group]'), row =>
    [row.getAttribute('data-message-key'), row.innerText.trim()])`)
  const text = async (wc, expected) => {
    const s = await wait(async () => {
      let t = await body(wc)
      if (t.includes(expected)) return t
    })
    return s
  }
  const p = 'codex-bridge',
    a = 'chat:done',
    b = 'chat:live',
    url = (id) => 'radius://chat/?id=' + id
  await watch(a)
  await send(p, a, 'one')
  await finished(1)
  await bench('addTab("' + url(a) + '")')
  const first = await page(a)
  await text(first, 'Reply-m' + (marker + 1))
  const completed = await transcript(first)
  assert.equal(completed.length, 1)
  assert.match(completed[0][1], /test one/)
  const gettab = async (id) =>
    await wait(async () => (await bench('snapshot()')).find((t) => decodeURIComponent(t.url).includes(id))?.tabId)
  const ta = await gettab(a)
  await watch(b)
  const control = { hidden: Promise.withResolvers(), finish: Promise.withResolvers() }
  streamTail = control
  await send(p, b, 'two')
  await bench('addTab("' + url(b) + '")')
  const second = await page(b)
  await text(second, 'Reply-m' + (marker + 2))
  const streaming = (await state()).transcript
  const tb = await gettab(b)
  const focus = async (tab) => {
    await bench('focusTab(' + JSON.stringify(tab) + ')')
    await wait(async () => (await bench('snapshot()')).find((t) => t.tabId === tab && t.active))
  }
  await focus(ta)
  await text(first, 'Reply-m' + (marker + 1))
  assert.deepEqual(await transcript(first), completed)
  await focus(tb)
  await text(second, 'test two')
  assert.equal((await state()).transcript, streaming)
  assert((await state()).active)
  const away = 'http://127.0.0.1:' + server.address().port + '/away'
  await bench('addTab("' + away + '")')
  await wait(() => app.run(second, 'document.hidden'))
  await app.run(second, `document.addEventListener('visibilitychange', () => {
    if (!document.hidden) requestAnimationFrame(() => {
      const scroll = document.querySelector('[data-streaming-style-part="chat-scroll-container"]')
      window.returnFrame = [document.body.innerText.includes('Streamed paragraph 64'),
        scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight, scroll.scrollTop]
    })
  }, {once:true})`)
  // The independent host subscriber sees the new revision while the hidden
  // page holds its last published transcript. Require the tail on first reveal.
  const hiddenTranscript = await transcript(second)
  control.hidden.resolve()
  const hiddenState = await until(t => t.receivedTail)
  assert(hiddenState.active)
  assert(await app.run(second, 'document.hidden'))
  assert.deepEqual(await transcript(second), hiddenTranscript)
  assert(!(await body(second)).includes('Streamed paragraph 64'))
  await focus(tb)
  const frame = await wait(() => app.run(second, 'window.returnFrame'))
  assert(frame[0] && Math.abs(frame[1]) <= 2 && frame[2] > 0)
  await focus(ta)
  control.finish.resolve()
  const settled = await finished(1)
  await focus(tb)
  await text(second, 'Reply-m' + (marker + 2))
  const after = await transcript(second)
  assert.equal(after.length, 1)
  assert.match(after[0][1], /test two/)
  await bench('closeTabs([' + JSON.stringify(tb) + '])')
  await wait(async () => !(await bench('snapshot()')).some((t) => t.tabId === tb))
  await bench("runShortcut('tabs.reopen-closed')")
  const reopened = await gettab(b)
  await text(reopened, 'Reply-m' + (marker + 2))
  assert.deepEqual(await transcript(reopened), after)
  await bench('openBrowserWindowForTest()')
  const host2 = await wait(
    async () => (await app.windows()).find((w) => w[0] !== app.host && w[1].includes('index.html') && !w[2])?.[0],
  )
  await wait(() => app.run(host2, '!!window.__browserShellBenchmark'))
  await bench('addTab("' + url(b) + '")', host2)
  const other = await page(b, reopened)
  await text(other, 'Reply-m' + (marker + 2))
  assert.deepEqual(await transcript(other), after)
  await watch(b)
  assert.equal((await finished(1)).transcript, settled.transcript)
  await focus(reopened)
  const burst = { hidden: Promise.withResolvers(), finish: Promise.withResolvers() }
  streamTail = burst
  await submit(reopened, 'fresh after restore')
  await until(t => t.active && t.transcript.includes('fresh after restore'))
  await text(reopened, 'Reply-m' + (marker + 3))
  assert((await state()).active)
  const latest = 'Array.from(document.querySelectorAll("[data-chat-turn-group]")).at(-1).innerText'
  burst.hidden.resolve()
  await wait(() => app.run(reopened, latest + '.includes("Streamed paragraph 0")'))
  await sleep(500)
  const midway = await app.run(reopened, latest)
  assert.match(midway, /Streamed paragraph 1/)
  assert.doesNotMatch(midway, /Streamed paragraph 64/)
  await wait(() => app.run(reopened, latest + '.includes("Streamed paragraph 64")'))
  burst.finish.resolve()
  await finished(2)
  streamTail = undefined
  await submit(other, 'from the second window')
  const third = await finished(3)
  assert.match(third.transcript, /from the second window/)
  await text(reopened, 'from the second window')
}

async function exerciseSurfaces() {
  const bench = (cmd) => app.exec('window.__browserShellBenchmark.' + cmd)
  const snapshot = () => bench('snapshot()')
  const focus = async (id) => {
    await bench('focusTab(' + id + ')')
    await wait(async () => (await snapshot()).some((t) => t.tabId === id && t.active))
  }
  const fresh = async (provider) => {
    const before = new Set((await snapshot()).map((t) => t.tabId))
    await bench('addTab("radius://chat/")')
    const wc = await wait(async () => (await snapshot()).find((t) => !before.has(t.tabId) && t.active)?.tabId)
    await wait(() => app.run(wc, '!!window.chrome?.corona?.agent?.mutate && !!document.querySelector(".ProseMirror")'))
    const runtime = request(provider, '').context.runtime
    const prompt = 'Fresh ' + provider
    await app.run(
      wc,
      'window.contentViewPage.postMessage("newtab:start-chat",' +
        JSON.stringify({
          prompt,
          displayText: prompt,
          clientMessageId: 'first-' + provider,
          runtime,
        }) +
        ')',
    )
    const id = await wait(async () =>
      new URL((await snapshot()).find((t) => t.tabId === wc).url).searchParams.get('id'),
    )
    await watch(id)
    await wait(async () => (await snapshot()).find((t) => t.tabId === wc)?.title === prompt)
    await wait(() => app.run(wc, 'document.title === ' + JSON.stringify(prompt)))
    await finished(1)
    const row = await invoke('lookupChatConversation', { conversationId: id })
    assert.equal(row.runtime.selection.provider, provider)
    console.log('fresh', provider, id, wc)
    return { wc, id }
  }
  delay = 500
  const a = await fresh('claude-code')
  const b = await fresh('codex-bridge')
  const mutate = (tab, cmd) =>
    app.run(
      tab.wc,
      'chrome.corona.agent.mutate(' +
        JSON.stringify({
          conversationId: tab.id,
          clientMessageId: 'fixture-' + Math.random(),
          ...cmd,
        }) +
        ')',
    )
  // Hold the two provider replies until the split panes have both stopped.
  restartTurn = Promise.withResolvers()
  for (const tab of [a, b]) {
    await watch(tab.id)
    assert((await mutate(tab, { type: 'send', text: 'dual stream' })).ok)
    await until((t) => t.active)
    await wait(() => app.run(tab.wc, '!!document.querySelector(\'button[aria-label="Stop run"]\')'))
    for (const type of ['queue', 'queue-clear', 'queue', 'queue-remove', 'queue', 'queue-steer']) {
      assert(
        (await mutate(tab, { type, text: 'queued', clientMessageId: tab.id + '-q', queuedMessageId: tab.id + '-q' }))
          .ok,
      )
      await until((t) => t.queued?.length === (type === 'queue' ? 1 : 0))
    }
    await until((t) => t.active && t.transcript.includes('queued'))
    await wait(() => app.run(tab.wc, 'document.body.innerText.includes("queued")'))
  }
  const web = []
  for (let i = 0; i < 2; i++) {
    const url = 'http://127.0.0.1:' + server.address().port + '/heavy' + i
    await bench('addTab("' + url + '")')
    const wc = await wait(async () => (await snapshot()).find((t) => t.url === url)?.tabId)
    await wait(() => app.run(wc, 'document.readyState==="complete"'))
    await app.run(
      wc,
      'document.body.innerHTML="<article><h1>News</h1><p>Heavy web page</p></article>".repeat(5000);document.body.offsetHeight',
    )
    web.push(wc)
  }
  const gaps = []
  for (let i = 0; i < 5; i++)
    for (const pair of [
      [web[0], a],
      [web[1], b],
    ]) {
      const [away, tab] = pair
      await focus(away)
      await focus(tab.wc)
      gaps.push(
        await app.run(
          tab.wc,
          `new Promise(resolve=>requestAnimationFrame(()=>{
      const s=document.querySelector('[data-streaming-style-part="chat-scroll-container"]')
      resolve(s.scrollHeight-s.scrollTop-s.clientHeight)
    }))`,
        ),
      )
    }
  console.log('dual gaps', gaps)
  assert(gaps.every((gap) => gap === 0))
  await bench('splitActiveWithTabs([' + a.wc + '])')
  for (const tab of [a, b]) {
    await watch(tab.id)
    assert((await mutate(tab, { type: 'cancel' })).ok)
    assert.equal((await until((t) => !t.active)).states.at(-1), 'cancelled')
  }
  restartTurn.resolve()
  restartTurn = undefined
  console.log('split cancel passed')
  await focus(a.wc)
  const lift = await bench('beginTabTearOutForTest(' + a.wc + ')')
  assert(lift)
  await bench('commitTabTearOutForTest(' + JSON.stringify(lift.previewSessionId) + ',' + a.wc + ')')
  await wait(async () => !(await snapshot()).some((t) => t.tabId === a.wc))
  const other = await wait(
    async () => (await app.windows()).find((w) => !w[2] && decodeURIComponent(w[1]).includes(a.id))?.[0],
  )
  await watch(a.id)
  assert((await mutate({ ...a, wc: other }, { type: 'send', text: 'sent from torn tab' })).ok)
  await until((t) => t.transcript.includes('sent from torn tab') && !t.active)
  console.log('tearout send passed')
}

server.listen(0, '127.0.0.1', async () => {
  const timeout = setTimeout(() => {
    child?.kill('SIGKILL')
    process.exit(1)
  }, 270000)
  try {
    const env = { ...config(), NODE_OPTIONS: '--trace-warnings' }
    app = await openApp(env)
    await providers(env)
    await tabs()
    await exerciseSurfaces()
    await quit()
    const logs = fs.readFileSync(root + '/main.log', 'utf8')
    assert.equal(logs.match(/main:restore-initial-windows:used-update-restart/g)?.length, 4)
    assert.doesNotMatch(logs, /MaxListenersExceededWarning|The tab is no longer owned|failed to parse initial tab session snapshot/)
    console.log('PASS: providers, commands, reconnect, restart and activation')
  } catch (error) {
    console.error(error)
    process.exitCode = 1
  } finally {
    clearTimeout(timeout)
    await quit()
    server.close()
    process.exit(process.exitCode ?? 0)
  }
})

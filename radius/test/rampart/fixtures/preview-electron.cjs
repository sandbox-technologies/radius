/* eslint-disable @typescript-eslint/no-require-imports -- Isolated Electron runtime fixture. */
/* global require, process, setTimeout, clearTimeout */
const { app, BrowserWindow, webContents, nativeTheme, screen } = require('electron')
const assert = require('node:assert/strict')
const http = require('node:http')
const { join } = require('node:path')
const { writeFileSync, mkdtempSync, cpSync, renameSync } = require('node:fs')
const dir = process.env.RAMPART_TEST_DIR
const workerPath = process.env.RAMPART_TEST_WORKER_PATH || join(dir, 'model.cjs')
const stage = name => writeFileSync(join(dir, 'stage.json'), JSON.stringify({ name, at: new Date().toISOString() }))
stage('boot')
const { RampartPreviewService, RampartModelService, RADIUS_INVISIBLE_INK_REVEAL_MS } = require(join(dir, 'controller.cjs'))
app.setPath('userData', join(dir, 'profile'))
app.on('window-all-closed', () => {})
let server, window, service
let slowResponse, onSlowRequest
const result = { passed: false, electron: process.versions.electron, arch: process.arch, workerPath, modelDirectory: process.env.RAMPART_MODEL_DIR, cases: [] }
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
async function evaluate(target, code, world = 12346) {
  let timer
  try {
    return await Promise.race([
      target.executeJavaScriptInIsolatedWorld(world, [{ code }]),
      new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Fixture evaluation timed out')), 3000) }),
    ])
  } finally { clearTimeout(timer) }
}
async function until(check, label) {
  for (let n = 0; n < 200; n++) { if (await check()) return; await delay(25) }
  throw Error(`Timed out: ${label}`)
}
async function run() {
  stage('app-ready')
  app.setActivationPolicy('accessory')
  nativeTheme.themeSource = 'light'
  const fixtureHtml = `<!doctype html><meta charset="utf-8"><title>Owned Rampart fixture</title>
    <style>
      *{box-sizing:border-box}body{margin:0;background:#f4f6fa;color:#243147;font:15px/1.6 system-ui}
      aside{position:fixed;inset:0 auto 0 0;width:164px;padding:26px 20px;background:#e8edf5;border-right:1px solid #d9e1ec}
      aside h3{font-size:17px;letter-spacing:-.5px;margin:0 0 36px}aside p{font-size:13px;color:#68758a;margin:18px 0}
      aside p:first-of-type{color:#374aca;font-weight:600}main{margin-left:164px;padding:32px;max-width:840px}
      h1{font-size:28px;letter-spacing:-1px;line-height:1.2;margin:10px 0}h2{font-size:15px;margin:0 0 22px}
      .eyebrow{font-size:11px;letter-spacing:1.5px;color:#7b879b;text-transform:uppercase}
      .subtitle{color:#7b879b;font-size:13px;margin:0 0 26px}.card{background:white;padding:24px;border:1px solid #e0e5ed;border-radius:16px;margin-bottom:18px;box-shadow:0 5px 20px #27365304}
      .card p{margin:12px 0}.private{-webkit-text-fill-color:rgb(208,0,56);color:rgb(208,0,56)}
      label{display:block;color:#7b879b;font-size:12px;margin:18px 0 6px}input,select{font:inherit;width:100%;height:40px;border:1px solid #dce2eb;border-radius:8px;padding:6px 10px;background:#f9fafc;color:#52617b}
      .tag{display:inline-block;background:#e6f5ed;color:#398160;padding:3px 10px;border-radius:20px;font-size:11px}
    </style>
    <aside><h3>◉ orbit</h3><p>Overview</p><p>Customers</p><p>Projects</p><p>Settings</p></aside>
    <main><div class="eyebrow">Workspace / customers</div><h1>Customer overview</h1><p class="subtitle">Account details and the latest project update.</p>
    <section class="card"><h2>Contact information</h2><p id="customer">Customer: <b class="private">Elena Marquez</b></p><p id="email">Email: <span class="private">elena.marquez@example.net</span></p>
    <label for="field">Contact email</label><input id="field" value="fictional@example.net"><label for="dropdown">Account owner</label><select id="dropdown"><option>Elena Marquez</option></select></section>
    <section class="card"><span class="tag">On track</span><p id="public">Our engineering team shipped the new dashboard on Tuesday.</p><p id="new"></p></section></main>`

  server = http.createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html' })
    if (request.url.startsWith('/slow')) { slowResponse = response; onSlowRequest?.(); return }
    response.end(request.url.startsWith('/directional') ? `<!doctype html><meta charset="utf-8"><title>Directional hover fixture</title>
      <style>body{margin:0;background:white}#target{position:absolute;left:180px;top:200px;font:40px/1 monospace;color:#d00038}#neighbor{position:absolute;left:180px;top:410px;font:24px monospace;color:#d00038}</style>
      <a id="target" href="#activated">MMMMMMMMMM</a><p id="neighbor">NEIGHBOR</p>` : fixtureHtml)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}/`
  stage('creating-window')
  const display = process.env.CODEX_VIRTUAL_DISPLAY_ID ? screen.getAllDisplays().find(display => display.id === Number(process.env.CODEX_VIRTUAL_DISPLAY_ID)) : null
  if (process.env.CODEX_VIRTUAL_DISPLAY_ID) {
    assert(display, 'exact leased virtual display exists')
    assert.equal(display.bounds.x, Number(process.env.CODEX_VIRTUAL_DISPLAY_BOUNDS_X))
    assert.equal(display.bounds.y, Number(process.env.CODEX_VIRTUAL_DISPLAY_BOUNDS_Y))
    assert(display.displayFrequency >= 100, 'virtual display advertises 100 Hz')
    result.display = { id: display.id, bounds: display.bounds, scaleFactor: display.scaleFactor, refresh: display.displayFrequency }
  }
  window = new BrowserWindow({ ...(display ? {x:display.bounds.x+20,y:display.bounds.y+20} : {}), show: false, width: 1200, height: 800, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    browserTabSessionWindow: { version: 3, tabs: [{ id: 'one', url }, { id: 'two', url }], groups: [], activeTabId: 'one' },
    browserTabSessionOptions: { maxTabs: 2 } })
  if (display) {
    const bounds = window.getBounds()
    assert(bounds.x >= display.bounds.x && bounds.y >= display.bounds.y && bounds.x+bounds.width <= display.bounds.x+display.bounds.width && bounds.y+bounds.height <= display.bounds.y+display.bounds.height, 'window contained before first show')
  }
  // Exercise native tab viewports in a presented window, including in Tart.
  window.showInactive()
  await window.loadURL('data:text/html,<title>Owned preview host</title>')
  const [first, second] = window.getBrowserTabs()
  assert(window.setBrowserTabViewports([first, second].map((tab, index) => ({
    webContentsHandleId: tab.webContentsHandleId, bounds: { x: index * 800, y: 0, width: index ? 400 : 800, height: 760 }, visible: true,
  }))))
  // Retain normal visibility lifecycle handling when navigation puts the old
  // document in BFCache; disabling background throttling forces it visible.
  stage('window-created')
  const contents = webContents.fromId(first.webContentsHandleId)
  assert.equal(contents.id, first.webContents.id, 'shortcut handle resolves the actual native page')
  await until(() => !contents.isLoading() && !second.webContents.isLoading(), 'fixture load')
  stage('fixtures-loaded')
  // Hosted macOS runners can have Reduce Motion enabled. Pin the animated
  // path for the whole run; only the Reduced Motion case opts in below.
  const attachDebugger = () => { if (!contents.debugger.isAttached()) contents.debugger.attach('1.3') }
  const pinMotion = async () => {
    attachDebugger()
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
  }
  await pinMotion()
  const text = selector => evaluate(contents, `document.querySelector(${JSON.stringify(selector)})?.textContent`)
  const badge = () => evaluate(contents, 'document.querySelector("[data-radius-rampart]")?.shadowRoot.querySelector("[role=status]").textContent')
  const masked = selector => evaluate(contents, `Array.from(CSS.highlights).filter(([name]) => name.startsWith('radius-rampart-') && !name.includes('-reveal-')).flatMap(([,highlight]) => Array.from(highlight)).filter(range => document.querySelector(${JSON.stringify(selector)})?.contains(range.startContainer)).map(range => range.toString()).join('')`, 12345)
  const layout = () => evaluate(contents, `Array.from(document.querySelectorAll('main,aside,.card,p,input,select')).map(element => {
    const range = document.createRange(); range.selectNodeContents(element);
    return {tag:element.tagName, box:element.getBoundingClientRect().toJSON(), lines:Array.from(range.getClientRects(), rect => rect.toJSON())}
  })`)
  const capture = async name => {
    await evaluate(contents, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))')
    const viewport = await evaluate(contents, '({width:innerWidth,height:innerHeight})')
    // capturePage returns physical pixels on Retina displays; geometry and
    // crop assertions use CSS pixels. Normalize both controls and test frames.
    const image = (await contents.capturePage()).resize(viewport)
    writeFileSync(join(dir, name + '.png'), image.toPNG())
    return image
  }
  const redPixels = image => {
    const bytes = image.toBitmap(); let count = 0
    // The private probe is #d00038: blue exceeds green, including antialiasing
    // against white. Amber scan-state underlines are not private glyph pixels.
    for (let index = 0; index < bytes.length; index += 4) if (bytes[index + 2] > 130 && bytes[index + 1] < 80 && bytes[index] < 120 && bytes[index] > bytes[index + 1]) count++
    return count
  }
  const baseline = await layout()
  const publicRect = await evaluate(contents, `(() => { const r = document.querySelector('#public').getBoundingClientRect(); return { x: Math.floor(r.x), y: Math.floor(r.y), width: Math.ceil(r.width), height: Math.ceil(r.height) } })()`)
  const before = await capture('ink-before')
  assert(redPixels(before) > 100, 'pixel control contains actual colored private glyphs')
  assert.equal(await text('#customer'), 'Customer: Elena Marquez')
  service = new RampartPreviewService(new RampartModelService({ workerPath, modelDirectory: process.env.RAMPART_MODEL_DIR }))
  const firstScanStarted = Date.now()
  await service.toggle(contents)
  result.firstScan = { durationMs: Date.now() - firstScanStarted, status: await badge() }
  stage('first-toggle-finished')
  assert.match(await masked('#customer'), /Elena Marquez/)
  assert.match(await masked('#email'), /elena\.marquez@example\.net/)
  assert.equal(await masked('#public'), '')
  assert.equal(await text('#customer'), 'Customer: Elena Marquez', 'original DOM text remains untouched')
  assert.deepEqual(await layout(), baseline, 'masks preserve exact box and line geometry')
  assert.equal(await evaluate(second.webContents, 'document.querySelector("[data-radius-rampart]")'), null)
  assert.equal(await evaluate(contents, 'getComputedStyle(document.querySelector("#field")).webkitTextFillColor'), 'rgba(0, 0, 0, 0)')
  assert.equal(await evaluate(contents, 'document.querySelector("#dropdown").inert'), true)
  assert.equal(await evaluate(contents, 'getComputedStyle(document.querySelector("#dropdown")).visibility'), 'visible')
  const ready = await capture('ink-ready')
  assert.equal(redPixels(ready), 0, 'no private glyph pixels remain in the rendered fixture')
  assert.deepEqual(ready.crop(publicRect).toBitmap(), before.crop(publicRect).toBitmap(), 'public paragraph renders identically after classification')
  if (process.env.RAMPART_RECORD_DEMO) {
    for (let index = 0; index < 30; index++) {
      await capture(`ink-motion-${String(index).padStart(3, '0')}`)
      await delay(75)
    }
  }
  result.cases.push('real model particle masks; original DOM and line geometry retained; private glyph pixels absent; fields inert; other tab unchanged')
  // Replacing CharacterData with the identical value collapses existing live
  // Ranges in Chromium. The geometry cache must rebuild despite equal text.
  await evaluate(contents, `document.querySelector('#customer b').firstChild.data='Elena Marquez';undefined`)
  await until(async () => await masked('#customer') === 'Elena Marquez', 'same-value text reset remains concealed')
  const resetInk = await evaluate(contents, `(() => {
    const r=document.querySelector('#customer b').getBoundingClientRect();
    const canvas=document.querySelector('[data-radius-rampart]').shadowRoot.querySelector('canvas'),ratio=canvas.width/innerWidth;
    const pixels=canvas.getContext('2d').getImageData(Math.floor(r.x*ratio),Math.floor(r.y*ratio),Math.ceil(r.width*ratio),Math.ceil(r.height*ratio)).data;
    return pixels.some((value,index)=>index%4===3&&value>0);
  })()`)
  assert(resetInk, 'same-value CharacterData replacement retains particle geometry')

  const clickAt = (x, y) => {
    contents.sendInputEvent({ type: 'mouseMove', x, y })
    contents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
    contents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
  }
  const centerOf = selector => evaluate(contents, `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)} })()`)
  const namePoint = await centerOf('#customer b')
  const nameRect = await evaluate(contents, `(() => { const r=document.querySelector('#customer b').getBoundingClientRect();return {x:Math.floor(r.x),y:Math.floor(r.y),width:Math.ceil(r.width),height:Math.ceil(r.height)} })()`)
  const adoptedBefore = await evaluate(contents, 'document.adoptedStyleSheets.length')
  const redStrength = image => {
    const bytes = image.toBitmap(); let total = 0
    for (let index = 0; index < bytes.length; index += 4) total += Math.max(0, bytes[index + 2] - Math.max(bytes[index], bytes[index + 1]))
    return total
  }
  // Hold only the preview world's animation clock. Native input, rendering and
  // screenshot capture still run normally, but a slow CI screenshot cannot
  // accidentally sample the end of the fade instead of its middle.
  const holdPreviewClock = () => evaluate(contents, `(() => {
    const now = performance.now.bind(performance), raf = requestAnimationFrame;
    globalThis.previewFrameTime = now();
    Object.defineProperty(performance, 'now', { configurable: true, value: () => globalThis.previewFrameTime });
    globalThis.requestAnimationFrame = callback => raf(() => callback(performance.now()));
    globalThis.restorePreviewClock = () => {
      delete performance.now; globalThis.requestAnimationFrame = raf;
      delete globalThis.previewFrameTime; delete globalThis.restorePreviewClock;
    };
  })()`, 12345)
  const restorePreviewClock = () => evaluate(contents, 'globalThis.restorePreviewClock()', 12345)
  const advancePreviewClock = ms => evaluate(contents, `globalThis.previewFrameTime += ${ms}; new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))`, 12345)
  await holdPreviewClock()
  try {
    contents.sendInputEvent({ type: 'mouseMove', x: nameRect.x - 30, y: namePoint.y })
    contents.sendInputEvent({ type: 'mouseMove', x: nameRect.x + 2, y: namePoint.y })
    await until(async () => await evaluate(contents, 'document.querySelector("[data-radius-rampart]").shadowRoot.querySelector("canvas").dataset.revealing') === '1', 'particle departure starts')
    await advancePreviewClock(100)
    const middle = await capture('ink-reveal-middle')
    const middleStrength = redStrength(middle.crop(nameRect))
    const fullStrength = redStrength(before.crop(nameRect))
    assert(middleStrength > fullStrength * .01 && middleStrength < fullStrength * .95,
      `text fades in rather than popping on: ${middleStrength}/${fullStrength}`)
    assert.equal(await evaluate(contents, 'document.querySelector("[data-radius-rampart]").shadowRoot.querySelector("canvas").dataset.revealing'), '1', 'particle tail outlives normal 80ms control feedback')
    // Keep the same controlled clock through settlement. Releasing it before
    // these assertions can skip the hold on a slow screenshot and sample the
    // later re-conceal fade, which correctly owns another temporary sheet.
    await advancePreviewClock(RADIUS_INVISIBLE_INK_REVEAL_MS - 100)
    assert.equal(await evaluate(contents, 'document.querySelector("[data-radius-rampart]").shadowRoot.querySelector("canvas").dataset.revealing'), '0', 'native hover reveal settles')
    assert.equal(await masked('#customer'), '')
    assert.equal(await evaluate(contents, 'document.adoptedStyleSheets.length'), adoptedBefore, 'completed text fade releases its stylesheet')
    assert.match(await masked('#email'), /elena\.marquez@example\.net/, 'neighbor remains masked')
    assert.deepEqual(await layout(), baseline, 'revealing text preserves native line geometry')
    assert(redPixels(await capture('ink-revealed')) > 50, 'hovered detail really renders its original glyphs')
  } finally { await restorePreviewClock() }
  if (process.env.RAMPART_RECORD_DEMO) {
    for (let index = 0; index < 16; index++) { await capture(`ink-reveal-${String(index).padStart(3,'0')}`); await delay(20) }
  }
  const emailPoint = await centerOf('#email span')
  await evaluate(contents, `Array.from(document.querySelector('[data-radius-rampart]').shadowRoot.querySelectorAll('.mask')).find(path => path.isPointInFill(new DOMPoint(${emailPoint.x},${emailPoint.y}))).focus()`)
  contents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' })
  contents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' })
  await until(async () => await masked('#email') === '', 'keyboard reveal')
  result.cases.push('native hover and keyboard reveal individual details; rendered glyph fade and longer particle tail; neighboring coverage and DOM geometry preserved; temporary styles released')

  await evaluate(contents, 'document.querySelector("#new").textContent="Customer: Daniel Okafor. Email: daniel.okafor@example.net"')
  await until(async () => (await masked('#new')).includes('daniel.okafor'), 'dynamic coverage')
  await until(async () => (await badge()).includes('details covered'), 'dynamic classification')
  assert.equal(await masked('#public'), '')
  await service.toggle(contents)
  assert.equal(await text('#customer'), 'Customer: Elena Marquez')
  assert.match(await text('#new'), /Daniel Okafor/)
  assert.equal(await evaluate(contents, 'document.querySelector("#field").value'), 'fictional@example.net')
  assert.equal(await evaluate(contents, 'document.querySelector("#dropdown").inert'), false)
  assert.equal(await badge(), undefined)
  result.cases.push('live text reclassified; unchanged public blocks remain visible; original form values and interactivity preserved')

  await service.toggle(contents)
  clickAt(namePoint.x, namePoint.y)
  await until(async () => await evaluate(contents, 'document.adoptedStyleSheets.length') > adoptedBefore, 'interruptible text fade starts')
  await service.toggle(contents)
  assert.equal(await evaluate(contents, 'document.adoptedStyleSheets.length'), adoptedBefore, 'toggle-off interrupts the fade and removes its stylesheet immediately')
  assert.equal(await evaluate(contents, 'CSS.highlights.size', 12345), 0, 'toggle-off removes in-flight reveal highlights')
  // DOM cleanup precedes submission of the replacement compositor surface.
  // capturePage can still return the preceding submitted frame at this point.
  await until(async () => redPixels(await capture('ink-reveal-cancelled')) > 100, 'toggle-off restores rendered text during a reveal')
  result.cases.push('toggle-off during reveal immediately restores text and removes pending particle and glyph effects')

  let resolveInference
  let inferenceStarted = false
  const delayed = new Promise(resolve => { resolveInference = resolve })
  service = new RampartPreviewService({ classify: () => { inferenceStarted = true; return delayed }, stop() {} })
  const activating = service.toggle(contents)
  await until(() => inferenceStarted, 'pending inference')
  assert.equal(await masked('#customer'), 'Customer: Elena Marquez', 'pending text is covered without removing layout')
  await capture('ink-checking')
  await service.toggle(contents)
  resolveInference([{ spans: [{ start: 0, end: 10 }] }])
  await activating
  assert.equal(await text('#customer'), 'Customer: Elena Marquez')
  assert.equal(await badge(), undefined)
  result.cases.push('late inference cannot reapply after toggle off')

  let finishPending, pendingTexts
  service = new RampartPreviewService({ classify: texts => {
    pendingTexts = texts
    return new Promise(resolve => { finishPending = resolve })
  }, stop() {} })
  const pendingToggle = service.toggle(contents)
  await until(() => finishPending, 'pending reveal fixture')
  clickAt(namePoint.x, namePoint.y)
  await delay(100)
  assert.equal(await masked('#customer'), 'Customer: Elena Marquez', 'unchecked text cannot be revealed by hover or click')
  assert.equal(redPixels((await capture('pending-noninteractive')).crop(nameRect)), 0)
  assert.equal(await evaluate(contents, `document.querySelector('[data-radius-rampart]').shadowRoot.querySelectorAll('[aria-label="Reveal protected detail"]').length`), 0, 'unchecked details have no keyboard reveal affordance')
  assert.equal(await evaluate(contents, `document.querySelector('[data-radius-rampart]').shadowRoot.querySelectorAll('.mask').length`), 0, 'pending checks create no particle or hit-target surfaces')
  assert.equal(await evaluate(contents, `Number(document.querySelector('[data-radius-rampart]').shadowRoot.querySelector('canvas').dataset.particles)`), 0, 'pending loading has no dots')
  finishPending(pendingTexts.map(text => {
    const start = text.indexOf('Elena Marquez')
    return { spans: start < 0 ? [] : [{start,end:start+13}] }
  }))
  await pendingToggle
  await capture('pending-ready')
  assert.equal(await masked('#customer'), 'Elena Marquez', 'classification alone does not reveal under a stationary pointer')
  clickAt(namePoint.x, namePoint.y)
  await until(async () => await masked('#customer') === '', 'classified detail becomes revealable')
  await delay(500)
  assert(redPixels((await capture('pending-revealed')).crop(nameRect)) > 50)
  await service.toggle(contents)
  result.cases.push('pending text has no reveal action; hover and click stay covered until classification; classified detail reveals normally')

  service = new RampartPreviewService({ classify: async () => { throw Error('Owned test failure') }, stop() {} })
  await service.toggle(contents)
  assert.equal(await masked('#customer'), 'Customer: Elena Marquez')
  assert.match(await badge(), /Check unavailable/)
  await service.toggle(contents)
  assert.equal(await text('#customer'), 'Customer: Elena Marquez')
  result.cases.push('inference failure stays concealed; shortcut restores')

  service = new RampartPreviewService(new RampartModelService({ workerPath, modelDirectory: process.env.RAMPART_MODEL_DIR }))
  await service.toggle(contents)
  await contents.loadURL(url + '?new-document')
  assert.equal(await text('#customer'), 'Customer: Elena Marquez')
  assert.equal(await badge(), undefined)
  result.cases.push('navigation ends only that document preview')

  for (const cancel of [false, true]) {
    let calls = 0
    service = new RampartPreviewService({ classify: async texts => { calls++; return texts.map(() => ({ spans: [] })) }, stop() {} })
    const request = new Promise(resolve => { onSlowRequest = resolve })
    const navigation = contents.loadURL(url + 'slow?cancel=' + cancel)
    await request
    assert(contents.isLoadingMainFrame())
    const enabling = service.toggle(contents)
    const disabling = cancel ? service.toggle(contents) : Promise.resolve()
    await delay(20)
    slowResponse.end(fixtureHtml)
    await Promise.all([navigation, enabling, disabling])
    assert.equal(await badge(), undefined, 'queued injection must not survive navigation/cancellation')
    assert.equal(await evaluate(contents, 'getComputedStyle(document.querySelector("#customer")).visibility'), 'visible')
    assert.equal(calls, 0, 'cancelled preview must not classify the new document')
    service.stop()
  }
  result.cases.push('toggle during navigation and cancellation do not conceal the next document')

  service = new RampartPreviewService(new RampartModelService({ workerPath, modelDirectory: process.env.RAMPART_MODEL_DIR }))
  await evaluate(contents, `globalThis.animation = setInterval(() => {
    const node = document.querySelector('#public'); node.style.transform = 'translateX(' + Math.random() + 'px)';
  }, 5); undefined`)
  await service.toggle(contents)
  await until(async () => (await masked('#customer')).includes('Elena Marquez') && (await badge()).includes('details covered'), 'real inference during animation')
  await evaluate(contents, 'clearInterval(globalThis.animation)')
  assert.equal(await evaluate(contents, 'getComputedStyle(document.querySelector("#customer")).visibility'), 'visible')
  result.cases.push('real model completes while style animation is running')

  await evaluate(contents, 'globalThis.cachedRow = document.querySelector("#customer"); globalThis.cachedRow.remove()')
  await until(async () => await evaluate(contents, 'globalThis.cachedRow.textContent === "Customer: Elena Marquez"'), 'detached row restoration')
  await evaluate(contents, 'document.body.append(globalThis.cachedRow)')
  await until(async () => (await masked('#customer')).includes('Elena Marquez') && (await badge()).includes('details covered'), 'reinserted row classification')
  await service.toggle(contents)
  assert.equal(await text('#customer'), 'Customer: Elena Marquez')
  result.cases.push('cached row retains original DOM through removal, reinsertion, and disabling')

  // Reproduce GitHub's layered search input and a blank comment editor with
  // the real classifier. ARIA-hidden mirror text is still visually sensitive.
  await contents.loadURL(url + '?field-policy')
  await evaluate(contents, `document.body.innerHTML='<style>body{padding:40px;background:white;font:24px system-ui}.search{position:relative;height:40px;width:440px}.mirror{position:absolute;inset:0;color:#d00038}.search input{position:absolute;inset:0;background:transparent;color:transparent;width:440px}textarea{display:block;width:440px;height:100px}</style><div class="search"><div id="mirror" class="mirror" aria-hidden="true"><span>is:issue </span><b>state:open</b></div><input id="query" value="is:issue state:open"></div><textarea id="empty" placeholder="Add a comment"></textarea><div id="editor" contenteditable></div>';undefined`)
  service = new RampartPreviewService(new RampartModelService({workerPath,modelDirectory:process.env.RAMPART_MODEL_DIR}))
  await service.toggle(contents)
  await until(async () => !/Checking/.test(await badge()), 'public form check')
  assert.equal(await masked('#mirror'), '')
  assert.equal(await evaluate(contents, 'document.querySelector("#query").inert || document.querySelector("#empty").inert || document.querySelector("#editor").inert'), false)
  assert.equal(await evaluate(contents, `document.querySelector('[data-radius-rampart]').shadowRoot.querySelectorAll('.mask').length`), 0)
  assert(redPixels(await capture('public-search-empty-comment')) > 50, 'public query glyphs remain visibly readable without particles')
  await evaluate(contents, `document.querySelector('#query').value='fictional@example.net';document.querySelector('#mirror').textContent='fictional@example.net';document.querySelector('#query').dispatchEvent(new Event('input',{bubbles:true}));undefined`)
  await until(async () => !/Checking/.test(await badge()) && await masked('#mirror') === 'fictional@example.net', 'sensitive mirror and value check')
  assert.equal(await evaluate(contents, 'document.querySelector("#query").inert'), true)
  assert.equal(redPixels(await capture('sensitive-search-mirror')), 0, 'the visible mirror glyphs are suppressed, not just the transparent input')
  assert.equal(await evaluate(contents, 'document.querySelector("#empty").inert'), false)
  await evaluate(contents, `document.querySelector('#query').value='';document.querySelector('#mirror').textContent='';undefined`)
  await until(async () => !(await evaluate(contents, 'document.querySelector("#query").inert')), 'clearing a classified field removes its mask')
  await service.toggle(contents)
  result.cases.push('real model leaves public search and empty comment editable and dot-free; sensitive input and aria-hidden mirror both concealed; clearing restores control')

  // Geometry and motion use a deterministic full-cover model so failures are
  // renderer regressions, independent of changes to model classification.
  await contents.loadURL(url + '?geometry')
  await evaluate(contents, `document.body.innerHTML = '<style>body{padding:40px;min-height:2000px;background:white}#clip{width:180px;height:32px;overflow:hidden}#moving{width:max-content;white-space:nowrap;line-height:32px;margin:0;font-size:20px;color:rgb(208,0,56);-webkit-text-fill-color:rgb(208,0,56)}input{width:200px;display:block;margin-top:20px}</style><div id="clip"><p id="moving">Fictional private content extending beyond its container</p></div><input id="retained" inert="site-owned" value="untouched"><input id="ordinary" value="untouched">'; undefined`)
  let geometryCalls = 0
  service = new RampartPreviewService({ classify: async texts => { geometryCalls++; return texts.map(text => ({ spans: [{ start: 0, end: text.length }] })) }, stop() {} })
  await service.toggle(contents)
  const pointCovered = (x, y) => evaluate(contents, `document.querySelector('[data-radius-rampart]').shadowRoot.querySelector('.coverage').isPointInFill(new DOMPoint(${x},${y}))`)
  const movingRect = () => evaluate(contents, `(() => { const range = document.createRange(); range.selectNodeContents(document.querySelector('#moving')); return range.getBoundingClientRect().toJSON() })()`)
  let r = await movingRect()
  assert.equal(await pointCovered(r.left + 8, r.top + r.height / 2), true)
  assert.equal(await pointCovered(230, r.top + r.height / 2), false, 'mask clips at the scroll-container edge')
  const geometryBaseline = await capture('geometry-baseline')
  assert.equal(redPixels(geometryBaseline), 0)
  const clippedCloud = await evaluate(contents, `(() => {
    const canvas=document.querySelector('[data-radius-rampart]').shadowRoot.querySelector('canvas'),ratio=canvas.width/innerWidth;
    const r=document.querySelector('#clip').getBoundingClientRect(),left=Math.floor(r.left)-12,top=Math.floor(r.top)-12;
    const width=Math.round((r.width+24)*ratio),height=Math.round((r.height+24)*ratio);
    const pixels=canvas.getContext('2d').getImageData(left*ratio,top*ratio,width,height).data;
    let inside=0,outside=0;
    for(let i=3;i<pixels.length;i+=4){
      const x=left+(Math.floor(i/4)%width+.5)/ratio,y=top+(Math.floor(Math.floor(i/4)/width)+.5)/ratio;
      if(x>=r.left&&x<r.right&&y>=r.top&&y<r.bottom)inside+=pixels[i];
      else if(x<r.left-.5||x>r.right+.5||y<r.top-.5||y>r.bottom+.5)outside+=pixels[i];
    }
    return {inside,outside};
  })()`)
  assert(clippedCloud.inside > 100, 'clipping control contains rendered particles')
  assert.equal(clippedCloud.outside, 0, 'soft cloud pixels stay inside the actual overflow container')
  await evaluate(contents, 'document.querySelector("#clip").scrollLeft = 90')
  await until(async () => (await movingRect()).left < 0, 'nested scroll')
  await capture('geometry-scroll')
  assert.equal(await pointCovered(48, r.top + r.height / 2), true)
  assert.equal(await pointCovered(32, r.top + r.height / 2), false, 'nested scroll does not draw outside the clip')
  await evaluate(contents, 'document.querySelector("#clip").style.transform="translateY(90px)"')
  await until(async () => { r = await movingRect(); return await pointCovered(48, r.top + r.height / 2) }, 'mask follows transform')
  await evaluate(contents, 'window.scrollTo(0,60)')
  await until(async () => { r = await movingRect(); return await pointCovered(48, r.top + r.height / 2) }, 'mask follows document scroll')
  assert.equal(geometryCalls, 1, 'scroll and style changes do not reclassify text')
  assert(window.setBrowserTabViewports([{ webContentsHandleId: first.webContentsHandleId, bounds: { x: 0, y: 0, width: 680, height: 760 }, visible: true }]))
  await until(async () => await evaluate(contents, 'innerWidth === 680'), 'native viewport resize')
  await capture('geometry-resize')
  r = await movingRect()
  assert.equal(await pointCovered(48, r.top + r.height / 2), true, 'mask survives native viewport resize')
  await evaluate(contents, `globalThis.movement = document.querySelector('#clip').animate([{transform:'translateY(90px)'},{transform:'translateY(190px)'}], {duration:160,fill:'forwards'}); undefined`)
  await evaluate(contents, 'globalThis.movement.finished.then(() => undefined)')
  await capture('geometry-animation')
  r = await movingRect()
  assert.equal(await pointCovered(48, r.top + r.height / 2), true, 'Web Animations without mutations move the mask')
  assert.equal(await pointCovered(48, r.top + r.height / 2 - 100), false, 'completed animation does not leave a stale mask rectangle')
  // Selection styles must not paint the hidden glyphs over the custom highlight.
  await evaluate(contents, 'getSelection().selectAllChildren(document.querySelector("#moving"))')
  assert.equal(redPixels(await capture('geometry-selected')), 0)
  result.cases.push('clipped ranges follow nested/document scroll, transforms and native viewport resize; selection does not expose colored glyphs')

  attachDebugger()
  try {
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-color-scheme', value: 'dark' }] })
    const inkState = () => evaluate(contents, `(() => { const root = document.querySelector('[data-radius-rampart]').shadowRoot; const ink = root.querySelector('canvas'); return {motion:ink.dataset.motion,particles:Number(ink.dataset.particles),source:ink.dataset.source,license:ink.dataset.license,color:getComputedStyle(root.host).getPropertyValue('--particle-color'),pixels:ink.toDataURL()} })()`)
    await until(async () => (await inkState()).motion === 'still', 'Reduced Motion')
    const reduced = await inkState()
    assert.equal(reduced.color.trim(), '#f5f5f5')
    assert(reduced.particles > 0 && reduced.particles <= 5600)
    assert.match(reduced.source, /^pablogdcr\/textfx@3856689/)
    assert.match(reduced.license, /Copyright \(c\) 2026 Pablo Giraud-Carrier/)
    await delay(100)
    assert((await inkState()).pixels === reduced.pixels, 'Reduced Motion stops rendered particle movement')
    const fieldPoint = await centerOf('#ordinary')
    await contents.debugger.sendCommand('Input.dispatchTouchEvent', {type:'touchStart',touchPoints:[{x:fieldPoint.x,y:fieldPoint.y}]})
    await contents.debugger.sendCommand('Input.dispatchTouchEvent', {type:'touchEnd',touchPoints:[]})
    await until(async () => !(await evaluate(contents, 'document.querySelector("#ordinary").inert')), 'native touch reveals and restores field interactivity')
    assert.equal(await evaluate(contents, 'document.querySelector("#ordinary").value'), 'untouched')
    assert.equal(await evaluate(contents, 'document.querySelector("#retained").getAttribute("inert")'), '', 'another field remains concealed')
    await delay(5100)
    // Re-cover runs on the renderer's animation frame, independently of this
    // main-process timer. Loaded CI runners can deliver that frame after 5.1s.
    // Keep the reading interval, then bound the wait for the actual transition.
    await until(async () => await evaluate(contents, 'document.querySelector("#ordinary").inert'), 'Reduced Motion re-covers the field after the reading interval')
    assert.equal(await evaluate(contents, 'getComputedStyle(document.querySelector("#ordinary")).webkitTextFillColor'), 'rgba(0, 0, 0, 0)')
    assert.equal(await evaluate(contents, 'document.querySelector("[data-radius-rampart]").shadowRoot.querySelector("canvas").dataset.returning'), '0', 'Reduced Motion has no animated return')
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
    await until(async () => (await inkState()).motion === 'animated', 'ambient particles resume')
    const animated = await inkState()
    await delay(100)
    assert((await inkState()).pixels !== animated.pixels, 'Pablo particle drift changes the rendered canvas')
  } finally { await pinMotion() }
  await service.toggle(contents)
  assert.equal(await evaluate(contents, 'document.querySelector("#retained").getAttribute("inert")'), 'site-owned')
  assert.equal(await evaluate(contents, 'document.querySelector("#ordinary").hasAttribute("inert")'), false)
  assert.equal(await evaluate(contents, 'CSS.highlights.size', 12345), 0)
  assert.equal(await badge(), undefined)
  result.cases.push('Reduced Motion stops drift and re-covers after five seconds without a fade; native touch reveals a classified field without changing its value; source attribution and dark palette survive serialization; toggle restores prior field interactivity')

  // Same target approached from different edges: verify actual canvas movement
  // and glyph opacity, not just a reported direction vector or a fired event.
  await contents.loadURL(url + 'directional')
  service = new RampartPreviewService({ classify: async texts => texts.map(text => ({spans:[{start:0,end:text.length}]})), stop() {} })
  const directionCases = [
    {name:'left', from:{x:130,y:220}, to:{x:184,y:220}, axis:'x', sign:1, glyph:true},
    {name:'right', from:{x:470,y:220}, to:{x:416,y:220}, axis:'x', sign:-1, glyph:true},
    {name:'above', from:{x:300,y:150}, to:{x:300,y:204}, axis:'y', sign:1},
    {name:'below', from:{x:300,y:290}, to:{x:300,y:236}, axis:'y', sign:-1},
    {name:'diagonal', from:{x:140,y:160}, to:{x:184,y:204}, axis:'y', sign:1},
  ]
  const movePointer = async point => {
    // Wait for actual event delivery so Chromium cannot coalesce the approach
    // with the entry while a translated renderer is busy sampling pixels.
    await evaluate(contents, `globalThis.fixturePointerMove = new Promise(resolve => {
      const moved = event => {
        if (event.clientX !== ${point.x} || event.clientY !== ${point.y}) return;
        window.removeEventListener('pointermove', moved, true); resolve();
      };
      window.addEventListener('pointermove', moved, true);
    }); undefined`)
    contents.sendInputEvent({type:'mouseMove', ...point})
    await evaluate(contents, 'globalThis.fixturePointerMove.then(() => { delete globalThis.fixturePointerMove })')
  }
  for (const direction of directionCases) {
    contents.sendInputEvent({type:'mouseMove', ...direction.from})
    await service.toggle(contents)
    await delay(100)
    if (direction.name === 'left') {
      const cloudEdge = await evaluate(contents, `(() => {
        const canvas=document.querySelector('[data-radius-rampart]').shadowRoot.querySelector('canvas'),ratio=canvas.width/innerWidth;
        const range=document.createRange();range.selectNodeContents(document.querySelector('#target'));
        const r=range.getBoundingClientRect(),x=Math.ceil(r.left+r.width*.15),width=Math.floor(r.width*.7);
        const density=y=>{
          const pixels=canvas.getContext('2d').getImageData(x*ratio,Math.floor(y)*ratio,width*ratio,4*ratio).data;
          let alpha=0;for(let i=3;i<pixels.length;i+=4)alpha+=pixels[i];
          return alpha/(pixels.length/4);
        };
        return {center:density(r.top+r.height/2-2),fringe:density(r.top-6),outside:density(r.top-24)};
      })()`)
      assert(cloudEdge.fringe > .1, 'ambient particles extend beyond the old rectangular glyph cutout')
      assert(cloudEdge.center > cloudEdge.fringe * 1.4, 'particle density thins toward the cloud fringe: '+JSON.stringify(cloudEdge))
      assert(cloudEdge.outside < cloudEdge.fringe * .1, 'the outer cloud fades away: '+JSON.stringify(cloudEdge))
      result.cases.push('rendered cloud extends beyond glyph bounds with tapering density; actual overflow clips particle pixels')
    }
    // Supply a fresh approach sample after the mask has installed its listener.
    // This exercises pointer history, including oblique entry, rather than only
    // the first-observed-event edge fallback.
    const sample = () => evaluate(contents, `(() => {
      const canvas=document.querySelector('[data-radius-rampart]').shadowRoot.querySelector('canvas'),ratio=canvas.width/innerWidth;
      const box={x:100,y:130,width:420,height:200},pixels=canvas.getContext('2d').getImageData(box.x*ratio,box.y*ratio,box.width*ratio,box.height*ratio).data;
      let mass=0,x=0,y=0;const width=Math.round(box.width*ratio);
      for(let i=3;i<pixels.length;i+=4){const a=pixels[i];mass+=a;x+=(Math.floor(i/4)%width/ratio+box.x)*a;y+=(Math.floor(Math.floor(i/4)/width)/ratio+box.y)*a}
      const fades=[...CSS.highlights].filter(([id])=>id.includes('-reveal-')).flatMap(([id,highlight])=>[...highlight].map(range=>({x:range.getBoundingClientRect().x,color:getComputedStyle(range.startContainer.parentElement,'::highlight('+id+')').color})));
      return {x:x/mass,y:y/mass,mass,fades,remaining:canvas.dataset.revealing,href:location.href};
    })()`,12345)
    await holdPreviewClock()
    try {
      await movePointer({x:direction.from.x+1, y:direction.from.y})
      const beforeHover = await sample()
      contents.sendInputEvent({type:'mouseMove', ...direction.to})
      await until(async () => (await sample()).remaining === '1', direction.name + ' hover starts without a click')
      // Sample glyph ordering early, but transport nearer the middle of the
      // departure. Early centroid shifts include random particle loss as the
      // wave crosses the wider cloud and can outweigh its initial displacement.
      await advancePreviewClock(direction.glyph ? 120 : 200)
      const duringHover = await sample()
      // Horizontal wave timing temporarily weights the un-revealed far end. A
      // vertical approach on this single text line isolates particle transport.
      if (!direction.glyph) assert((duringHover[direction.axis]-beforeHover[direction.axis])*direction.sign > 2, JSON.stringify({direction:direction.name,beforeHover,duringHover}))
      if (direction.glyph) {
        const opacity = color => {
          const match=color.match(/(?:rgba|color\([^ ]+)\([^)]*,\s*([.\d]+)\)|\/\s*([.\d]+)\)/)
          if (color.startsWith('rgba(')) return Number(color.slice(color.lastIndexOf(',')+1,-1))
          return match ? Number(match[1]??match[2]) : 1
        }
        const ordered=duringHover.fades.sort((a,b)=>a.x-b.x)
        assert(ordered.length>=2,'hover produces glyph opacity bands')
        const first=opacity(ordered[0].color),last=opacity(ordered.at(-1).color)
        assert((first-last)*direction.sign>.15, JSON.stringify({direction:direction.name,first,last,ordered}))
      }
      assert.equal(duringHover.href, url+'directional','hover never follows the protected link')
      assert.match(await masked('#neighbor'), /NEIGHBOR/, 'hover preserves neighboring coverage')
    } finally { await restorePreviewClock() }
    await until(async () => (await sample()).remaining === '0', direction.name + ' departure settles')
    assert.equal(await masked('#target'),'')
    await service.toggle(contents)
    assert.equal(await evaluate(contents,'document.adoptedStyleSheets.length'),0)
  }
  result.cases.push('native hover reveals without clicks; left/right glyph waves reverse; vertical and diagonal particle transport follows pointer approach; protected links are not activated')

  // Match the complete supplied Messages cycle using actual rendered glyphs:
  // readable until five seconds, an accelerating three-second crossfade, then
  // opaque coverage again even with the pointer left over the same detail.
  const targetRect = {x:180,y:200,width:242,height:42}
  const controlStrength = redStrength((await capture('cycle-control')).crop(targetRect))
  const timeline = []
  const startCycle = async () => {
    // A fading cycle already reports "1 revealed". Wait for both native moves
    // to arrive before advancing the held clock, so a busy renderer cannot
    // coalesce the exit or let the old badge stand in for a fresh reveal.
    await movePointer({x:130,y:220})
    await movePointer({x:184,y:220})
    await until(async () => (await badge()).includes('1 revealed'), 'temporary hover reveal begins')
  }
  await service.toggle(contents)
  await holdPreviewClock()
  try {
    await startCycle()
    let elapsed = 0
    for (const [ms,expected] of [[600,1],[4800,1],[6000,.89],[6500,.75],[7200,.46],[8150,0]]) {
      await advancePreviewClock(ms - elapsed)
      elapsed = ms
      const image = await capture('cycle-'+ms), strength = redStrength(image.crop(targetRect))/controlStrength
      timeline.push({ms,strength})
      assert(Math.abs(strength-expected)<.11, `Messages hold/fade timing at ${ms}ms: ${strength} vs ${expected}`)
    }
    assert.equal(await masked('#target'),'MMMMMMMMMM','re-cover happens while the pointer stays still')
    assert.equal(await evaluate(contents,'document.adoptedStyleSheets.length'),0,'completed return releases the fade stylesheet')
    assert.equal(redPixels((await capture('cycle-covered')).crop(targetRect)),0,'the returned cloud conceals actual glyph pixels')
    result.cycleTimeline = timeline

    // Re-entering during the return reverses from the current opacity. The old
    // deadline cannot conceal the new reveal, and replacement content stays safe.
    await startCycle()
    await advancePreviewClock(6600)
    const fadingStrength = redStrength((await capture('cycle-reentry-before')).crop(targetRect))/controlStrength
    await startCycle()
    const retargetStrength = redStrength((await capture('cycle-reentry-after')).crop(targetRect))/controlStrength
    assert(retargetStrength>=fadingStrength-.08,'re-entry never snaps readable text back to transparent')
    await advancePreviewClock(1800)
    assert(redStrength((await capture('cycle-old-deadline')).crop(targetRect))/controlStrength>.95,'the previous deadline cannot cancel a fresh hover')
    await evaluate(contents,'document.querySelector("#target").style.transform="translateY(1600px)"')
    await capture('cycle-offscreen')
    await evaluate(contents,'document.querySelector("#target").style.transform=""')
    await capture('cycle-back')
    assert.equal(await masked('#target'),'MMMMMMMMMM','leaving the viewport cannot strand an indefinitely revealed detail')
    await service.toggle(contents)
    assert.equal(await evaluate(contents,'CSS.highlights.size',12345),0)
    assert.equal(await evaluate(contents,'document.adoptedStyleSheets.length'),0)
  } finally { await restorePreviewClock() }
  result.cases.push('rendered five-second hold and three-second quadratic return; stationary hover does not retrigger; fading re-entry reverses without a flash; stale deadlines and offscreen cleanup preserve coverage')

  // Exercise real top-layer compositing and native input, including a dialog
  // opened after the overlay and modal order that differs from DOM order.
  const dialogHtml = `<style>body{margin:0;padding:24px;background:white;font:20px system-ui}.secret{color:#d00038}dialog{width:460px;padding:24px;background:white;transform:translateX(8px);overflow:hidden}input{width:220px;font:20px system-ui}</style>
    <p id="outside" class="secret">Secret outside</p>
    <dialog id="second"><p id="secondSecret" class="secret">Secret second</p><input id="secondField" value="Secret field"><button>Close second</button></dialog>
    <dialog id="first"><p id="firstSecret" class="secret">Secret first</p><p id="firstAgain" class="secret">Secret remaining</p><input id="firstField" value="Secret field"><button>Close first</button></dialog>`
  const hitMask = selector => evaluate(contents, `(() => {
    const node=document.querySelector(${JSON.stringify(selector)}),range=document.createRange();range.selectNodeContents(node);
    const r=node.matches('input')?node.getBoundingClientRect():range.getBoundingClientRect(),root=document.querySelector('[data-radius-rampart]')?.shadowRoot;
    return root?.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.classList.contains('mask') ?? false;
  })()`)
  const keyPress = keyCode => {
    contents.sendInputEvent({type:'keyDown',keyCode})
    contents.sendInputEvent({type:'keyUp',keyCode})
  }
  for (const alreadyOpen of [true, false]) {
    await contents.loadURL(url + '?dialogs=' + alreadyOpen)
    await evaluate(contents, `document.body.innerHTML=${JSON.stringify(dialogHtml)};undefined`)
    if (alreadyOpen) await evaluate(contents, 'document.querySelector("#first").showModal()')
    service = new RampartPreviewService({ classify: async texts => texts.map(text => ({spans:text.startsWith('Secret')?[{start:0,end:text.length}]:[]})), stop() {} })
    await service.toggle(contents)
    if (!alreadyOpen) await evaluate(contents, 'document.querySelector("#first").showModal()')
    await until(() => hitMask('#firstField'), 'modal masks receive input ' + alreadyOpen)
    assert.equal(await hitMask('#outside'),false,'background reveal targets remain blocked by the modal')
    await delay(100) // Capture after the shared 80 ms materialization.
    const covered = await capture('dialog-covered-' + alreadyOpen)
    assert.equal(redPixels(covered), 0, 'modal private glyphs remain hidden')
    const dialogRect = await evaluate(contents, `(() => {const r=document.querySelector('#first').getBoundingClientRect();return{x:Math.floor(r.x),y:Math.floor(r.y),width:Math.ceil(r.width),height:Math.ceil(r.height)}})()`)
    await evaluate(contents, `document.querySelector('[data-radius-rampart]').shadowRoot.querySelector('canvas').style.visibility='hidden'`)
    const withoutInk = await capture('dialog-without-ink-' + alreadyOpen)
    assert(!covered.crop(dialogRect).toBitmap().equals(withoutInk.crop(dialogRect).toBitmap()), 'particles actually composite above the modal, even with transform and overflow clipping')
    await evaluate(contents, `document.querySelector('[data-radius-rampart]').shadowRoot.querySelector('canvas').style.visibility=''`)
    const fieldPoint = await centerOf('#firstField')
    attachDebugger()
    try {
      await contents.debugger.sendCommand('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[fieldPoint]})
      await contents.debugger.sendCommand('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
    } finally { await pinMotion() }
    await until(async () => !(await evaluate(contents,'document.querySelector("#firstField").inert')), 'touch reveals modal field')
    await until(async () => !/Checking/.test(await badge()), 'newly visible modal text finishes classification')
    const focused = await evaluate(contents, `(() => {
      const r=document.querySelector('#firstSecret').getBoundingClientRect(),root=document.querySelector('[data-radius-rampart]').shadowRoot;
      const mask=root.elementFromPoint(r.x+4,r.y+r.height/2);mask.focus();return root.activeElement===mask;
    })()`)
    assert(focused, 'modal reveal mask accepts keyboard focus')
    keyPress('Enter')
    await until(async () => await masked('#firstSecret') === '', 'keyboard reveals modal text')
    await delay(500)
    assert(redPixels(await capture('dialog-keyboard-' + alreadyOpen)) > 50, 'keyboard reveal renders modal glyphs')
    await evaluate(contents,'document.querySelector("#second").showModal()')
    await until(() => hitMask('#secondField'), 'overlay follows newest modal instead of last in DOM order')
    const secondPoint = await centerOf('#secondField')
    // No preceding move: this must exercise direct click, not global hover.
    contents.sendInputEvent({type:'mouseDown',...secondPoint,button:'left',clickCount:1})
    contents.sendInputEvent({type:'mouseUp',...secondPoint,button:'left',clickCount:1})
    await until(async () => !(await evaluate(contents,'document.querySelector("#secondField").inert')), 'direct click reveals top modal field')
    keyPress('Escape')
    await until(async () => !(await evaluate(contents,'document.querySelector("#second").open')), 'manual overlay does not consume modal Escape')
    await until(() => hitMask('#firstAgain'), 'overlay returns to previous modal after closing the top one')
    await evaluate(contents,'document.querySelector("#first").remove()')
    await until(() => hitMask('#outside'), 'removing the modal restores the page overlay')
    assert.equal(await masked('#outside'),'Secret outside')
    await service.toggle(contents)
    assert.equal(await evaluate(contents,'document.querySelector("[data-radius-rampart]")'),null)
    assert.equal(await evaluate(contents,'document.querySelector("#secondField").inert'),false)
    assert.equal(await evaluate(contents,'CSS.highlights.size',12345),0)
  }
  await contents.loadURL(url + '?preexisting-dialog-stack')
  // The preceding case clicked this field's screen coordinates. Keep that
  // pointer clear so native movement during layout cannot reveal the new
  // field before this test checks which modal owns its mask.
  await movePointer({x:20,y:20})
  await evaluate(contents, `document.body.innerHTML=${JSON.stringify(dialogHtml)};document.querySelector('#first').showModal();document.querySelector('#second').showModal();undefined`)
  const stackState = () => evaluate(contents, `(() => {
    const host=document.querySelector('[data-radius-rampart]'), node=document.querySelector('#secondField'), r=node.getBoundingClientRect();
    return { focused:document.activeElement?.id, parent:host?.parentElement?.id, inert:node.inert, modal:node.closest('dialog').matches(':modal'), hit:host?.shadowRoot.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.outerHTML?.slice(0,100) };
  })()`)
  await service.toggle(contents)
  try { await until(() => hitMask('#secondField'), 'already-open stack uses the blocking modal, not DOM order') }
  catch (error) { result.stackAfter = await stackState(); throw error }
  assert.equal(await hitMask('#firstField'),false)
  await service.toggle(contents)
  result.cases.push('modal particle compositing and touch/click/keyboard reveal before and after enabling; stacked modal order, Escape, removal, and cleanup')

  // Regression for a real PR/article page: hundreds of blocks, hidden markup,
  // indentation, an oversized paragraph, and live updates during inference.
  await contents.loadURL(url + '?large-live-page-shape')
  service.stop()
  const localModel = new RampartModelService({ workerPath, modelDirectory: process.env.RAMPART_MODEL_DIR })
  let liveBatches = 0
  service = new RampartPreviewService({
    async classify(texts) {
      liveBatches++
      assert(texts.length <= 24)
      if (liveBatches <= 3) await evaluate(contents, `document.querySelector('#clock').textContent='Live update ${liveBatches}';undefined`)
      return localModel.classify(texts)
    },
    stop() { localModel.stop() },
  })
  const responsiveWidth = await evaluate(contents, 'innerWidth')
  const liveHtml = `<style>#responsive{display:none}@media(min-width:${responsiveWidth+20}px){#responsive{display:block}}body{margin:20px;font:16px system-ui}.hidden{display:none}</style>
    <p id="responsive">Contact: responsive@example.net</p><p id="live-name">Customer: Elena Marquez</p><p id="live-email">Email: elena.marquez@example.net</p><p id="clock">Live update</p>
    <div class="hidden">${'<p>Hidden content</p>'.repeat(250)}</div>
    ${'<div> \n </div>'.repeat(2100)}
    ${Array.from({length:180}, (_,i) => `<p class="public">Engineering update ${i}: the dashboard is ready.</p>`).join('')}
    <p id="long">${'The engineering team shipped the dashboard. '.repeat(350)}Contact: <b id="tail">tail@example.net</b></p>`
  await evaluate(contents, `document.body.innerHTML=${JSON.stringify(liveHtml)};undefined`)
  await service.toggle(contents)
  for (let attempt=0; attempt<600; attempt++) {
    if (!/Checking/.test(await badge())) break
    await delay(50)
  }
  assert.match(await badge(), /details covered/)
  assert.doesNotMatch(await badge(), /Checking|unavailable|exceeds/)
  assert.match(await masked('#live-name'), /Elena Marquez/)
  assert.match(await masked('#live-email'), /elena.marquez@example.net/)
  assert.match(await masked('#tail'), /tail@example.net/)
  assert.equal(await masked('.public'), '')
  assert(liveBatches > 1)
  result.livePageShape = { batches: liveBatches, status: await badge() }
  await capture('large-page-ready')
  assert.equal(await masked('#responsive'), '')
  const beforeResponsiveBatch = liveBatches
  assert(window.setBrowserTabViewports([{webContentsHandleId:first.webContentsHandleId,bounds:{x:0,y:0,width:responsiveWidth+40,height:760},visible:true}]))
  await until(async () => (await masked('#responsive')).includes('responsive@example.net'), 'media-query reveal is covered on resize')
  await until(async () => !/Checking/.test(await badge()), 'responsive text is classified')
  assert(liveBatches > beforeResponsiveBatch, 'newly visible text reached the real model')
  assert.match(await masked('#responsive'), /responsive@example\.net/)
  assert.match(await badge(), /details covered/)
  await service.toggle(contents)
  result.cases.push('real model drains a large changing page with hidden markup, 2100 blank nodes, 180 public rows, and a private long-paragraph tail')

  const corrupt = mkdtempSync(join(dir, 'corrupt-model-'))
  cpSync(process.env.RAMPART_MODEL_DIR, corrupt, { recursive: true })
  writeFileSync(join(corrupt, 'vocab.txt'), 'corrupt fixture vocabulary')
  const badModel = new RampartModelService({ workerPath, modelDirectory: corrupt })
  try { await assert.rejects(badModel.classify(['Customer: Elena Marquez']), /Model unavailable/) }
  finally { badModel.stop() }
  const missingModel = new RampartModelService({ workerPath, modelDirectory: join(dir, 'missing-model') })
  try { await assert.rejects(missingModel.classify(['Customer: Elena Marquez']), /Model unavailable/) }
  finally { missingModel.stop() }
  result.cases.push('corrupt and missing packaged model assets reject inference')
  if (process.env.RAMPART_PACKAGED_RESOURCES) {
    const runtime = join(dir, 'packaged/app.asar.unpacked/node_modules', process.platform === 'darwin' && process.arch === 'x64'
      ? 'onnxruntime-web/dist/ort-wasm-simd-threaded.wasm'
      : `onnxruntime-node/bin/napi-v6/${process.platform}/${process.arch}/onnxruntime_binding.node`)
    const unavailableRuntime = new RampartModelService({ workerPath, modelDirectory: process.env.RAMPART_MODEL_DIR })
    renameSync(runtime, runtime + '.test-hidden')
    try { await assert.rejects(unavailableRuntime.classify(['Customer: Elena Marquez']), /Model unavailable/) }
    finally { unavailableRuntime.stop(); renameSync(runtime + '.test-hidden', runtime) }
    result.cases.push('missing selected packaged runtime fails without workspace or network fallback')
  }
  result.passed = true
}
app.whenReady().then(run).catch(error => { result.error = error.stack }).finally(async () => {
  // Keep the original assertion if native window teardown also fails.
  writeFileSync(join(dir, 'result.json'), JSON.stringify(result, null, 2))
  stage('cleanup')
  await delay(0)
  service?.stop()
  window?.destroy()
  if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) }
  writeFileSync(join(dir, 'result.json'), JSON.stringify(result, null, 2))
  app.exit(result.passed ? 0 : 1)
})

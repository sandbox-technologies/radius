/* global require, process, __dirname, setTimeout, URL, Response */
/* eslint-disable @typescript-eslint/no-require-imports -- Electron fixture. */
const assert = require('node:assert/strict')
const { readFileSync, writeFileSync } = require('node:fs')
const { join, resolve, extname } = require('node:path')
const { app, BrowserWindow, protocol, screen } = require('electron')
const radius = resolve(__dirname, '../../..')
const directory = process.env.RADIUS_LOADING_PRESENTATION_RUN_DIR
const report = { passed: false, versions: process.versions, cases: [], errors: [], simulatedHost: true }
app.setPath('userData', join(directory, 'profile'))
app.on('window-all-closed', () => {})
protocol.registerSchemesAsPrivileged([{ scheme: 'radius', privileges: {
  standard: true, secure: true, supportFetchAPI: true, corsEnabled: true,
} }])
const pause = ms => new Promise(done => setTimeout(done, ms))
async function until(check, label) {
  for (let attempt = 0; attempt < 400; attempt++) { if (await check()) return; await pause(20) }
  throw Error(`Timed out: ${label}`)
}
let heldPage, releaseMain, mainReady, releaseBoot, bootReady
const pendingFiles = new Map()
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' }

// Only the host transport is simulated. The HTML/CSS/JS are the actual
// production build, with the heavy chunk and file response independently held.
function bridgeSource(dark) {
  return `(() => {
    document.documentElement.classList.toggle('dark', ${dark});
    document.documentElement.dataset.theme = ${JSON.stringify(dark ? 'dark' : 'light')};
    const listeners = new Map();
    const emit = (channel,payload) => { for (const fn of listeners.get(channel)||[]) fn(payload); };
    window.__loadingTest = { emit, requests: [], fileRequests: [] };
    window.contentViewPage = {
      info: {scheme:'radius',url:location.href,path:location.pathname,pattern:'/',params:{},query:Object.fromEntries(new URL(location.href).searchParams),allowedEmbedderChannels:[],allowedPageChannels:[]},
      onMessage(channel,fn) { const set = listeners.get(channel)||new Set();listeners.set(channel,set);set.add(fn);return ()=>set.delete(fn); },
      offMessage(channel,fn) { listeners.get(channel)?.delete(fn); },
      postMessage(channel,payload) {
        window.__loadingTest.requests.push({channel,payload});
        if(channel==='radius-api:ready-request') queueMicrotask(()=>emit('radius-api:ready',{}));
        if(channel==='radius-api:request') {
          if (/readTextFile|fs.read/.test(payload.path)) { window.__loadingTest.fileRequests.push(payload); return; }
          const result = /keybindings/i.test(payload.path) ? {platform:'darwin',commands:[]} : undefined;
          queueMicrotask(()=>emit('radius-api:response',{requestId:payload.requestId,success:true,result}));
        }
      }
    };
  })()`
}

async function runCase(page, dark, narrow) {
  const entry = { page, dark, narrow, resolution: page === 'chat' ? 'transcript' : dark ? 'content' : 'error', console: [], stages: [] }
  report.cases.push(entry)
  heldPage = page
  mainReady = new Promise(done => { releaseMain = done })
  bootReady = new Promise(done => { releaseBoot = done })
  const display = screen.getAllDisplays().find(d => d.id === Number(process.env.CODEX_VIRTUAL_DISPLAY_ID))
  assert(display, 'owned virtual display required for first-paint evidence')
  const win = new BrowserWindow({ show: false, width: narrow ? 360 : 1000, height: 760,
    ...(display ? { x: display.bounds.x + 20, y: display.bounds.y + 20 } : {}),
    webPreferences: { backgroundThrottling: false } })
  win.webContents.on('render-process-gone', (_event, details) => report.errors.push(details))
  win.webContents.on('console-message', event => { if (event.level === 'error' || event.level === 'warning') entry.console.push(event.message) })
  // executeJavaScript waits for page load. CDP lets this test inspect the
  // initial HTML while the boot module itself is deliberately held in flight.
  win.webContents.debugger.attach('1.3')
  const evaluate = async script => {
    const result = await win.webContents.debugger.sendCommand('Runtime.evaluate', {
      expression: script, awaitPromise: true, returnByValue: true,
    })
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
    return result.result.value
  }
  const screenshot = async stage => {
    await evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))')
    const image = await win.webContents.capturePage()
    writeFileSync(join(directory, `${page}-${dark ? 'dark' : 'light'}-${narrow ? 'narrow' : 'wide'}-${stage}.png`), image.toPNG())
    if (stage !== 'resolved' && stage !== 'initial-html') {
      const selector = '[data-radius-page-loading] [style^="width:"]'
      const box = await evaluate(`(() => {const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`)
      const bitmap = image.toBitmap(), size = image.getSize(), bounds = win.getContentBounds()
      const offset = (Math.floor(box.y * size.height/bounds.height)*size.width + Math.floor(box.x * size.width/bounds.width))*4
      assert(bitmap[offset] > 10 && bitmap[offset] < 245, `skeleton pixels must be painted: ${bitmap[offset]}`)
    }
    if (stage === 'initial-html') {
      // The static HTML knows nothing about the page; the generic transcript
      // skeleton only appears once the boot shell / React loading state owns
      // the canvas (asserted painted above).
      assert.equal(await evaluate(`document.querySelectorAll('#radius-initial-page-loading svg, #radius-initial-page-loading [style^="width:"]').length`), 0,
        'Static initial HTML must not carry a fabricated skeleton')
    }
    entry.stages.push(stage)
    writeFileSync(join(directory, 'progress.json'), JSON.stringify(report, null, 2))
  }
  const query = page === 'files' ? '?path=%2Ffixture%2Fexample.ts' : '?id=chat%3Aloading-fixture'
  pendingFiles.set(page, { dark })
  try {
    win.showInactive()
    const loaded = win.loadURL(`radius://${page}/${query}`)
    await until(() => evaluate(`!!document.querySelector('#app')`), 'HTML before boot JavaScript')
    assert.equal(await evaluate(`!!document.getElementById('radius-initial-page-loading')`), page === 'files')
    if (page === 'files') assert.equal(await evaluate(`getComputedStyle(document.getElementById('radius-initial-page-loading')).backgroundColor`),
      dark ? 'rgb(27, 27, 27)' : 'rgb(250, 250, 250)')
    await screenshot('initial-html')
    releaseBoot()
    const loadingKind = page === 'files' ? 'file' : 'chat'
    await until(() => evaluate(`!!document.querySelector('[data-radius-page-loading="${loadingKind}"]')`), 'boot loading feedback')
    assert.equal(await evaluate(`document.querySelector('#app')?.childElementCount ?? 0`), 1)
    assert.equal(await evaluate(`document.querySelectorAll('#app [contenteditable=true]').length`), 0)
    await screenshot('boot')
    releaseMain()
    await loaded
    if (page === 'chat') {
      await evaluate(`window.__loadingTest.emit('chat:snapshot',{route:{chatId:'chat:loading-fixture',exists:true},session:{isStreaming:false}})`)
      await until(() => evaluate(`!!document.querySelector('#app .ProseMirror')`), 'composer mounted')
      assert.equal(await evaluate(`document.querySelectorAll('[data-radius-page-loading="chat"]').length`), 1)
      await evaluate(`window.__loadingTest.scroller = document.querySelector('[data-streaming-style-part="chat-scroll-container"]'); true`)
      await screenshot('hydrated-loading')
      await until(() => evaluate(`window.__loadingTest.requests.some(({payload})=>payload?.path==='agent.conversation')`), 'attached')
      await evaluate(`window.__loadingTest.emit('radius-api:event',{
        subscriptionId:window.__loadingTest.requests.find(({payload})=>payload?.path==='agent.conversation').payload.subscriptionId,
        payload:{conversationId:'chat:loading-fixture',order:['turn'],hasEarlier:false,changed:[JSON.stringify({
          id:'turn',seq:2,index:0,status:'completed',plans:[],runs:[],
          messages:[{id:'fixture-user',role:'user',parts:[{type:'text',text:'Restored transcript is ready'}]}]
        })]}})`)
      await until(() => evaluate(`document.querySelector('#app')?.textContent.includes('Restored transcript is ready')`), 'restored transcript')
      assert.equal(await evaluate(`window.__loadingTest.scroller?.isConnected === true &&
        window.__loadingTest.scroller === document.querySelector('[data-streaming-style-part="chat-scroll-container"]')`), true)
    } else {
      await until(() => evaluate(`!!document.querySelector('#app header')`), 'file viewer commit')
      await until(() => evaluate(`!!document.querySelector('#app [data-radius-page-loading="file"]')`), 'React loading feedback')
      await screenshot('hydrated-loading')
      await until(() => evaluate('window.__loadingTest.fileRequests.length > 0'), 'file read requested')
      const result = dark ? {success:true,previewKind:'text',path:'/fixture/example.ts',content:'const restored = "File contents are ready";\n',sizeBytes:44,readBytes:44,truncated:false,mtimeMs:1} : {success:false,path:'/fixture/example.ts',error:'Fixture file unavailable'}
      await evaluate(`window.__loadingTest.fileRequests.forEach(request=>window.__loadingTest.emit('radius-api:response',{requestId:request.requestId,success:true,result:${JSON.stringify(result)}}))`)
      if (dark) await until(() => evaluate(`(() => { const text = root => [...root.querySelectorAll('*')].map(node => (node.shadowRoot ? text(node.shadowRoot) : '') + (node.children.length ? '' : node.textContent)).join(''); return text(document).includes('File contents are ready'); })()`), 'file content')
      else await until(() => evaluate(`document.querySelector('#app')?.textContent.includes('Fixture file unavailable')`), 'file error')
    }
    assert.equal(await evaluate(`document.querySelectorAll('[data-radius-page-loading]').length`), 0)
    await screenshot('resolved')
  } catch (error) { entry.failureText = await evaluate(`document.body.innerText`); writeFileSync(join(directory, `${page}-failure.png`), (await win.webContents.capturePage()).toPNG()); throw error; } finally { releaseBoot(); releaseMain(); win.destroy(); pendingFiles.delete(page) }
}

app.whenReady().then(async () => {
  app.dock?.hide()
  protocol.handle('radius', async request => {
    const url = new URL(request.url)
    const page = url.hostname
    const path = url.pathname === '/' ? 'index.html' : url.pathname.slice(1)
    if (path.includes('..') || !['chat','files'].includes(page)) return new Response('', { status: 404 })
    const file = join(radius, 'out/internal-pages', page, path)
    let body = readFileSync(file)
    if (path === 'index.html') body = body.toString().replace('<head>', `<head><script>${bridgeSource(pendingFiles.get(page)?.dark === true)}</script>`)
    if (page === heldPage && /^assets\/index-[^/]+\.js$/.test(path)) await bootReady
    // Build chunk names can change: the index is the small boot entry, while
    // the dynamic entry may be named after any merged dependency (e.g. mermaid).
    if (page === heldPage && path.endsWith('.js') && !/^assets\/index-[^/]+\.js$/.test(path)) await mainReady
    return new Response(body, { headers: { 'Content-Type': mime[extname(path)] || 'application/octet-stream' } })
  })
  for (const page of ['chat','files']) for (const dark of [false,true]) await runCase(page,dark,dark)
  assert.deepEqual(report.errors, [])
  report.passed = true
}).catch(error => { report.error = error.stack; process.stderr.write(`${error.stack}\n`) }).finally(() => {
  writeFileSync(join(directory, 'result.json'), JSON.stringify(report, null, 2))
  app.exit(report.passed ? 0 : 1)
})

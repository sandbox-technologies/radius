/* eslint-disable @typescript-eslint/no-require-imports -- Disposable Electron fixture. */
/* global require, process, setTimeout */
// Drives the production permission prompt session against the Electron fork's
// real content-settings engine. Phase "grant" clicks Allow for each requesting
// origin; phase "reload" relaunches on the same profile. Both phases check what
// the engine grants for the origin itself and for other schemes, ports and
// subdomains.
const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')
const dir = process.env.RADIUS_PERMISSION_SCOPE_DIR
const phase = process.argv.find(arg => arg === 'grant' || arg === 'reload')
const { RendererPermissionPromptSession } = require(join(dir, 'session.cjs'))
app.setPath('userData', join(dir, 'profile'))
app.on('window-all-closed', () => {})

const TYPE = 'media-stream-camera'
const CASES = [
  { origin: 'https://example.test:8443/path',
    granted: ['https://example.test:8443/', 'https://example.test:8443/other'],
    ungranted: ['http://example.test:8443/', 'https://example.test/', 'https://example.test:9443/',
      'https://sub.example.test:8443/'] },
  // Default port: URL#origin omits it, and a pattern without a port matches every port.
  { origin: 'https://default.test/',
    granted: ['https://default.test/', 'https://default.test:443/'],
    ungranted: ['https://default.test:8443/', 'http://default.test/', 'https://sub.default.test/'] },
  { origin: 'http://127.0.0.1/page',
    granted: ['http://127.0.0.1/', 'http://127.0.0.1:80/'],
    ungranted: ['http://127.0.0.1:8080/', 'https://127.0.0.1/'] },
  { origin: 'http://[::1]:18779/page',
    granted: ['http://[::1]:18779/'],
    ungranted: ['http://[::1]:18780/', 'https://[::1]:18779/'] },
]
const report = { phase, passed: false, cases: [] }
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

async function main() {
  const win = new BrowserWindow({ show: false, webPreferences: { contentviewTag: true },
    browserTabSessionWindow: { version: 3, groups: [], activeTabId: 'owned', tabs: [{ id: 'owned', url: 'about:blank' }] },
    browserTabSessionOptions: { maxTabs: 1 } })
  await win.loadURL('data:text/html,<title>Permission grant scope fixture</title>')
  for (let i = 0; i < 200 && !win.getBrowserTabs()[0]?.webContents; i++) await delay(20)
  const id = win.getBrowserTabs()[0]?.webContentsHandleId
  assert(id, 'owned tab webContents')
  // The renderer-side handle is what production hands the session as its target.
  const contentSettings = (method, ...args) => win.webContents.executeJavaScript(`(() => {
    const handle = window.webContents.fromId(${id}, { adopt: true, assumeInCurrentWindow: true });
    return handle.contentSettings.${method}(...${JSON.stringify(args)});
  })()`)
  const engineGrant = url => contentSettings('get', TYPE, url)

  for (const entry of CASES) {
    let request = null, shown = 0, complete
    const responses = []
    const presentation = new Promise(resolve => { complete = resolve })
    const session = new RendererPermissionPromptSession({ now: () => 100, hide: () => {},
      show: () => { shown += 1; return presentation } })
    session.updateTarget({ id, url: entry.origin, isDestroyed: false,
      prompts: { onRequest(handler) { request = handler; return () => { request = null } } },
      contentSettings: { get: (type, url) => contentSettings('get', type, url),
        set: (type, pattern, value) => contentSettings('set', type, pattern, value) } })
    session.start()
    try {
      assert(request, 'session subscribed to prompts')
      request({ id: 'scope-request', kind: 'permission-camera', origin: entry.origin,
        payload: { requestingOrigin: entry.origin }, defaultAction: 'deny',
        respond: async response => { responses.push(response) } })
      for (let i = 0; i < 200 && !session.getSnapshot() && !responses.length; i++) await delay(10)
      if (phase === 'grant') {
        for (const url of [...entry.granted, ...entry.ungranted]) {
          assert.equal(await engineGrant(url), 'ask', `${url} starts ungranted`)
        }
        const opened = session.presentAtAnchor('scope-request', { x: 0, y: 0, width: 24, height: 24 })
        assert.equal(shown, 1, `${entry.origin} prompts before a grant exists`)
        complete('allow')
        assert.equal(await opened, true)
      } else {
        // The grant from the previous launch answers without prompting.
        for (let i = 0; i < 200 && !responses.length; i++) await delay(10)
        assert.equal(shown, 0, `${entry.origin} must not prompt after relaunch`)
      }
      assert.deepEqual(responses, [{ decision: 'grant', persist: true }])
    } finally {
      session.stop()
    }
    const result = { origin: entry.origin, granted: {}, ungranted: {} }
    for (const url of entry.granted) {
      result.granted[url] = await engineGrant(url)
      assert.equal(result.granted[url], 'allow', `${entry.origin} grant must cover ${url}`)
    }
    for (const url of entry.ungranted) {
      result.ungranted[url] = await engineGrant(url)
      assert.equal(result.ungranted[url], 'ask', `${entry.origin} grant must not cover ${url}`)
    }
    report.cases.push(result)
  }
  report.patterns = (await contentSettings('getAll', TYPE)).map(rule => rule.primaryPattern).sort()
  report.passed = true
}

function finish(error) {
  if (error) report.error = error.stack || String(error)
  writeFileSync(join(dir, `${phase}.json`), JSON.stringify(report, null, 2))
  app.exit(report.passed ? 0 : 1)
}
setTimeout(() => finish(new Error('Permission grant scope deadline exceeded')), 30_000)
app.whenReady().then(main).then(() => finish(), finish)

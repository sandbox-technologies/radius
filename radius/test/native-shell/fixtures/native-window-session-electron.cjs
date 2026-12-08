/* global require, process, __dirname, setTimeout, clearTimeout */
/* eslint-disable @typescript-eslint/no-require-imports -- Electron main-process fixture is CommonJS. */
const assert = require('node:assert/strict')
const console = require('node:console')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { createServer } = require('node:http')
const { app, BrowserWindow } = require('electron')
const ts = require('typescript')

app.setPath('userData', process.env.RADIUS_WINDOW_SESSION_TEST_PROFILE)
app.commandLine.appendSwitch('use-mock-keychain')
app.on('window-all-closed', () => {})
const watchdog = setTimeout(() => app.exit(1), 20_000)

app.whenReady().then(async () => {
  app.dock?.hide()
  const window = new BrowserWindow({
    show: false, width: 800, height: 600,
    webPreferences: { contentviewTag: true, contextIsolation: false, nodeIntegration: false },
    browserTabSessionWindow: {
      version: 3, groups: [], activeTabId: 'restored',
      tabs: [{ id: 'restored', url: 'about:blank' }],
    },
  })
  let server
  try {
    const source = readFileSync(join(__dirname,
      '../../../src/renderer/browser-runtime/native-window-session.ts'), 'utf8')
    const code = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText
    const entry = ts.transpileModule(readFileSync(join(__dirname,
      '../../../src/renderer/browser-runtime/window-session.ts'), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText
    const clientCode = ts.transpileModule(readFileSync(join(__dirname,
      '../../../../packages/browser-runtime/src/client.ts'), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText
    const bootstrap = `(() => {
      const exports = {};
      ${code}
      const core = exports;
      const clientModule = (() => { const exports = {}; ${clientCode}; return exports; })();
      // This fixture is intentionally an unmanaged window. The separate
      // main-owned fixture covers the real IPC connection and revision stream.
      window.browserShell = { windowSession: {
        connect: async () => null, disconnect: async () => {},
        subscribe: () => () => {},
        command: async () => { throw Error('Unexpected main command in unmanaged fixture'); }
      } };
      window.sessionEntry = (() => {
        const exports = {};
        const require = name => {
          if (name === './native-window-session') return core;
          if (name === '@shared/browser-runtime/window-session-client') return clientModule;
          throw Error('Unexpected fixture dependency: ' + name);
        };
        ${entry}
        return exports;
      })();
      window.nativeSessionPromise = window.sessionEntry.startWindowSession();
    })();`
    // Start in the first parser script, before any application or UI imports.
    server = createServer((_request, response) => {
      response.setHeader('Content-Type', 'text/html')
      response.end('<title>Hidden native window session test</title><script>' + bootstrap + '</script>')
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    // The production client uses crypto.randomUUID. Loopback supplies a real
    // trustworthy origin rather than stubbing browser security APIs on data:.
    await window.loadURL('http://127.0.0.1:' + server.address().port)
    const result = await window.webContents.executeJavaScript(`(async () => {
      const session = await window.nativeSessionPromise;
      if (await window.sessionEntry.startWindowSession() !== session) throw new Error('Duplicate window session');
      const initial = session.getSnapshot();
      const revisions = [];
      const off = session.subscribe(value => revisions.push(value.revision));
      const one = await session.openTab({url: 'about:blank'});
      const first = one.tabId;
      const two = await session.openTab({url: 'about:blank'});
      const second = two.tabId;
      await session.activateTab(first);
      const active = session.getSnapshot();
      off();
      const closed = await session.closeTabs([second]);
      const detached = session.getSnapshot();
      const reattached = [];
      session.subscribe(value => reattached.push(value.revision));
      session.dispose();
      let disposed = false;
      try { await session.activateTab(first); } catch { disposed = true; }
      return { initial, first, second, active, detached, closedTabIds: closed.closedTabIds,
        revisions, reattached, disposed, reactLoaded: typeof window.React !== 'undefined' };
    })()`)
    assert.ok(result.first > 0 && result.second > 0 && result.first !== result.second)
    const restoredIds = window.getBrowserTabs().map(tab => tab.webContentsHandleId)
      .filter(id => id !== result.first)
    assert.equal(restoredIds.length, 1)
    assert.deepEqual(result.initial.native.ids, restoredIds, 'initial cached state includes native restoration')
    assert.equal(result.active.native.activeTabId, result.first)
    assert.deepEqual(result.active.native.ids, [...restoredIds, result.first, result.second])
    assert.deepEqual(result.closedTabIds, [result.second])
    assert.deepEqual(result.detached.native.ids, [...restoredIds, result.first])
    assert.ok(result.detached.revision > result.active.revision)
    assert.deepEqual(result.reattached, [result.detached.revision])
    assert.ok(result.revisions.every((revision, index, all) => index === 0 || revision > all[index - 1]))
    assert.equal(result.disposed, true)
    assert.equal(result.reactLoaded, false)
    console.log('NATIVE_WINDOW_SESSION_RESULT=' + JSON.stringify(result))
    clearTimeout(watchdog)
    server.close()
    window.destroy()
    app.exit(0)
  } catch (error) {
    console.error(error)
    clearTimeout(watchdog)
    server?.close()
    window.destroy()
    app.exit(1)
  }
}).catch(error => { console.error(error); app.exit(1) })

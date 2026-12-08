/* Isolated Electron integration test. Never loads the user's profile or starts an agent. */
const { app, BrowserWindow, session, screen } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const output = process.env.VISUALIZATION_TEST_OUTPUT;
assert(output, 'VISUALIZATION_TEST_OUTPUT is required');
process.env.RADIUS_HOME = path.join(output, 'radius-home');
app.setPath('userData', path.join(output, 'profile'));
app.commandLine.appendSwitch('use-mock-keychain');
const runtime = require(path.join(output, 'runtime.cjs'));
runtime.registerRadiusWebUiSchemeBeforeReady();
const report = { checks: [], versions: process.versions, errors: [], storageWorker: Boolean(process.env.VISUALIZATION_STORAGE_WORKER) };
let win;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, label) {
  for (let index = 0; index < 200; index++) { if (await fn()) return; await wait(25); }
  throw new Error('Timed out: ' + label);
}
const host = code => win.webContents.executeJavaScript(code, true);
const frame = () => win.webContents.mainFrame.framesInSubtree.find(item => item.name.startsWith('radius-visualization-'));
const guest = code => frame().executeJavaScript(code, true);
const clickHost = text => host(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(text)}).click()`);
function passed(label) { report.checks.push(label); }
app.whenReady().then(async () => {
  app.setActivationPolicy('accessory');
  const db = runtime.openAgentChatDatabase({ dbPath: path.join(output, 'chat.sqlite') });
  const store = new runtime.ChatVisualizationStore(db);
  const fragment = path.resolve(__dirname, 'fragment.html');
  store.capture({ conversationId: 'visualization-test', sourceId: 'run', path: fragment });
  runtime.registerChatVisualizationHandlers(db, path.join(output, 'chat.sqlite'));
  const partition = 'persist:visualization-integration';
  const extension = process.env.VISUALIZATION_TEST_EXTENSION
    ? await session.fromPartition(partition).extensions.loadExtension(process.env.VISUALIZATION_TEST_EXTENSION) : null;
  // Exercise a separate session as well as the default one used by production.
  const display = process.env.CODEX_VIRTUAL_DISPLAY_ID ? screen.getAllDisplays().find(display => String(display.id) === process.env.CODEX_VIRTUAL_DISPLAY_ID) : null;
  if (process.env.CODEX_VIRTUAL_DISPLAY_ID) assert(display, 'The leased display must exist');
  win = new BrowserWindow({ show: false, ...(display ? { x: display.bounds.x + 20, y: display.bounds.y + 20 } : {}), width: 1100, height: 1000, webPreferences: {
    preload: path.join(output, 'preload.cjs'), partition,
    nodeIntegration: false, contextIsolation: true, sandbox: true, nodeIntegrationInSubFrames: false, backgroundThrottling: false, offscreen: !display,
  } });
  win.webContents.on('console-message', (_event, level, message) => { if (level >= 2) report.errors.push(message); });
  await win.loadURL(extension ? `chrome-extension://${extension.id}/index.html` : 'http://127.0.0.1:58534');
  if (display) win.showInactive();
  report.host = extension ? 'Manifest V3 extension with default CSP' : 'Localhost development page';
  await until(async () => frame() && await guest('Boolean(document.getElementById("increment"))'), 'isolated artifact');
  assert.match(frame().url, /^radius-visualization:/); passed('Dedicated preview origin loads under a separate Electron session');
  await guest('document.getElementById("increment").click()');
  await until(() => store.load({ conversationId: 'visualization-test', sourceId: 'run', path: fragment }).widgetState?.modelContent.count === 1, 'durable widget state');
  passed('Widget state crosses preload/main IPC into SQLite');
  const instance = await guest('document.getElementById("instance").textContent');
  await clickHost('Expand');
  assert(await host('Boolean(document.querySelector("dialog:modal"))'));
  const expansion = await host('({ pane:document.querySelector("main").getBoundingClientRect().toJSON(), preview:document.querySelector("dialog").getBoundingClientRect().toJSON(), backdrop:getComputedStyle(document.querySelector("dialog"),"::backdrop").left })');
  assert(expansion.preview.left >= expansion.pane.left && expansion.preview.right <= expansion.pane.right);
  assert(expansion.preview.top >= expansion.pane.top && expansion.preview.bottom <= expansion.pane.bottom);
  assert.equal(parseFloat(expansion.backdrop), expansion.pane.left);
  passed('Expanded preview and backdrop stay inside the chat pane beside native browser content');
  assert.equal(await guest('document.getElementById("instance").textContent'), instance);
  await clickHost('Collapse');
  assert.equal(await guest('document.getElementById("instance").textContent'), instance);
  await clickHost('Append text');
  assert.equal(await guest('document.getElementById("instance").textContent'), instance); passed('Expansion, collapse, and streamed Markdown preserve the iframe instance');
  await guest('document.querySelector(".viz-carousel-next").click()');
  assert.equal(await guest('document.querySelector("[data-variant=Iris]").hidden'), false);
  await guest('document.querySelector(".viz-carousel-previous").click()'); passed('Bundled carousel and icons run without fetching runtime assets');
  assert(await guest('Boolean(document.querySelector("svg.lucide"))'));
  if (display) {
    // Exercise actual pointer targeting: DOM .click() bypasses hit testing.
    win.webContents.debugger.attach('1.3');
    const targets = await win.webContents.debugger.sendCommand('Target.getTargets');
    const carouselTarget = targets.targetInfos.find(target => target.type === 'iframe' && target.url === frame().url);
    const carouselSession = (await win.webContents.debugger.sendCommand('Target.attachToTarget', { targetId: carouselTarget.targetId, flatten: true })).sessionId;
    const pointerClick = async selector => {
      await win.webContents.capturePage();
      const point = await guest(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); const r = node.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point }, carouselSession);
      await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 }, carouselSession);
      await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 }, carouselSession);
    };
    for (const [index, name] of [[1, 'Iris'], [2, 'Graphite'], [3, 'Corner glow'], [4, 'Edge dock'], [0, 'Pearl']]) {
      await pointerClick('.viz-carousel-trigger');
      await until(() => guest('!document.querySelector(".viz-carousel-options").hidden'), 'theme picker opens');
      // A frame may temporarily lose focus without a new in-document target.
      await guest('document.activeElement.blur()');
      await pointerClick(`.viz-carousel-options button:nth-child(${index + 1})`);
      assert.equal(await guest('document.querySelector(".viz-carousel").dataset.activeVariant'), name);
      assert.equal(await guest('document.querySelector(".viz-carousel-trigger").getAttribute("aria-expanded")'), 'false');
    }
    // Keyboard selection and dismissals share the same state as pointer selection.
    await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true }, carouselSession);
    const key = async (key, code, windowsVirtualKeyCode) => {
      await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode, ...(key === 'Enter' ? { text: '\r' } : {}) }, carouselSession);
      await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode }, carouselSession);
    };
    await key('ArrowDown', 'ArrowDown', 40);
    await key('End', 'End', 35);
    await key('Enter', 'Enter', 13);
    assert.equal(await guest('document.querySelector(".viz-carousel").dataset.activeVariant'), 'Edge dock', await guest('document.activeElement.outerHTML'));
    await key('ArrowDown', 'ArrowDown', 40);
    await key('Home', 'Home', 36);
    await key('Enter', 'Enter', 13);
    assert.equal(await guest('document.querySelector(".viz-carousel").dataset.activeVariant'), 'Pearl');
    await pointerClick('.viz-carousel-trigger');
    await key('Escape', 'Escape', 27);
    assert.equal(await guest('document.querySelector(".viz-carousel-options").hidden'), true);
    await pointerClick('.viz-carousel-trigger');
    await pointerClick('#instance');
    assert.equal(await guest('document.querySelector(".viz-carousel-options").hidden'), true);
    win.webContents.debugger.detach();
    passed('All five dropdown choices, keyboard selection, Escape, and outside dismissal work with trusted input');
  } else {
    report.skipped = ['Trusted dropdown pointer and keyboard checks require a virtual display'];
  }
  await clickHost('Design controls');
  await host(`const range=document.querySelector('input[type=range]'); const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; setter.call(range,'22'); range.dispatchEvent(new Event('input',{bubbles:true}));`);
  await until(async () => await guest('document.getElementById("viz-test").style.borderRadius') === '22px', 'Tweak slider');
  await clickHost('View original');
  assert.equal(await guest('document.getElementById("viz-test").style.borderRadius'), '8px');
  await clickHost('View original');
  assert.equal(await guest('document.getElementById("viz-test").style.borderRadius'), '22px'); passed('Design binding and original preview round trip through the host');
  await host(`document.querySelector('input[type=checkbox]').click(); const select=document.querySelector('select'); select.value='Compact'; select.dispatchEvent(new Event('change',{bubbles:true})); const color=document.querySelector('input[type=color]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(color,'#112233'); color.dispatchEvent(new Event('input',{bubbles:true}));`);
  await until(async () => await guest('document.getElementById("viz-test").dataset.density') === 'Compact', 'select design control');
  assert.equal(await guest('document.getElementById("viz-test").dataset.playing'), 'false');
  assert.equal(await guest('document.getElementById("increment").style.color'), 'rgb(17, 34, 51)');
  passed('Slider, color, toggle, and select bindings update the visualization');
  await clickHost('Annotate');
  await until(async () => await guest('document.documentElement.classList.contains("radius-annotating")'), 'annotation mode');
  const target = await guest('JSON.stringify(document.getElementById("increment").getBoundingClientRect().toJSON())');
  const inner = JSON.parse(target);
  win.webContents.debugger.attach('1.3');
  const { targetInfos } = await win.webContents.debugger.sendCommand('Target.getTargets');
  const targetInfo = targetInfos.find(target => target.type === 'iframe' && target.url === frame().url);
  assert(targetInfo, 'The sandboxed preview has its own renderer target');
  const { sessionId } = await win.webContents.debugger.sendCommand('Target.attachToTarget', { targetId: targetInfo.targetId, flatten: true });
  // Offscreen Electron does not forward top-level pointer input into an OOPIF.
  // Deliver a trusted pointer event to that isolated renderer directly.
  const guestPoint = { x: inner.x + inner.width / 2, y: inner.y + inner.height / 2 };
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', ...guestPoint, button: 'left', clickCount: 1 }, sessionId);
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', ...guestPoint, button: 'left', clickCount: 1 }, sessionId);
  win.webContents.debugger.detach();
  await until(async () => await host('Boolean(document.querySelector(".radius-viz-note textarea"))'), 'annotation target');
  await host(`const note=document.querySelector('.radius-viz-note textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(note,'Make this control more compact.'); note.dispatchEvent(new Event('input',{bubbles:true}));`);
  await clickHost('Send feedback…');
  await until(async () => (await host('document.querySelector(".radius-viz-confirm")?.textContent || ""')).includes('Make this control more compact.'), 'annotation feedback');
  await clickHost('Cancel');
  passed('User-selected annotations produce reviewable feedback without submitting automatically');
  await guest('document.getElementById("followup").click()');
  await until(async () => await host('Boolean(document.querySelector(".radius-viz-confirm"))'), 'follow-up confirmation');
  const confirmation = await host('document.querySelector(".radius-viz-confirm").textContent');
  assert(confirmation.includes('"count":1'));
  assert(!confirmation.includes('TEST_PRIVATE_DO_NOT_SEND'));
  assert.equal(await host('document.querySelector("main > section").textContent'), '');
  await clickHost('Cancel');
  assert.equal(await host('document.querySelector("main > section").textContent'), '');
  await guest('document.getElementById("followup").click()');
  await until(async () => await host('Boolean(document.querySelector(".radius-viz-confirm"))'), 'second follow-up confirmation');
  await clickHost('Send to chat');
  await until(async () => (await host('document.querySelector("main > section").textContent')).includes('Sent:'), 'explicit follow-up');
  passed('Only confirmed actions send follow-ups, with modelContent and without privateContent');
  await clickHost('Pause widget saves');
  await guest(`void window.openai.setWidgetState({ modelContent: { count: 2 }, privateContent: { marker: 'LATEST_PRIVATE_DO_NOT_SEND' } }); void window.openai.sendFollowUpMessage({ prompt: 'Explain the new selection.' }).catch(() => {});`);
  await until(async () => await host('document.querySelector("[data-widget-write-waiting]").dataset.widgetWriteWaiting === "true"'), 'delayed widget save');
  assert.equal(await host('Boolean(document.querySelector(".radius-viz-confirm"))'), false, 'A follow-up must wait for the preceding save');
  await guest(`void window.openai.sendFollowUpMessage({ prompt: 'Duplicate action' }).catch(error => { window.duplicateActionError = error.message; });`);
  await until(async () => await guest('Boolean(window.duplicateActionError)'), 'pending action reservation');
  assert.match(await guest('window.duplicateActionError'), /Another action/);
  await clickHost('Release widget saves');
  await until(async () => await host('Boolean(document.querySelector(".radius-viz-confirm"))'), 'fresh-state confirmation');
  const freshConfirmation = await host('document.querySelector(".radius-viz-confirm").textContent');
  assert(freshConfirmation.includes('"count":2'));
  assert(!freshConfirmation.includes('PRIVATE_DO_NOT_SEND'));
  await clickHost('Send to chat');
  await until(async () => (await host('document.querySelector("main > section").lastElementChild.textContent')).includes('"count":2'), 'fresh-state follow-up');
  assert(!(await host('document.querySelector("main > section").textContent')).includes('PRIVATE_DO_NOT_SEND'));
  passed('Immediate follow-ups wait for delayed saves and use the latest model state without private data');
  await clickHost('Pause widget saves');
  await guest(`void window.openai.setWidgetState({ modelContent: { count: 99 } }).catch(() => {}); void window.openai.sendFollowUpMessage({ prompt: 'Do not send failed state' }).catch(error => { window.failedFollowUpError = error.message; });`);
  await until(async () => await host('document.querySelector("[data-widget-write-waiting]").dataset.widgetWriteWaiting === "true"'), 'failing widget save');
  await clickHost('Fail widget saves');
  await until(async () => await guest('Boolean(window.failedFollowUpError)'), 'follow-up rejects failed save');
  assert.equal(await host('Boolean(document.querySelector(".radius-viz-confirm"))'), false);
  assert.equal(store.load({ conversationId: 'visualization-test', sourceId: 'run', path: fragment }).widgetState.modelContent.count, 2);
  passed('A failed widget save rejects its dependent follow-up instead of confirming stale state');
  await clickHost('Pause widget saves');
  await guest(`void window.openai.setWidgetState({ modelContent: { count: 2 } }).catch(() => {}); void window.openai.sendFollowUpMessage({ prompt: 'Do not reopen after unmount' }).catch(() => {});`);
  await until(async () => await host('document.querySelector("[data-widget-write-waiting]").dataset.widgetWriteWaiting === "true"'), 'unmount with pending save');
  await clickHost('Unmount'); await clickHost('Mount');
  await until(async () => frame() && await guest('document.getElementById("increment")?.textContent === "Count: 2"'), 'replacement preview');
  await clickHost('Release widget saves');
  await until(async () => await host('document.querySelector("[data-widget-write-waiting]").dataset.widgetWriteWaiting === "false"'), 'old save settles');
  assert.equal(await host('Boolean(document.querySelector(".radius-viz-confirm"))'), false);
  assert(!(await host('document.querySelector("main > section").textContent')).includes('Do not reopen'));
  passed('Pending follow-ups do not reopen or reply to a replacement frame after unmount');
  await guest('void window.openai.openExternal({ href: "https://example.com/visualization-test" }).catch(() => {})');
  await until(async () => await host('Boolean(document.querySelector(".radius-viz-confirm"))'), 'link confirmation');
  assert(!(await host('document.querySelector("main > section").textContent')).includes('Opened:'));
  await clickHost('Open link');
  await until(async () => (await host('document.querySelector("main > section").textContent')).includes('Opened: https://example.com/visualization-test'), 'confirmed link');
  passed('External links go through an explicit host confirmation');
  let navigationBlocked = false;
  win.webContents.once('will-frame-navigate', event => { navigationBlocked = event.defaultPrevented; });
  await guest('location.href = "https://example.invalid/escape"; true');
  await until(() => navigationBlocked, 'self-navigation prevented');
  assert.match(frame().url, /^radius-visualization:/);
  assert.equal(await guest('window.open("https://example.invalid/popup") === null'), true);
  passed('Preview self-navigation and popup creation are blocked');
  await guest('document.getElementById("isolation").click()');
  await until(async () => (await guest('document.getElementById("isolation-result").textContent')).length > 0, 'isolation checks');
  assert.deepEqual(JSON.parse(await guest('document.getElementById("isolation-result").textContent')),
    { parentBlocked: true, networkBlocked: true, nodeAbsent: true, hostAbsent: true }); passed('Parent DOM, network fetch, Node, and preload API are unavailable in the preview');
  await clickHost('Toggle theme');
  await until(async () => await guest('document.documentElement.dataset.theme') === 'dark', 'theme update');
  passed('Host theme updates without reloading the iframe');
  await clickHost('Toggle narrow');
  const layout = await host('({ width:document.querySelector("main").getBoundingClientRect().width, scroll:document.querySelector("main").scrollWidth })');
  assert.equal(layout.width, 320); assert(layout.scroll <= 321); passed('Preview and host controls fit at 320px');
  await clickHost('Unmount'); await clickHost('Mount');
  await until(async () => frame() && await guest('document.getElementById("increment")?.textContent === "Count: 2"'), 'state restoration');
  assert.equal(await guest('document.getElementById("viz-test").style.borderRadius'), '22px'); passed('Widget and design state restore after transcript unmount');
  const loaded = new Promise(resolve => win.webContents.once('did-finish-load', resolve));
  win.webContents.reload();
  await loaded;
  await until(async () => frame() && await guest('document.getElementById("increment")?.textContent === "Count: 2"'), 'reload restoration');
  await until(async () => await host('!document.querySelector(".radius-viz-toolbar button").disabled'), 'reload host handshake');
  assert.equal(await host('document.querySelector("main > section").textContent'), '');
  passed('Persisted state restores after page reload');
  await clickHost('Design controls');
  assert.equal(await host('document.querySelector(".radius-viz-note textarea").value'), 'Make this control more compact.');
  await clickHost('Reset changes');
  await until(async () => await guest('document.getElementById("viz-test").style.borderRadius') === '8px', 'reset design');
  assert.equal(await guest('document.getElementById("increment").style.color'), 'rgb(170, 102, 187)');
  assert.equal(await guest('document.getElementById("viz-test").dataset.playing'), 'true');
  assert.equal(await guest('document.getElementById("viz-test").dataset.density'), 'Comfortable');
  passed('Annotations survive reload and Reset restores every original design value');
  const identity = { conversationId: 'visualization-test', sourceId: 'run', path: fragment };
  const saved = store.load(identity);
  const fullNotes = Array.from({ length: 20 }, (_, index) => ({ label: `Target ${index}`, selector: '#viz-test', variant: 'Pearl', note: '界'.repeat(2000) }));
  store.saveState({ conversationId: identity.conversationId, artifactId: saved.artifactId, designState: { values: {}, annotations: fullNotes } });
  await clickHost('Unmount'); await clickHost('Mount');
  await until(async () => frame() && await host('!document.querySelector(".radius-viz-toolbar button").disabled'), 'long annotation reload');
  await clickHost('Design controls');
  assert.equal(await host('document.querySelectorAll(".radius-viz-note textarea").length'), 20);
  const updatedNote = '新' + '界'.repeat(1999);
  await host(`{ const note=document.querySelectorAll('.radius-viz-note textarea')[19]; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(note,${JSON.stringify(updatedNote)}); note.dispatchEvent(new Event('input',{bubbles:true})); }`);
  await until(() => store.load(identity).designState.annotations[19].note === updatedNote, 'long Unicode notes saved');
  await clickHost('Unmount'); await clickHost('Mount');
  await until(async () => frame() && await host('!document.querySelector(".radius-viz-toolbar button").disabled'), 'long annotation remount');
  await clickHost('Design controls');
  assert.equal(await host('document.querySelectorAll(".radius-viz-note textarea")[19].value'), updatedNote);
  passed('Twenty full Unicode notes can be edited through the host, saved through IPC, and restored');
  const budgetState = { values: { padding: '' }, annotations: [{ label: 'Budget', selector: '#viz-test', variant: '', note: 'Saved' }] };
  budgetState.values.padding = 'x'.repeat(256 * 1024 - Buffer.byteLength(JSON.stringify(budgetState)));
  store.saveState({ conversationId: identity.conversationId, artifactId: saved.artifactId, designState: budgetState });
  await clickHost('Unmount'); await clickHost('Mount');
  await until(async () => frame() && await host('!document.querySelector(".radius-viz-toolbar button").disabled'), 'byte budget reload');
  await clickHost('Design controls');
  await host(`{ const note=document.querySelector('.radius-viz-note textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(note,'Saved!'); note.dispatchEvent(new Event('input',{bubbles:true})); }`);
  await until(async () => (await host('document.querySelector(".radius-viz-error")?.textContent || ""')).includes('256 KiB'), 'over-budget edit warning');
  assert.equal(await host('document.querySelector(".radius-viz-note textarea").value'), 'Saved');
  const unchangedRadius = await guest('document.getElementById("viz-test").style.borderRadius');
  await host(`const range=document.querySelector('input[type=range]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(range,'22'); range.dispatchEvent(new Event('input',{bubbles:true}));`);
  assert.equal(await guest('document.getElementById("viz-test").style.borderRadius'), unchangedRadius);
  assert.deepEqual(store.load(identity).designState, budgetState);
  passed('Over-budget edits preserve the saved notes and do not change the iframe controls');
  // Seed a maximum-size immutable snapshot. Padding stays in a comment so
  // this tests storage/document limits without introducing layout work.
  const fragmentHtml = fs.readFileSync(fragment, 'utf8');
  const maximumHtml = fragmentHtml + '<!--' + ' '.repeat(1_000_000 - Buffer.byteLength(fragmentHtml) - 7) + '-->';
  db.prepare('UPDATE chat_visualizations SET html = ? WHERE id = ?').run(maximumHtml, saved.artifactId);
  const escapedDesign = { ...budgetState, values: { padding: '<'.repeat(budgetState.values.padding.length) } };
  const escapedWidget = { modelContent: { count: 2 }, privateContent: { padding: '' } };
  escapedWidget.privateContent.padding = '<'.repeat(16 * 1024 - Buffer.byteLength(JSON.stringify(escapedWidget)));
  store.saveState({ conversationId: identity.conversationId, artifactId: saved.artifactId, designState: escapedDesign, widgetState: escapedWidget });
  await clickHost('Unmount'); await clickHost('Mount');
  await until(async () => frame() && await host('!document.querySelector(".radius-viz-toolbar button").disabled'), 'maximum document reload');
  const documentBytes = await host('Number(document.querySelector("main").dataset.preparedDocumentBytes)');
  assert(documentBytes > 2_000_000 && documentBytes < 4_000_000, `Prepared document is ${documentBytes} bytes`);
  report.maximumDocumentBytes = documentBytes;
  assert.equal(await guest('window.openai.widgetState.privateContent.padding.length'), escapedWidget.privateContent.padding.length);
  await clickHost('Design controls');
  assert.equal(await host('document.querySelector(".radius-viz-note textarea").value'), 'Saved');
  passed('A 1 MB fragment reopens with maximum design/widget state after worst-case JSON escaping');
  const oversizeError = await host(`window.browserShell.visualizations.prepareFrame({ conversationId: 'visualization-test', artifactId: ${JSON.stringify(saved.artifactId)}, document: 'x'.repeat(4_000_001) }).then(() => 'Unexpected success', error => error.message)`);
  assert.match(oversizeError, /Visualization document is too large/);
  passed('The prepared-document size limit still rejects oversized IPC requests');
  // Offscreen snapshots may retain an old compositor image; report the asserted
  // live DOM and IPC results rather than treating a stale image as visual proof.
  report.finalState = { ready: await host('!document.querySelector(".radius-viz-toolbar button").disabled'),
    counter: await guest('document.getElementById("increment").textContent'),
    annotation: await host('document.querySelector(".radius-viz-note textarea").value') };
  fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify(report, null, 2));
  await runtime.closeChatStorage();
  win.destroy(); app.exit(0);
}).catch(async error => {
  report.failure = error.stack || String(error);
  fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify(report, null, 2));
  console.error(report.failure);
  await runtime.closeChatStorage().catch(() => {});
  if (win && !win.isDestroyed()) win.destroy(); app.exit(1);
});

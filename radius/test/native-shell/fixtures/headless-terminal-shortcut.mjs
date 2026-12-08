/* global process, setTimeout */
// Real menu shortcut and NSWindow input; never focus the destination in the test.
export async function exerciseTerminalShortcut({ origin }) {
  const { e, w, p, probe } = globalThis.__headlessProduct
  const assert = process.mainModule.require('node:assert/strict')
  const result = globalThis.__terminalShortcut = { cases: [], failures: [], globalInput: false }
  const wait = async (check, label) => {
    for (let i = 0; i < 300; i++) {
      const value = await check()
      if (value) return value
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    throw Error('Terminal shortcut timeout: ' + label)
  }
  const inspect = control => JSON.parse(probe.run(p.getNativeWindowHandle(), 'inspect', control))
  const web = w.getBrowserTabs().find(tab => tab.url.startsWith(origin))
  const terminal = w.createBrowserTab({ url: 'radius://terminal/?scopeId=shortcut-test&conversationId=shortcut-test&terminalInstanceId=shortcut-test&allowHomeDirectory=1',
    partition: 'persist:profile-default', active: true })
  await wait(() => terminal.webContents?.executeJavaScript('Boolean(document.querySelector("[data-terminal-session-state=running]"))'), 'initial terminal')
  const model = w.getBrowserTabModelSnapshot(), ids = [web.id, terminal.id]
  const layout = { slots: [{ id: 'shortcut-split', root: { kind: 'split', id: 'shortcut-root', axis: 'horizontal', sizes: [.5, .5],
    children: ids.map(id => ({ kind: 'leaf', id: 'shortcut-cell-' + id, tabId: id })) } },
    ...model.layout.slots.filter(slot => slot.root.kind === 'leaf' && !ids.includes(slot.root.tabId))],
    activeSlotId: 'shortcut-split', focusedCellId: 'shortcut-cell-' + web.id }
  assert(w.applyBrowserTabModelTransaction({ expectedRevision: model.revision, operations: [
    { type: 'setLayout', anchorWcId: web.id, layoutJson: JSON.stringify(layout) },
  ] }).success)
  for (const source of [web, terminal, web]) {
    const header = 'radius.split-header.shortcut-cell-' + source.id
    await wait(() => inspect(header).present, 'source header')
    probe.run(p.getNativeWindowHandle(), 'click', header)
    await wait(() => w.getBrowserTabModelSnapshot().activeTabId === source.id, 'source selected')
    // Establish the user's starting input only. Nothing repairs focus after Cmd+J.
    assert(w.focusBrowserTabViewport(source.id))
    await source.webContents.executeJavaScript('(document.getElementById("probe") || document.querySelector(".ghostty-terminal-input")).focus()')
    await wait(() => source.webContents.executeJavaScript('document.hasFocus()'), 'source input')
    const before = w.getBrowserTabModelSnapshot().ids
    probe.run(p.getNativeWindowHandle(), 'command-j', '')
    const created = await wait(() => w.getBrowserTabs().find(tab => !before.includes(tab.id)), 'Cmd+J created terminal')
    const guest = await wait(() => w.getBrowserTab(created.id)?.webContents, 'created contents')
    const terminalId = await wait(() => guest.executeJavaScript('document.querySelector("[data-terminal-session-state=running]")?.dataset.terminalSessionId'), 'new terminal PTY')
    const focus = await guest.executeJavaScript('({document:document.hasFocus(),input:document.activeElement?.classList.contains("ghostty-terminal-input")})')
    const after = w.getBrowserTabModelSnapshot()
    const entry = { source: source.id, created: created.id, active: after.activeTabId, focus, terminalId }
    result.cases.push(entry)
    assert.equal(after.activeTabId, created.id)
    assert.equal(after.ids.length, before.length + 1, 'one shortcut creates one terminal')
    const leaves = node => node.kind === 'leaf' ? [node] : node.children.flatMap(leaves)
    assert.equal(after.layout.slots.flatMap(slot => leaves(slot.root)).find(leaf => leaf.id === after.layout.focusedCellId)?.tabId,
      created.id, 'layout focus and active tab agree')
    await guest.executeJavaScript('window.__shortcutOutput="";window.browserShell.terminal.onData('+JSON.stringify(terminalId)+',event=>window.__shortcutOutput+=event.data);true')
    const webBefore = await web.webContents.executeJavaScript('document.getElementById("probe").value')
    if (!focus.document || !focus.input) { result.failures.push('native input not in selected terminal'); break }
    assert.equal(await source.webContents.executeJavaScript('document.hasFocus()'), false, 'source relinquishes keyboard focus')
    const marker = 'shortcut-input-' + result.cases.length
    entry.input = JSON.parse(probe.run(p.getNativeWindowHandle(), 'type', "printf '" + marker + "\\n'"))
    probe.run(p.getNativeWindowHandle(), 'local-key', 'enter')
    await wait(async () => (await guest.executeJavaScript('window.__shortcutOutput')).includes(marker), 'native input reached PTY')
    entry.typed = true
    assert.equal(await web.webContents.executeJavaScript('document.getElementById("probe").value'), webBefore, 'web field did not receive terminal input')
    const sessions = await e.ipcMain._invokeHandlers.get('browser-shell:terminal:list')({ sender: w.webContents, senderFrame: w.webContents.mainFrame }, {})
    entry.ptyPid = sessions.find(session => session.id === terminalId)?.pid
    assert(entry.ptyPid)
    await w.requestCloseBrowserTabsSession([created.id], { captureTabIds: [] }, (_id, _reload, reply) => reply(true), () => true)
  }
  return result
}

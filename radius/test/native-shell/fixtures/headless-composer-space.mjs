/* global process, setTimeout */
// Runs only inside the fixture-owned process/display; never sends global input.
export async function exerciseHeadlessComposerSpace({ origin }) {
  const { e, w, p, probe } = globalThis.__headlessProduct
  const assert = process.mainModule.require('node:assert/strict')
  const result = globalThis.__headlessComposerSpace = { input: [], spaces: [], failures: [] }
  const inspect = control => JSON.parse(probe.run(p.getNativeWindowHandle(), 'inspect', control))
  const wait = async (check, label, timeout = 4000) => {
    const end = Date.now() + timeout
    while (Date.now() < end) {
      const value = await check()
      if (value) return value
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    throw Error('Composer/Space timeout: ' + label)
  }
  await wait(() => inspect('radius.native-shell.new-tab').present, 'native shell')
  for (let index = 0; index < 12; index++) {
    const text = `rapidkeys${index}xyz`, start = performance.now()
    const command = JSON.parse(probe.run(p.getNativeWindowHandle(), 'command-t-and-type', text))
    const immediate = inspect('radius.omnibar.input')
    const milliseconds = performance.now() - start
    await wait(() => inspect('radius.omnibar.input').editing, 'input owner')
    // Also wait through initial query/selection work to catch a delayed reset.
    await new Promise(resolve => setTimeout(resolve, 40))
    const settled = inspect('radius.omnibar.input')
    result.input.push({ milliseconds, commandMilliseconds: command.commandMilliseconds,
      immediate: immediate.value, settled: settled.value,
      focused: immediate.editing === true, expected: text })
    if (immediate.value !== text || settled.value !== text || !immediate.editing) result.failures.push('input-' + index)
    probe.run(p.getNativeWindowHandle(), 'local-key', 'escape')
    await wait(() => !inspect('radius.omnibar.input').present, 'dismissed picker')
  }

  const url = origin + '/page/favicon-history'
  const historyTab = w.createBrowserTab({ url, active: true, partition: 'persist:profile-default' })
  await wait(() => historyTab.webContents && !historyTab.webContents.isLoading(), 'history page')
  const saved = await wait(async () => {
    const image = await historyTab.webContents.omnibox.getFaviconForPageUrl(url, 32)
    return image?.pngData?.length ? image : null
  }, 'Chromium saved favicon')
  assert(saved.pngData.length > 0)
  // Deterministic saved/typed history, independent of Chromium's visit scoring
  // for this fixture's single programmatic page opening.
  assert((await historyTab.webContents.session.importHistory([{ url, title: 'Headless /page/favicon-history',
    visitTime: Date.now(), transition: 'typed', typedCount: 4 }])).success)
  await w.requestCloseBrowserTabsSession([historyTab.id], { captureTabIds: [] }, (_id, _reload, reply) => reply(true), () => true)
  await wait(() => !w.getBrowserTabModelSnapshot().ids.includes(historyTab.id), 'closed history tab')
  try {
    probe.run(p.getNativeWindowHandle(), 'command-t-and-type', '')
    await wait(() => inspect('radius.omnibar.input').editing, 'history input owner')
    probe.run(p.getNativeWindowHandle(), 'type', origin + '/page/favicon-h')
    const image = await wait(() => {
      const value = JSON.parse(probe.run(p.getNativeWindowHandle(), 'history-icon', 'Headless /page/favicon-history'))
      return value.present ? value : null
    }, 'closed history suggestion')
    result.favicon = { historyTabClosed: true, ...image }
    // This checks the actual native row's saved green PNG, not just a payload
    // or the presence of a generic globe icon.
    if (!(image.green > 0.6 && image.red < 0.2 && image.blue < 0.4)) result.failures.push('history-favicon')
  } catch (error) { result.failures.push(String(error)) } finally {
    probe.run(p.getNativeWindowHandle(), 'local-key', 'escape')
  }

  const model = w.getBrowserTabModelSnapshot(), ids = model.ids.slice(0, 2)
  const layout = { slots: [{ id: 'creation-split', root: { kind: 'split', id: 'creation-root', axis: 'horizontal',
    sizes: [0.5, 0.5], children: ids.map(id => ({ kind: 'leaf', id: 'creation-cell-' + id, tabId: id })) } },
    ...model.layout.slots.filter(slot => slot.root.kind === 'leaf' && !ids.includes(slot.root.tabId))],
    activeSlotId: 'creation-split', focusedCellId: 'creation-cell-' + ids[0] }
  assert(w.applyBrowserTabModelTransaction({ expectedRevision: model.revision, operations: [
    { type: 'setLayout', anchorWcId: ids[0], layoutJson: JSON.stringify(layout) },
  ] }).success)
  w.setBrowserTabHighlighted(ids[0], true)
  assert.equal(w.getBrowserTabModelSnapshot().activeTabId, ids[0])
  await wait(() => inspect('radius.split-header.creation-cell-' + ids[0]).present, 'split source')
  const catalog = () => e.ipcMain._invokeHandlers.get('browser-shell:spaces:list')({ sender: w.webContents })
  const original = catalog()[0].id
  for (let cycle = 0; cycle < 3; cycle++) {
    probe.run(p.getNativeWindowHandle(), 'press', 'radius.native-shell.add-space')
    await wait(() => inspect('radius.native-shell.space-name').editing, 'Space name input')
    probe.run(p.getNativeWindowHandle(), 'type', 'Split creation ' + cycle)
    const before = new Set(e.BrowserWindow.getAllWindows().map(window => window.id)), start = performance.now()
    probe.run(p.getNativeWindowHandle(), 'press', 'radius.native-shell.create-space')
    try { await wait(() => !inspect('radius.native-shell.create-space').present, 'creation from splits') }
    catch (error) { result.failures.push(String(error)); probe.run(p.getNativeWindowHandle(), 'press', 'radius.native-shell.cancel-space'); break }
    result.spaces.push({ milliseconds: performance.now() - start })
    const target = e.BrowserWindow.getAllWindows().find(window => !before.has(window.id) && window.getBrowserTabs?.().length)
    assert(target, 'new Space has its own native runtime')
    await e.ipcMain._invokeHandlers.get('browser-shell:spaces:switch')({ sender: target.webContents }, original)
    await wait(() => inspect('radius.split-header.creation-cell-' + ids[0]).present, 'original split returned')
    assert.deepEqual(w.getBrowserTabModelSnapshot().layout, layout, 'Space creation preserves the source split')
  }
  result.hostBlocked = w.webContents.isLoadingMainFrame() && w.webContents.getURL() === ''
  assert(result.hostBlocked, 'regressions run without the host renderer')
  return result
}

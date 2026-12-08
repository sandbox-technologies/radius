// Diagnostic foreground transitions on an already-owned resident-load fixture.
// Setup, state auditing and capture are outside command/readiness timings.
const assert = require('node:assert/strict');
const leaves = node => node.kind === 'leaf' ? [node] : node.children.flatMap(leaves);
const layouts = [
  { name: 'horizontal-unequal', panes: 2, joins: [[0, 1, 'right', .3]] },
  { name: 'vertical-unequal', panes: 2, joins: [[0, 1, 'down', .65]] },
  { name: 'nested-left', panes: 3, joins: [[0, 1, 'right', .4], [0, 2, 'down', .35]] },
  { name: 'nested-right', panes: 3, joins: [[0, 1, 'right', .6], [1, 2, 'up', .4]] },
  { name: 'four-pane-grid', panes: 4, joins: [[0, 1, 'right', .5], [0, 2, 'down', .4], [1, 3, 'down', .6]] },
];

function validateLayout(model, expectedIds) {
  assert.deepEqual([...model.ids].sort((a,b)=>a-b), [...expectedIds].sort((a,b)=>a-b), 'exact live tab membership');
  const cells = model.layout.slots.flatMap(slot => leaves(slot.root));
  assert.equal(new Set(cells.map(cell => cell.id)).size, cells.length, 'unique cell identities');
  assert.deepEqual(cells.map(cell=>cell.tabId).sort((a,b)=>a-b), [...model.ids].sort((a,b)=>a-b), 'every tab appears exactly once');
  const check = node => {
    if (node.kind === 'leaf') return;
    assert.equal(node.kind, 'split');
    assert(['horizontal', 'vertical'].includes(node.axis));
    assert(node.children.length >= 2, 'no empty/single-child split after removal');
    assert.equal(node.sizes.length, node.children.length);
    assert(node.sizes.every(size => Number.isFinite(size) && size > 0));
    assert(Math.abs(node.sizes.reduce((a,b)=>a+b,0)-1)<1e-6, 'normalized proportions');
    node.children.forEach(check);
  };
  model.layout.slots.forEach(slot => check(slot.root));
  const active = model.layout.slots.find(slot => slot.id === model.layout.activeSlotId);
  assert(active, 'active slot survives');
  assert.equal(leaves(active.root).find(cell => cell.id === model.layout.focusedCellId)?.tabId, model.activeTabId, 'native active tab and focused cell agree');
  return active;
}

async function runResidentLayoutScenarios(ctx) {
  const { getWindow, command, selectSpace, baselines, count, origin, wait, frames, memory, capture } = ctx;
  const result = { cases: [], operations: [], captures: [], failures: [], boundary: 'main command dispatch through visible active-slot pages plus two rAFs; not physical input/pixels' };
  ctx.report.layoutTransitions = result;
  const model = () => getWindow().getBrowserTabModelSnapshot();
  const cell = id => model().layout.slots.flatMap(slot => leaves(slot.root)).find(cell => cell.tabId === id);
  const select = id => command({ type: 'select', target: { kind: 'tab', tabId: id }, focus: 'content' });
  const split = async (tabId, targetTabId, direction, size) => {
    const before = model();
    return command({ type: 'capability', capability: 'splits', command: 'split', argument: {
      tabId, targetTabId, direction, size, activeTab: 'anchor',
      expectedRevision: before.revision, expectedLayoutRevision: before.layoutRevision,
    } });
  };
  async function ready() {
    const current = model(), active = current.layout.slots.find(slot => slot.id === current.layout.activeSlotId);
    assert(active);
    await Promise.all(leaves(active.root).map(async leaf => {
      const page = getWindow().getBrowserTab(leaf.tabId).webContents;
      await wait(() => page.executeJavaScript("document.visibilityState==='visible' && innerWidth>0 && innerHeight>0"), 'visible surviving pane');
      await frames(page, 'layout transition ' + leaf.tabId);
    }));
  }
  let serial = 0;
  for (let round = 0; round < 3; round++) for (const plan of layouts) {
    const index = serial % count;
    await selectSpace(index);
    const base = baselines.get(index), baselineModel = model();
    const current = { serial: serial++, index, layout: plan.name,
      mode: ['active-pane-removal', 'background-pane-removal', 'whole-split-close'][round],
      ids: [], stages: [], passed: false };
    result.cases.push(current);
    const live = new Set(), documents = new Map();
    for (let n = 0; n < plan.panes; n++) {
      const receipt = await command({ type: 'capability', capability: 'tab-creation', command: 'open',
        argument: { url: origin + '/temporary/layout-' + current.serial + '-' + n } });
      const id = receipt.tabId;
      assert(Number.isSafeInteger(id) && !base.ids.includes(id), 'new fixture identity');
      current.ids.push(id); live.add(id);
      const page = getWindow().getBrowserTab(id).webContents;
      await wait(() => page.executeJavaScript('Boolean(document.querySelector("input"))').catch(()=>false), 'fixture input ready');
      documents.set(id, await page.executeJavaScript(`(()=>{const input=document.querySelector('input');input.value='layout-${current.serial}-${n}';input.focus();return {documentId:window.benchmarkDocumentId,draft:input.value}})()`));
    }
    for (const [a,b,direction,size] of plan.joins) await split(current.ids[a], current.ids[b], direction, size);
    await ready();
    const slot = model().layout.slots.find(slot => leaves(slot.root).some(leaf => leaf.tabId === current.ids[0]));
    assert.equal(leaves(slot.root).length, plan.panes);
    assert.equal(slot.root.axis, plan.joins[0][2] === 'down' ? 'vertical' : 'horizontal');
    if (plan.panes > 2) assert(slot.root.children.some(child => child.kind === 'split'), 'nested layout actually created');
    current.initialRoot = slot.root;

    async function audit(label, expectedActive) {
      const snapshot = model();
      validateLayout(snapshot, [...base.ids, ...live]);
      await wait(async () => {
        const projected = await getWindow().webContents.executeJavaScript('window.__browserShellBenchmark.snapshot().map(tab=>tab.tabId)');
        return JSON.stringify(projected) === JSON.stringify(snapshot.ids);
      }, label + ': renderer membership convergence');
      if (expectedActive !== undefined && snapshot.activeTabId !== expectedActive) {
        result.failures.push({ kind: 'selection', case: current.serial, index, layout: plan.name, label,
          expectedActiveTabId: expectedActive, activeTabId: snapshot.activeTabId,
          reason: 'native active pane changed away from the requested/remembered pane' });
      }
      for (const original of baselineModel.layout.slots) {
        const surviving = snapshot.layout.slots.find(slot => slot.id === original.id);
        assert.deepEqual(surviving, original, 'unrelated resident layout must not change');
      }
      for (const id of live) {
        const page = getWindow().getBrowserTab(id).webContents;
        assert.deepEqual(await page.executeJavaScript("({documentId:window.benchmarkDocumentId,draft:document.querySelector('input').value})"), documents.get(id), 'surviving document/draft');
      }
      const activePage = getWindow().getBrowserTab(snapshot.activeTabId).webContents;
      // Accumulate focus failures rather than abandoning every later layout.
      // This extra diagnostic grace is outside timings, never a product retry.
      const focusDeadline = performance.now() + 250;
      let focused = await activePage.executeJavaScript('document.hasFocus()');
      while (!focused && performance.now() < focusDeadline) {
        await frames(activePage, 'focus diagnostic');
        focused = await activePage.executeJavaScript('document.hasFocus()');
      }
      if (!focused) {
        result.failures.push({ kind: 'focus', case: current.serial, index, layout: plan.name, label,
          activeTabId: snapshot.activeTabId, focusedCellId: snapshot.layout.focusedCellId,
          reason: 'native selection committed but surviving page has no keyboard focus',
          pages: await Promise.all([...live].map(async id => ({ id,
            focused: await getWindow().getBrowserTab(id).webContents.executeJavaScript('document.hasFocus()') }))) });
        current.stages.push({ label, activeTabId: snapshot.activeTabId, focusedCellId: snapshot.layout.focusedCellId,
          remaining: [...live], inputPassed: false });
        return;
      }
      const state = await activePage.executeJavaScript("(()=>{const input=document.querySelector('input');input.focus();input.setSelectionRange(input.value.length,input.value.length);return input.value})()");
      activePage.sendInputEvent({ type: 'char', keyCode: 'q' });
      await wait(async () => await activePage.executeJavaScript("document.querySelector('input').value") === state + 'q', label + ': typed key reaches active page');
      // Restore only test text, never repair native selection or layout.
      await activePage.executeJavaScript(`document.querySelector('input').value=${JSON.stringify(state)}`);
      current.stages.push({ label, activeTabId: snapshot.activeTabId, focusedCellId: snapshot.layout.focusedCellId,
        revision: snapshot.revision, layoutRevision: snapshot.layoutRevision, remaining: [...live], inputPassed: true });
    }
    async function measure(label, action, closed = [], expectedActive) {
      const start = performance.now();
      const receipt = await action();
      const commandMs = performance.now() - start;
      for (const id of closed) { assert(!model().ids.includes(id), 'requested close committed'); live.delete(id); }
      await ready();
      result.operations.push({ case: current.serial, index, layout: plan.name, mode: current.mode, label,
        commandMs, readyMs: performance.now() - start, closed, receipt });
      await audit(label, expectedActive);
    }
    // Split fixture construction is not a user focus request. Start the
    // interaction series with the real selection/content-focus command.
    for (const id of current.ids) await measure('select-pane', () => select(id), [], id);
    await measure('resize-split', async () => {
      const before = model();
      assert.equal(ctx.resize(slot.root.id, 24), true, 'native resize accepted');
      await wait(() => model().layoutRevision !== before.layoutRevision, 'resize layout revision');
      return { layoutRevision: model().layoutRevision };
    }, [], current.ids.at(-1));
    // Actual settled window capture is deliberately excluded from the timing.
    if (round === 0) result.captures.push(await capture('layout-' + current.serial));
    await measure('switch-to-single', () => select(base.ids[2]), [], base.ids[2]);
    await measure('switch-back-to-split', () => select(current.ids.at(-1)), [], current.ids.at(-1));
    if (count > 1) {
      await selectSpace((index + 1) % count);
      await selectSpace(index, base.ids.length + live.size);
      await audit('Space round trip', current.ids.at(-1));
    }
    if (round === 2) {
      // Active close resolves its one target on main. Whole split deletion is
      // an explicit batch, not a guessed expansion of the active command.
      await measure('switch-then-close-active', async () => {
        await select(current.ids[0]);
        return command({ type: 'close-active' });
      }, [current.ids[0]]);
      await measure('close-remaining-split-batch', () => command({ type: 'close-tabs',
        tabIds: [...live], expectedRevision: model().revision }), [...live]);
    } else {
      const first = round === 0 ? model().activeTabId : current.ids[0];
      assert(live.has(first), 'active close still targets a fixture pane');
      if (round === 1) await select(base.ids[2]);
      await measure(round === 0 ? 'close-active-pane' : 'close-background-pane',
        () => command({ type: 'close-cell', tabId: first, cellId: cell(first).id }), [first], round === 1 ? base.ids[2] : undefined);
      result.captures.push(await capture('after-pane-close-' + current.serial));
      while (live.size) {
        const id = [...live].at(-1), last = live.size === 1;
        await measure(last ? 'switch-then-close-last-leaf' : 'switch-then-close-pane', async () => {
          await select(id);
          return command({ type: 'close-cell', tabId: id, cellId: cell(id).id });
        }, [id]);
      }
    }
    assert.deepEqual(model().ids, base.ids, 'close restores exact unrelated tab order');
    await select(base.ids[0]);
    await ctx.verify(index);
    await memory('layout-case-' + current.serial);
    current.passed = !result.failures.some(failure => failure.case === current.serial);
  }
  result.passed = result.failures.length === 0;
  return result;
}

module.exports = { layouts, leaves, validateLayout, runResidentLayoutScenarios };

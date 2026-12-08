import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

// Execute the actual hook callbacks without mounting its unrelated UI graph.
const source = readFileSync(new URL('../../src/renderer/features/tabs/hooks/use-contentview-runtime.ts', import.meta.url), 'utf8')
const ast = ts.createSourceFile('runtime.ts', source, ts.ScriptTarget.Latest, true)
const callbacks = new Map<string, string>()
function visit(node: ts.Node): void {
  if (ts.isVariableDeclaration(node) && node.initializer && ts.isCallExpression(node.initializer)
    && ['requestCloseTab', 'closeTab', 'closeActiveTab', 'closeTabBatch', 'closeOtherTabs', 'closeTabsToRight'].includes(node.name.getText(ast))) {
    callbacks.set(node.name.getText(ast), node.initializer.arguments[0].getText(ast))
  }
  if (ts.isCallExpression(node) && node.expression.getText(ast) === 'React.useEffect'
    && node.arguments[0]?.getText(ast).includes('hasManagedAnyTabRef.current')) {
    callbacks.set('emptyWindowEffect', node.arguments[0].getText(ast))
  }
  ts.forEachChild(node, visit)
}
visit(ast)
// The hook and content adapter now share the real main-session helpers. Run
// those bodies as well, retaining the transport spy and forbidden legacy calls.
const helperSource = ts.createSourceFile('window-session.ts', readFileSync(new URL(
  '../../src/renderer/browser-runtime/window-session.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
for (const node of helperSource.statements) {
  if (ts.isFunctionDeclaration(node) && node.name && ['closeMainWindowTab', 'closeMainWindowTabs'].includes(node.name.text)) {
    callbacks.set(node.name.text, node.getText(helperSource).replace(/^export\s+/, ''))
  }
}
assert(callbacks.has('closeMainWindowTab') && callbacks.has('closeMainWindowTabs'))

function fixture({ managed = true, result = { closed: true } as unknown, reject = false } = {}) {
  const calls: unknown[] = []
  const deps: Record<string, unknown> = {
    isMainOwnedWindow: () => managed,
    getMainWindowClient: () => ({ execute: async (command: unknown) => {
      calls.push(command)
      if (reject) throw Error('Main unavailable')
      return result
    } }),
    rendererTabCloseService: {
      closeOtherTabs: async (id: number) => { calls.push(['legacy-other', id]) },
      closeTabsToRight: async (id: number) => { calls.push(['legacy-right', id]) },
      closeTabs: async (ids: number[], options: unknown) => { calls.push(['legacy-batch', ids, options]); return result },
      closeTab: async () => { calls.push('legacy-close'); return true },
      requestCloseTab: async () => { calls.push('legacy-request'); return { closed: true } },
    },
    cancelActiveAddressBarForTabLifecycle: (reason: string) => calls.push(reason),
    manager: { list: () => { throw Error('Managed close must not select or repair from renderer handles') } },
    console: { warn: () => {} },
    window: { performance: { now: () => 0 } },
    closeWindowOnLastTab: true,
    managerSnapshot: { tabs: [] },
    hasManagedAnyTabRef: { current: true },
  }
  deps.window = { performance: { now: () => 0 }, close: () => calls.push('renderer-window-close') }
  function callback(name: string) {
    const body = callbacks.get(name)
    if (!body) return undefined
    const code = ts.transpileModule(`const callback = ${body};`, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
    }).outputText + '\nreturn callback'
    return new Function(...Object.keys(deps), code)(...Object.values(deps))
  }
  deps.closeMainWindowTab = callback('closeMainWindowTab')
  deps.closeMainWindowTabs = callback('closeMainWindowTabs')
  deps.requestCloseTab = callback('requestCloseTab')
  return { calls, request: deps.requestCloseTab as (id: number) => Promise<{ closed: boolean }>,
    other: callback('closeOtherTabs') as (id: number) => Promise<void>,
    right: callback('closeTabsToRight') as (id: number) => Promise<void>,
    batch: callback('closeTabBatch') as (ids: number[], label: string, revision?: number, next?: number) => Promise<unknown>,
    close: callback('closeTab') as (id: number) => Promise<boolean>,
    active: callback('closeActiveTab') as () => Promise<boolean>,
    emptyWindowEffect: callback('emptyWindowEffect') as () => void }
}

for (const [callback, type] of [['other', 'close-other'], ['right', 'close-right']] as const) {
  test(`managed ${type} sends only native intent and never repairs selection or retries`, async () => {
    const f = fixture()
    await f[callback](42)
    assert.deepEqual(f.calls, [{ type, tabId: 42 }])
    const rejected = fixture({ reject: true })
    await assert.rejects(rejected[callback](42), /Main unavailable/)
    assert.deepEqual(rejected.calls, [{ type, tabId: 42 }])
    const legacy = fixture({ managed: false })
    await legacy[callback](42)
    assert.deepEqual(legacy.calls, [[`legacy-${callback}`, 42]])
  })
}

test('managed close delegates to main without legacy undo or renderer mutation', async () => {
  const f = fixture()
  assert.equal(await f.close(42), true)
  assert.deepEqual(f.calls, [{ type: 'close', tabId: 42 }])
})

test('managed active close sends semantic intent without a renderer-selected identity', async () => {
  const f = fixture()
  assert.equal(await f.active(), true)
  assert.deepEqual(f.calls, [{ type: 'close-active' }, 'close-active-tab'])
})

test('cancelled managed close leaves editing and selection untouched', async () => {
  const f = fixture({ result: { closed: false } })
  assert.equal(await f.close(42), false)
  assert.equal(await f.active(), false)
  assert.deepEqual(f.calls, [{ type: 'close', tabId: 42 }, { type: 'close-active' }])
})

test('managed close rejection never retries through the renderer', async () => {
  const f = fixture({ reject: true })
  await assert.rejects(f.close(42), /Main unavailable/)
  assert.equal(await f.active(), false)
  assert.deepEqual(f.calls, [{ type: 'close', tabId: 42 }, { type: 'close-active' }])
})

test('malformed main close receipts fail explicitly without predicting success', async () => {
  for (const result of [null, {}, { closed: 'yes' }]) {
    const f = fixture({ result })
    await assert.rejects(f.close(42), /close receipt/i)
    assert.equal(await f.active(), false)
    assert.deepEqual(f.calls, [{ type: 'close', tabId: 42 }, { type: 'close-active' }])
  }
})

test('non-managed windows retain their explicit renderer close service', async () => {
  const f = fixture({ managed: false })
  assert.equal(await f.close(42), true)
  assert.deepEqual(f.calls, ['legacy-request'])
})

test('managed context-menu close returns the native acceptance receipt', async () => {
  const f = fixture({ result: { closed: false, reason: 'beforeunload' } })
  assert.deepEqual(await f.request(42), { closed: false, reason: 'beforeunload' })
  assert.deepEqual(f.calls, [{ type: 'close', tabId: 42 }])
  assert.match(source, /removeTab: requestCloseTab/)
})

test('a late empty projection cannot close a managed window from React', () => {
  const managed = fixture()
  managed.emptyWindowEffect()
  assert.deepEqual(managed.calls, [])
  const standalone = fixture({ managed: false })
  standalone.emptyWindowEffect()
  assert.deepEqual(standalone.calls, ['renderer-window-close'])
})

test('managed batch sends one fenced command and returns a partial native receipt without repair', async () => {
  const result = { closedTabIds: [4], blockedTabIds: [5, 6], ids: [5, 6], activeTabId: 6,
    acceptedRevision: 9, acceptedLayoutRevision: 3, results: { 4: { closed: true }, 5: { closed: false } } }
  const f = fixture({ result })
  assert.equal(await f.batch([4, 5, 6], 'test', 8), result)
  assert.deepEqual(f.calls, [{ type: 'close-tabs', tabIds: [4, 5, 6], expectedRevision: 8 }])
})

test('managed batch rejects renderer successor selection and never retries an IPC rejection', async () => {
  const f = fixture({ reject: true })
  await assert.rejects(f.batch([4], 'test', undefined, 5), /successor/)
  assert.deepEqual(f.calls, [])
  await assert.rejects(f.batch([4], 'test'), /Main unavailable/)
  assert.deepEqual(f.calls, [{ type: 'close-tabs', tabIds: [4] }])
})

test('managed batch rejects malformed acceptance instead of manufacturing closed ids', async () => {
  for (const result of [null, {}, { closedTabIds: [4], blockedTabIds: [] }]) {
    await assert.rejects(fixture({ result }).batch([4], 'test'), /batch close receipt/)
  }
})

test('non-managed batch preserves its explicit close service options', async () => {
  const f = fixture({ managed: false })
  await f.batch([4], 'test', 8, 5)
  assert.deepEqual(f.calls, [['legacy-batch', [4], { causeLabel: 'test', expectedRevision: 8, nextActiveTabId: 5 }]])
})

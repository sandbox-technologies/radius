import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

const source = ts.createSourceFile('index.ts', readFileSync(new URL('../../src/main/index.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
function load(name: string, globals: Record<string, unknown>) {
  const declaration = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name)
  assert(declaration, name)
  const code = ts.transpileModule(declaration.getText(source), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  return vm.runInNewContext(`${code}\n${name}`, globals)
}

for (const saved of [false, true]) for (const speculative of [false, true]) {
  test(`new retained runtime defers content until presentation: saved=${saved} speculative=${speculative}`, () => {
    let received: Record<string, unknown> | undefined
    const create = load('createSpaceRuntime', {
      beginSpaceOperation: () => ({ finish: () => {} }),
      createdSpaceDrafts: new Map(),
      spaceRegistry: { get: () => ({ profileId: 'profile' }) },
      spaceSessionReference: () => ({ sessionId: 'source' }),
      getSpaceSessionRouter: () => ({ select: () => ({ reference: { sessionId: 'target' },
        saved: saved ? { id: 'target', tabs: [{ id: 1 }], groups: [], activeTabId: 1 } : null }) }),
      profileSpaceHost: () => ({ getNormalBounds: () => ({ x: 0, y: 0, width: 1000, height: 800 }) }),
      createAndRegisterManagedWindow: (options: Record<string, unknown>) => { received = options; return { id: 2 } },
    })
    create('space', { id: 1 }, speculative)
    assert.equal(received?.restoreContentPolicy, 'inactive-space')
    assert.equal(received?.show, false)
    assert.equal(received?.prewarmSpace, speculative)
  })
}

test('managed window forwards policy without inferring it from hidden-window setup', () => {
  const create = load('createManagedWindow', {
    resolveProfileId: () => 'profile', profileRegistry: { getProfile: () => ({ partition: 'profile' }) },
    // The neutral-host integration forwards this resolver to createBrowserWindow.
    // It is unrelated to selecting the restore loading policy under test.
    profileSpaceHost: (window: unknown) => window,
    startupDebug: () => {}, createBrowserWindow: (options: unknown) => options,
  })
  assert.equal(create({ restoreContentPolicy: 'inactive-space', show: false }).restoreContentPolicy, 'inactive-space')
  assert.equal(create({ show: false }).restoreContentPolicy, undefined,
    'Foreground roots and diagnostic hidden launches retain the default foreground policy')
})

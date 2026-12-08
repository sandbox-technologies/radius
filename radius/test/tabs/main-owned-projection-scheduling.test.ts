import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

// Execute the production callback without mounting React or providing vsync.
const source = readFileSync(new URL('../../src/renderer/features/tabs/hooks/use-contentview-runtime.ts', import.meta.url), 'utf8')
const ast = ts.createSourceFile('runtime.ts', source, ts.ScriptTarget.Latest, true)
let callback = ''
function visit(node: ts.Node): void {
  if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'scheduleCompactNativeMutationProjection') {
    assert.ok(node.initializer && ts.isCallExpression(node.initializer))
    callback = node.initializer.arguments[0]!.getText(ast)
  }
  ts.forEachChild(node, visit)
}
visit(ast)
assert.ok(callback)
const code = ts.transpileModule('return (' + callback + ')', {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText

function fixture(managed: boolean) {
  const pending = { current: false }, last = { current: 0 }, frame = { current: null as number | null }
  const microtasks: Array<() => void> = [], frames: Array<() => void> = [], reasons: string[] = []
  let now = 1
  const environment = {
    compactNativeMutationProjectionPendingRef: pending,
    compactNativeMutationProjectionLastAckAtRef: last,
    compactNativeMutationProjectionFrameRef: frame,
    isMainOwnedWindow: () => managed,
    enqueueWindowProjection: (task: () => void) => microtasks.push(task),
    flushCompactNativeMutationProjection: (reason: string) => {
      if (!pending.current) return
      pending.current = false
      reasons.push(reason)
    },
    window: { performance: { now: () => now }, requestAnimationFrame: (task: () => void) => frames.push(task) },
    browserPresentation: { getLatest: () => ({ tabs: [] }) },
    recordBenchmarkDuration: () => {},
    COMPACT_NATIVE_MUTATION_PROJECTION_QUIET_MS: 4,
    COMPACT_NATIVE_MUTATION_PROJECTION_MAX_WAIT_MS: 100,
  }
  const schedule = new Function(...Object.keys(environment), code)(...Object.values(environment)) as () => void
  return { schedule, microtasks, frames, reasons, pending, advance: () => { now = 20 } }
}

test('managed projections publish a background burst without any renderer animation frame', () => {
  const f = fixture(true)
  f.schedule(); f.schedule()
  assert.equal(f.frames.length, 0)
  assert.equal(f.pending.current, true)
  for (const task of f.microtasks) task()
  assert.deepEqual(f.reasons, ['main-session-task'])
  assert.equal(f.pending.current, false)
})

test('a cancelled managed projection does not publish from an already queued window task', () => {
  const f = fixture(true)
  f.schedule()
  f.pending.current = false
  for (const task of f.microtasks) task()
  assert.deepEqual(f.reasons, [])
})

test('nonmanaged compatibility retains its frame-coalesced presentation', () => {
  const f = fixture(false)
  f.schedule(); f.schedule()
  assert.equal(f.microtasks.length, 0)
  assert.equal(f.frames.length, 1)
  f.advance(); f.frames[0]!()
  assert.deepEqual(f.reasons, ['animation-frame'])
})

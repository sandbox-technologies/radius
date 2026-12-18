import * as windowLifetime from '../../src/main/browser-runtime/window-lifetime.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import type { CanonicalRadiusAgentEvent } from '@inspector/chat-core'
import * as controller from '../../src/main/features/browser-harness/cursor/live-cursor-controller.ts'
import type { BrowserHarnessCursorNativeMoveRequest } from '../../src/shared/browser-harness/cursor-contracts.ts'
import * as contracts from '../../src/shared/browser-harness/cursor-contracts.ts'
import * as motion from '../../src/shared/ui-motion.ts'

const compile = (source: string) => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const cursorSource = readFileSync(new URL('../../src/main/features/browser-harness/cursor/browser-harness-cursor.ts', import.meta.url), 'utf8')
const serviceSource = ts.createSourceFile('chat-turn-service.ts', readFileSync(new URL(
  '../../src/main/lib/chat/chat-turn-service.ts', import.meta.url,
), 'utf8'), ts.ScriptTarget.Latest, true)
// Exercise the actual common chat fan-out method without booting unrelated
// provider processes, databases, telemetry clients, and Electron singletons.
const service = serviceSource.statements.find((node): node is ts.ClassDeclaration =>
  ts.isClassDeclaration(node) && node.name?.text === 'ChatTurnService')!
const fanOut = service.members.find(node => node.name?.getText(serviceSource) === 'persist')!
const fanOutSource = compile(`class ChatFanOut { ${fanOut.getText(serviceSource)} }; exports.ChatFanOut = ChatFanOut`)

function fixture() {
  const lease = { requestId: 'request', turnId: 'turn', token: 'fixture-only' }
  const host = Object.assign(new EventEmitter(), { id: 1, isDestroyed: () => false, send: () => {} })
  const target = Object.assign(new EventEmitter(), { id: 42, isDestroyed: () => false, getZoomFactor: () => 1 })
  const window = Object.assign(new EventEmitter(), { id: 8, getNativeWindowHandle: () => Buffer.alloc(0) })
  const shown: BrowserHarnessCursorNativeMoveRequest[] = []
  const hidden: string[] = []
  const dependencies: Record<string, unknown> = {
    '../../../browser-runtime/window-lifetime': windowLifetime,
    electron: { webContents: { fromId: () => target } },
    '@shared/browser-harness/cursor-contracts': contracts,
    '@shared/ui-motion': motion,
    './live-cursor-controller': controller,
    '../rpc/browser-harness-turn-registry.ts': { registerBrowserHarnessTurn: () => {}, unregisterBrowserHarnessTurn: () => {} },
    '../preview/agent-browser-preview.ts': { endAgentBrowserPreview: () => {} },
    '@main/features/browser-harness/cursor/native-browser-harness-cursor-bridge': {
      getNativeBrowserHarnessCursorBridge: () => ({ isAvailable: () => true,
        moveCursor: (_id: string, _handle: Buffer, payload: BrowserHarnessCursorNativeMoveRequest) => { shown.push(payload); return true },
        hideCursor: (id: string) => { hidden.push(id); return true },
      }),
    },
    '@main/features/native-shell/native-browser-shell': {
      getNativeBrowserShellCursorPresentation: () => ({ window, sender: host,
        viewport: { x: 250, y: 80, width: 800, height: 600 }, accentColor: '#7DAFEF' }),
      subscribeNativeBrowserShellPresentation: () => () => {},
    },
  }
  const cursor = {} as typeof import('../../src/main/features/browser-harness/cursor/browser-harness-cursor.ts')
  vm.runInNewContext(compile(cursorSource), { exports: cursor, clearTimeout,
    require: (name: string) => {
      assert.ok(name in dependencies, `Unexpected dependency: ${name}`)
      return dependencies[name]
    },
  })
  const exports = {} as { ChatFanOut: new () => { persist(active: unknown, events: CanonicalRadiusAgentEvent[]): void } }
  const noOp = () => {}
  vm.runInNewContext(fanOutSource, { exports,
    noteTurnActivity: noOp, turnStallContext: noOp, reportTurnStall: noOp,
  })
  const broadcast = Object.assign(new exports.ChatFanOut(), {
    journal: { appendEvents: noOp },
    host: {
      hasDesktop: () => true,
      emitHostEffect(effect: { type: string; turnId: string; label: string }) {
        if (effect.type !== 'cursor') return
        assert.equal(effect.turnId, lease.turnId)
        cursor.setBrowserHarnessCursorLabel(lease, effect.label)
      },
    },
  })
  cursor.registerBrowserHarnessCursorTurn(lease, host as never)
  const active = { controlLease: lease, turnId: lease.turnId, host: { privateBrowsing: true } }
  let seq = 0
  const emit = (kind: CanonicalRadiusAgentEvent['kind'], payload: Record<string, unknown> = {}, turnId = lease.turnId) => {
    const event = { kind, payload, turnId, seq: ++seq } as CanonicalRadiusAgentEvent
    broadcast.persist(active, [event])
  }
  return { cursor, lease, emit, shown, hidden, host,
    get last() { return shown.at(-1)! },
    move: (title?: string) => cursor.updateBrowserHarnessCursorActivity(lease, 42, {
      action: 'click', point: { x: 100, y: 80 },
    }, title),
  }
}

test('chat fan-out holds the last task through assistant messages until the next task arrives', () => {
  const f = fixture()
  const title = 'Rename task to Share the recording'
  f.emit('tool.started', { toolName: 'browser_run', label: 'browser_run', args: { title } })
  assert.equal(f.shown.length, 0, 'A label alone does not create a cursor')
  f.move()
  assert.equal(f.last.label, title, 'The first browser input retains the preceding tool title')
  f.emit('tool.started', { args: { title: 'Other tab' } }, 'foreign-turn')
  assert.equal(f.last.label, title, 'A foreign tool must not replace this task label')
  assert.equal(f.last.accentColor, '#7DAFEF')
  const count = f.shown.length
  for (const [kind, payload] of [
    ['tool.completed', { toolName: 'browser_run', label: 'Renamed task' }],
    ['tool.output.delta', { label: 'Saved checkpoint' }],
    ['tool.started', { toolName: 'tab.checkpoint', args: { title: 'Checkpoint receipt' } }],
    ['tool.completed', { toolName: 'tab.checkpoint' }],
    ['system.notice', { message: 'Receipt written' }],
    ['reasoning.delta', { text: 'Internal reasoning' }],
    ['message.started', { role: 'assistant' }],
    ['message.delta', { role: 'assistant', text: 'The task has been renamed.' }],
    ['message.started', {}],
    ['message.delta', { text: 'Here are the results.' }],
    ['message.completed', { role: 'assistant', text: 'Previous message receipt' }],
    ['message.delta', { role: 'user', text: 'User input' }],
  ] as const) f.emit(kind, payload)
  assert.equal(f.shown.length, count, 'Completions, receipts and assistant messages do not repaint the label')
  f.emit('tool.started', { toolName: 'browser_run', args: { title: 'Check completed tasks' } })
  assert.equal(f.last.label, 'Check completed tasks')
  f.move(title)
  assert.equal(f.last.label, 'Check completed tasks', 'Older input cannot overwrite the new title')
  f.emit('message.delta', { role: 'assistant', text: 'The task has been renamed.' })
  assert.equal(f.last.label, 'Check completed tasks')
  f.move(title)
  assert.equal(f.last.label, 'Check completed tasks', 'Older input cannot overwrite the retained task while the assistant streams')
  const streamingCount = f.shown.length
  f.emit('message.delta', { role: 'assistant', text: ' Here are the results.' })
  assert.equal(f.shown.length, streamingCount, 'Text deltas do not repeatedly repaint the same label')
  f.emit('tool.started', { label: 'Verify active tasks' })
  assert.equal(f.last.label, 'Verify active tasks')
  f.emit('message.started', { role: 'assistant' })
  assert.equal(f.last.label, 'Verify active tasks')
  assert.equal(f.last.accentColor, '#7DAFEF')
})

test('nested RPC titles persist, and released, disposed or foreign turns cannot resurrect a cursor', () => {
  const f = fixture()
  f.emit('tool.started', { toolName: 'functions.exec' })
  f.cursor.setBrowserHarnessCursorLabel(f.lease, 'Inspect page controls')
  f.move()
  assert.equal(f.last.label, 'Inspect page controls')
  f.emit('tool.completed', { toolName: 'functions.exec' })
  assert.equal(f.last.label, 'Inspect page controls')
  f.emit('message.delta', { text: 'Another turn' }, 'foreign-turn')
  assert.equal(f.last.label, 'Inspect page controls')
  f.cursor.hideBrowserHarnessCursorForLease(f.lease)
  const count = f.shown.length
  f.emit('message.delta', { text: 'Released target' })
  assert.equal(f.shown.length, count)
  f.cursor.unregisterBrowserHarnessCursorTurn(f.lease)
  f.emit('tool.started', { label: 'Late tool event' })
  f.move()
  assert.equal(f.shown.length, count)
})

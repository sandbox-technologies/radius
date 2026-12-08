import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test, { type TestContext } from 'node:test'
import { JSDOM } from 'jsdom'
import { Terminal, instantiateGhostty } from '../../../packages/ghostty-terminal/src/index.ts'
import { applyRetainedViewSnapshot, type RetainedTerminalView } from '../../src/renderer/features/terminal/terminal-view-retention.ts'
import type { BrowserShellTerminalSnapshot } from '../../src/shared/terminal/contracts.ts'
import { TerminalReplayBuffer } from '../../src/main/lib/terminal/terminal-replay-buffer.ts'
import { TerminalOutputBatcher } from '../../src/main/lib/terminal/terminal-output-batcher.ts'

async function fixture(t: TestContext, scale = 1, dpr = 1) {
  const dom = new JSDOM('<div id="terminal"></div>', { pretendToBeVisual: true })
  const { window } = dom
  const saved = new Map<string, PropertyDescriptor | undefined>()
  for (const [name, value] of Object.entries({ window, document: window.document, navigator: window.navigator,
    HTMLElement: window.HTMLElement, Node: window.Node, WheelEvent: window.WheelEvent,
    AbortController: window.AbortController, IntersectionObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (): number => 1, cancelAnimationFrame: (): void => {},
  })) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { configurable: true, value })
  }
  Object.defineProperty(window, 'devicePixelRatio', { value: dpr })
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  window.HTMLElement.prototype.checkVisibility = function () { return this.isConnected && !this.hidden }
  window.HTMLCanvasElement.prototype.getContext = (() => new Proxy({
    measureText: () => ({ width: 8, fontBoundingBoxAscent: 10, fontBoundingBoxDescent: 3 }),
  }, { get: (target, key) => Reflect.get(target, key) ?? (() => {}) })) as unknown as typeof window.HTMLCanvasElement.prototype.getContext
  window.HTMLCanvasElement.prototype.getBoundingClientRect = () => ({
    x: 10, y: 6, left: 10, top: 6, width: 640 * scale, height: 360 * scale,
    right: 10 + 640 * scale, bottom: 6 + 360 * scale, toJSON() {},
  })
  const { ghostty } = await instantiateGhostty(await readFile(new URL('../../../packages/ghostty-terminal/assets/ghostty-vt.wasm', import.meta.url)))
  const terminal = new Terminal({ ghostty, cols: 80, rows: 24 })
  const host = window.document.getElementById('terminal')!
  terminal.open(host)
  const canvas = host.querySelector('canvas')!
  let data = '', response = ''
  terminal.onData(value => { data += value })
  terminal.onResponse(value => { response += value })
  t.after(() => {
    terminal.dispose(); window.close()
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    }
  })
  return { terminal, window, canvas,
    output(value: string) { response = ''; terminal.write(value); return response },
    mouse(type: string, x: number, y: number, init: MouseEventInit = {}, outside = false) {
      data = ''
      ;(outside ? window.document.body : canvas).dispatchEvent(new window.MouseEvent(type, {
        clientX: 10 + x * scale, clientY: 6 + y * scale, bubbles: true, cancelable: true, ...init,
      }))
      return data
    },
    wheel(x: number, y: number, deltaX: number, deltaY: number) {
      data = ''
      canvas.dispatchEvent(new window.WheelEvent('wheel', { clientX: 10 + x * scale, clientY: 6 + y * scale,
        deltaX, deltaY, bubbles: true, cancelable: true }))
      return data
    },
  }
}

for (const visible of [true, false]) for (const alternate of [true, false]) test(`cancelled queued resize restores the grid (visible=${visible}, alternate=${alternate})`, async t => {
  const { terminal, window } = await fixture(t)
  if (alternate) terminal.write('\x1b[?1049h')
  terminal.setVisible(visible)
  const view = { terminal, opened: true, host: window.document.createElement('div'), snapshot: null } as unknown as RetainedTerminalView
  const snapshot = (cols: number) => ({ id: 'same-session', cols, rows: cols === 40 ? 12 : 24, state: 'running' }) as BrowserShellTerminalSnapshot
  terminal.enqueueOutput('before resize')
  applyRetainedViewSnapshot(view, snapshot(40))
  applyRetainedViewSnapshot(view, snapshot(80))
  await terminal.flushOutput()
  assert.equal(terminal.cols, 80, 'return-to-original must not be dropped against the unparsed grid')
  assert.equal(terminal.rows, 24)
  assert(terminal.wasmTerm!.getLine(0)!.map(cell => String.fromCodePoint(cell.codepoint || 32)).join('').startsWith('before resize'))
})

test('Unicode output survives the cooperative parser slice boundary', async t => {
  const { terminal } = await fixture(t)
  terminal.enqueueOutput('\r'.repeat(16 * 1024 - 1) + '😀END')
  await terminal.flushOutput()
  assert.equal(terminal.wasmTerm!.getLine(0)![0].codepoint, 0x1f600)
})

test('Unicode output survives separate IPC batches without replacing the emoji', async t => {
  const { terminal } = await fixture(t)
  const batcher = new TerminalOutputBatcher(data => terminal.enqueueOutput(data), { maxBatchChars: 4 })
  batcher.enqueue('\r\r')
  batcher.enqueue('a😀b😀END')
  batcher.flush()
  await terminal.flushOutput()
  assert.equal(terminal.wasmTerm!.getLine(0)![1].codepoint, 0x1f600)
})

test('reopening from a bounded replay never paints half of a Unicode character', async t => {
  const { terminal } = await fixture(t)
  const replay = new TerminalReplayBuffer(4)
  replay.append('😀END')
  terminal.write(replay.snapshot().data)
  const text = terminal.wasmTerm!.getLine(0)!.map(cell => String.fromCodePoint(cell.codepoint || 32)).join('').trimEnd()
  assert.equal(text, 'END')
})

test('replay catch-up completes a Unicode character split during subscription', async t => {
  const { terminal } = await fixture(t)
  const replay = new TerminalReplayBuffer(32)
  replay.append('A\ud83d')
  const snapshot = replay.snapshot()
  terminal.write(snapshot.data)
  replay.append('\ude00B')
  terminal.write(replay.dataSince(snapshot.cursor))
  assert.equal(terminal.wasmTerm!.getLine(0)![1].codepoint, 0x1f600)
})

test('resetting during output notification cancels stale output and resize work', async t => {
  const { terminal } = await fixture(t)
  const observer = terminal.onOutput(() => {
    observer.dispose()
    terminal.reset()
    terminal.enqueueOutput('replacement')
  })
  terminal.enqueueOutput('old')
  terminal.resize(40, 12)
  terminal.enqueueOutput('discarded')
  await terminal.flushOutput()
  await terminal.flushOutput() // reset resolves old waiters; now wait on the new epoch
  assert.equal(terminal.cols, 80)
  assert.equal(terminal.pendingOutputCharacters, 0)
  const text = terminal.wasmTerm!.getLine(0)!.map(cell => String.fromCodePoint(cell.codepoint || 32)).join('').trimEnd()
  assert.equal(text, 'replacement')
})

test('closing during output notification cancels the old queue without negative accounting', async t => {
  const { terminal } = await fixture(t)
  terminal.onOutput(() => terminal.dispose())
  terminal.enqueueOutput('close now')
  terminal.resize(40, 12)
  terminal.enqueueOutput('stale')
  await terminal.flushOutput()
  assert.equal(terminal.pendingOutputCharacters, 0)
})

test('queued output and repeated grid changes retain their stream order', async t => {
  const { terminal } = await fixture(t)
  terminal.resize(27, 12)
  const events: string[] = []
  terminal.onOutput(() => events.push(`output:${terminal.cols}`))
  terminal.onResize(({ cols }) => events.push(`resize:${cols}`))
  terminal.enqueueOutput('KEEP_OUTPUT\r\n\x1b]133;A\x07devuser@radius-workstation1 ~ % ')
  terminal.resize(34, 12)
  terminal.enqueueOutput('\r\r\x1b[A\x1b[J\x1b]133;A\x07devuser@radius-workstation1 ~ % ')
  // Returning to the current public size must not bypass a queued resize.
  terminal.resize(27, 12)
  terminal.write('\r\r\x1b[J\x1b]133;A\x07devuser@radius-workstation1 ~ % ')
  await terminal.flushOutput()
  assert.deepEqual(events, ['output:27', 'resize:34', 'output:34', 'resize:27', 'output:27'])
  assert.equal(terminal.cols, 27)
  const text = terminal.wasmTerm!.getLine(0)!.map(cell => String.fromCodePoint(cell.codepoint || 32)).join('')
  assert(text.startsWith('KEEP_OUTPUT'))
})

test('terminal-browser negotiates size and pixel mouse mode through real WASM responses', async t => {
  const f = await fixture(t)
  assert.equal(f.output('\x1b[14t\x1b[16t\x1b[18t'), '\x1b[4;360;640t\x1b[6;15;8t\x1b[8;24;80t')
  assert.equal(f.output('\x1b[?1016$p'), '\x1b[?1016;2$y')
  assert.equal(f.output('\x1b[?1016h\x1b[?1016$p'), '\x1b[?1016;1$y')
  assert.equal(f.output('\x1b[?1016l\x1b[?1016$p'), '\x1b[?1016;2$y')
  assert.equal(f.output('\x1b[?9999$p\x1b[?2026$p'), '\x1b[?9999;0$y\x1b[?2026;0$y', 'do not falsely advertise unimplemented modes')
  f.terminal.resize(100, 30)
  assert.equal(f.output('\x1b[14t\x1b[18t'), '\x1b[4;450;800t\x1b[8;30;100t')
})

test('in-band size reports keep terminal-browser in sync after grid and font changes', async t => {
  const f = await fixture(t)
  assert.equal(f.output('\x1b[?2048$p\x1b[?2048h'), '\x1b[?2048;2$y\x1b[48;24;80;360;640t')
  const reports: string[] = []
  f.terminal.onResponse(data => reports.push(data))
  f.terminal.resize(100, 30)
  assert.deepEqual(reports, ['\x1b[48;30;100;450;800t'])
  f.terminal.wasmTerm!.setCellSize(8, 15)
  assert.equal(f.terminal.wasmTerm!.readResponse(), null, 'idempotent paints do not loop size reports')
  f.terminal.wasmTerm!.setCellSize(10, 20)
  assert.equal(f.terminal.wasmTerm!.readResponse(), '\x1b[48;30;100;600;1000t')
  f.output('\x1b[?2048l')
  reports.length = 0
  f.terminal.resize(90, 20)
  assert.deepEqual(reports, [], 'disabled reporting emits nothing on resize')
})

for (const [scale, dpr] of [[1, 1], [1, 2], [0.8, 1.25], [1.25, 2]]) {
  test(`pixel clicks stay exact at CSS scale ${scale}, DPR ${dpr}`, async t => {
    const f = await fixture(t, scale, dpr)
    f.output('\x1b[?1003h\x1b[?1016h')
    for (const [x, y] of [[0, 0], [7.8, 14.9], [8.1, 15.2], [317.5, 217.5], [639, 359]]) {
      const position = `${Math.floor(x) + 1};${Math.floor(y) + 1}`
      assert.equal(f.mouse('mousedown', x, y), `\x1b[<0;${position}M`)
      assert.equal(f.mouse('mouseup', x, y), `\x1b[<0;${position}m`)
      assert.equal(f.mouse('mousemove', x, y), `\x1b[<35;${position}M`)
    }
    f.output('\x1b[?1016l\x1b[?1006h')
    assert.equal(f.mouse('mousedown', 19, 37), '\x1b[<0;3;3M', 'legacy SGR remains cell-based')
  })
}

test('wheel events reach full-screen mouse-aware apps, not alternate-screen arrow scrolling', async t => {
  const f = await fixture(t)
  f.output('\x1b[?1049h\x1b[?1003h\x1b[?1016h')
  assert.equal(f.wheel(101, 202, 0, 80), '\x1b[<65;102;203M')
  assert.equal(f.wheel(101, 202, 0, -80), '\x1b[<64;102;203M')
  assert.equal(f.wheel(101, 202, -80, 0), '\x1b[<66;102;203M')
  assert.equal(f.wheel(101, 202, 80, 0), '\x1b[<67;102;203M')
  assert.equal(f.wheel(101, 202, 0, 0), '')
  f.output('\x1b[?1003l')
  assert.equal(f.wheel(101, 202, 0, 66), '\x1b[B\x1b[B', 'non-mouse TUI fallback remains available')
})

test('mouse modifiers, drag outside the terminal and release retain correct state', async t => {
  const f = await fixture(t)
  f.output('\x1b[?1002h\x1b[?1016h')
  assert.equal(f.mouse('mousemove', 20, 20), '')
  assert.equal(f.mouse('mousedown', 20, 20, { shiftKey: true, altKey: true, ctrlKey: true }), '\x1b[<28;21;21M')
  assert.equal(f.mouse('mousemove', 1000, 1000, {}, true), '\x1b[<32;640;360M')
  assert.equal(f.mouse('mouseup', 1000, 1000, {}, true), '\x1b[<0;640;360m')
  assert.equal(f.mouse('mousemove', 20, 20), '')
  assert.equal(f.mouse('mouseup', 20, 20), '', 'no spurious release from another view')
})

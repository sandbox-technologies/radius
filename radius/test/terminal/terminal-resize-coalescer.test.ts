import assert from 'node:assert/strict'
import test from 'node:test'
import { TerminalResizeCoalescer, TERMINAL_RESIZE_COALESCE_MS } from '../../src/main/lib/terminal/terminal-resize-coalescer.ts'

function fixture() {
  const applied: Array<{ cols: number; rows: number }> = []
  const callbacks: Array<() => void> = []
  const delays: number[] = []
  const coalescer = new TerminalResizeCoalescer(grid => applied.push(grid), (callback, delay) => {
    let cancelled = false
    delays.push(delay)
    callbacks.push(() => { if (!cancelled) callback() })
    return () => { cancelled = true }
  })
  return { coalescer, applied, callbacks, delays }
}

test('rapid speculative grids collapse to the latest PTY size without resetting the deadline', () => {
  const { coalescer, applied, callbacks, delays } = fixture()
  coalescer.request({ cols: 61, rows: 21 })
  coalescer.request({ cols: 27, rows: 47 })
  assert.deepEqual(applied, [])
  assert.deepEqual(delays, [TERMINAL_RESIZE_COALESCE_MS])
  callbacks.shift()!()
  assert.deepEqual(applied, [{ cols: 27, rows: 47 }])
})

test('continuous resizing makes progress once per bounded window', () => {
  const { coalescer, applied, callbacks } = fixture()
  for (let window = 0; window < 4; window++) {
    for (let cols = 20; cols < 40; cols++) coalescer.request({ cols: cols + window, rows: 12 })
    assert.equal(callbacks.length, 1)
    callbacks.shift()!()
  }
  assert.deepEqual(applied.map(grid => grid.cols), [39, 40, 41, 42])
})

test('stopping a session cancels a pending resize and allows a later fresh request', () => {
  const { coalescer, applied, callbacks } = fixture()
  coalescer.request({ cols: 61, rows: 21 })
  coalescer.clear()
  callbacks.shift()!()
  assert.deepEqual(applied, [])
  coalescer.request({ cols: 27, rows: 47 })
  callbacks.shift()!()
  assert.deepEqual(applied, [{ cols: 27, rows: 47 }])
})

test('a queued resize rechecks its owner before applying and does not block the next owner', () => {
  const { coalescer, applied, callbacks } = fixture()
  let current = true
  coalescer.request({ cols: 25, rows: 10 }, () => current)
  current = false
  callbacks.shift()!()
  assert.deepEqual(applied, [])
  coalescer.request({ cols: 80, rows: 24 }, () => true)
  callbacks.shift()!()
  assert.deepEqual(applied, [{ cols: 80, rows: 24 }])
})

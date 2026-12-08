import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { instantiateGhostty } from '../../../packages/ghostty-terminal/src/engine.ts'
import { Key, KeyAction, Mods } from '../../../packages/ghostty-terminal/vendor/ghostty-web/lib/types.ts'

const wasmPath = new URL('../../../packages/ghostty-terminal/assets/ghostty-vt.wasm', import.meta.url)
const engine = async () => instantiateGhostty(await readFile(wasmPath))

test('Wasm page pools grow on demand and reuse memory across terminal churn', async () => {
  const { ghostty } = await engine()
  const memory = (ghostty as unknown as { memory: WebAssembly.Memory }).memory
  const live = Array.from({ length: 8 }, () => ghostty.createTerminal(120, 40, { scrollbackLimit: 5000 }))
  try {
    assert(memory.buffer.byteLength < 24 * 1024 * 1024, 'blank terminals must not preheat native-sized spare page pools')
    let plateau = 0
    for (let i = 0; i < 100; i++) {
      const transient = ghostty.createTerminal(120, 40, { scrollbackLimit: 5000 })
      try { transient.write('temporary output\r\n'.repeat(80)); transient.getLine(0) }
      finally { transient.free() }
      if (i === 9) plateau = memory.buffer.byteLength
    }
    assert.equal(memory.buffer.byteLength, plateau, 'closed terminals return pages to the Wasm allocator for reuse')
    // A smaller initial pool must not lower the configured history capacity.
    live[0].write(Array.from({ length: 3000 }, (_, i) => `line ${i}\r\n`).join(''))
    assert(live[0].getScrollbackLength() >= 2960)
  } finally { for (const terminal of live) terminal.free() }
})

test('recycled WASM pages stay blank and preserve output through split resize cycles', async () => {
  const { ghostty } = await engine()
  const listing = Array.from({ length: 80 }, (_, i) =>
    `\x1b[34mdir-${i}\x1b[0m\tfile-${i}\tother-directory-${i}\r\n`,
  ).join('')
  const expected = Array.from({ length: 80 }, (_, i) =>
    `dir-${i}file-${i}other-directory-${i}`,
  ).join('')
  for (let cycle = 0; cycle < 6; cycle++) {
    const terminal = ghostty.createTerminal(140, 40, { scrollbackLimit: 5000 })
    try {
      for (let y = 0; y < terminal.rows; y++) {
        assert(terminal.getLine(y)!.every(cell => cell.codepoint === 0),
          `recycled terminal ${cycle} must start with blank cells, not prior heap contents`)
      }
      terminal.write(listing)
      for (const [cols, rows] of [[140, 40], [62, 40], [48, 44], [120, 44], [43, 30], [400, 60], [140, 40]]) {
        terminal.resize(cols, rows)
        const history = Array.from({ length: terminal.getScrollbackLength() }, (_, y) => terminal.getScrollbackLine(y)!)
        terminal.beginRender()
        try {
          const lines = [...history, ...Array.from({ length: rows }, (_, y) => terminal.getLine(y)!)]
          const text = lines.flatMap(line => line.map(cell => {
            assert(cell.codepoint <= 127, `unexpected glyph ${cell.codepoint} after resize to ${cols}x${rows}`)
            assert.equal(cell.grapheme_len, 0)
            return String.fromCodePoint(cell.codepoint || 32)
          })).join('').replace(/\s/g, '')
          assert.equal(text, expected, 'resize preserves all output and blank gaps without synthesizing text')
          terminal.clearDirty()
        } finally { terminal.endRender() }
      }
    } finally { terminal.free() }
  }
})

test('one paint shares one viewport read while public rows remain independent copies', async () => {
  const { ghostty } = await engine()
  const terminal = ghostty.createTerminal(80, 24)
  try {
    terminal.write('snapshot')
    let reads = 0
    const original = terminal.getViewport.bind(terminal)
    terminal.getViewport = () => { reads++; return original() }
    terminal.beginRender()
    const first = terminal.getLine(0)
    for (let row = 0; row < 24; row++) terminal.getLine(row)
    assert.equal(terminal.getLine(0), first)
    terminal.endRender()
    assert.equal(reads, 1)
    const saved = terminal.getLine(0)
    terminal.write('\rchanged')
    terminal.getLine(0)
    assert.equal(saved?.[0].codepoint, 's'.codePointAt(0))
  } finally { terminal.free() }
})

for (const cols of [13, 27]) test(`redrawing a ${cols}-column wrapped prompt preserves preceding output`, async () => {
  const { ghostty } = await engine()
  const terminal = ghostty.createTerminal(cols, 12)
  const prompt = 'devuser@radius-workstation1 ~ % '
  const text = () => Array.from({ length: terminal.rows }, (_, row) =>
    terminal.getLine(row)!.map(cell => String.fromCodePoint(cell.codepoint || 32)).join('').trimEnd(),
  ).join('\n')
  try {
    terminal.write('KEEP_OUTPUT\r\n\x1b]133;A\x07' + prompt)
    terminal.resize(34, 12)
    // zsh remembers the old visual rows before clearing/redrawing its prompt.
    // Reflow must not collapse those cleared rows into command output.
    const cursorUp = `\x1b[${Math.floor((prompt.length - 1) / cols)}A`
    terminal.write('\r\r' + cursorUp + '\x1b[J\x1b]133;A\x07' + prompt)
    assert(text().includes('KEEP_OUTPUT'), 'shell redraw must not erase command output')
    assert(text().includes(prompt.trimEnd()))
  } finally { terminal.free() }
})

test('resizing during command output does not clear a previous semantic prompt', async () => {
  const { ghostty } = await engine()
  const terminal = ghostty.createTerminal(27, 12)
  try {
    terminal.write('\x1b]133;A\x07shell % run\r\n\x1b]133;C\x07OUTPUT_A\r\nOUTPUT_B')
    for (const cols of [13, 60, 27]) {
      terminal.resize(cols, 12)
      const text = Array.from({ length: terminal.rows }, (_, row) =>
        terminal.getLine(row)!.map(cell => String.fromCodePoint(cell.codepoint || 32)).join(''),
      ).join('').replace(/\s/g, '')
      assert.equal(text, 'shell%runOUTPUT_AOUTPUT_B')
    }
  } finally { terminal.free() }
})

test('creating and freeing sibling terminals cannot corrupt a live terminal', async () => {
  const { ghostty } = await engine()
  const live = ghostty.createTerminal(80, 24)
  try {
    live.write('\x1b[38;2;12;34;56m日本語 e\u0301 👩‍💻\x1b[0m\r\nKEEP_THIS_OUTPUT')
    const saved = Array.from({ length: live.rows }, (_, y) => live.getLine(y))
    for (let cycle = 0; cycle < 20; cycle++) {
      const sibling = ghostty.createTerminal(120, 40)
      try {
        sibling.write('temporary\toutput\r\n'.repeat(80))
        sibling.getLine(0)
        sibling.resize(cycle % 2 ? 400 : 43, 60)
        sibling.getLine(0)
      } finally { sibling.free() }
      assert.deepEqual(Array.from({ length: live.rows }, (_, y) => live.getLine(y)), saved)
      assert.equal(live.getGraphemeString(0, 7), 'e\u0301')
    }
  } finally { live.free() }
})

test('key encoding retains borrowed UTF-8 until encoding completes', async () => {
  const { ghostty } = await engine(), keyboard = ghostty.createKeyEncoder()
  try {
    for (let i = 0; i < 300; i++) {
      for (const utf8 of ['k', 'é', '日本語', '👩‍💻']) {
        assert.equal(new TextDecoder().decode(keyboard.encode({ action: KeyAction.PRESS, key: Key.K, mods: 0, utf8 })), utf8)
      }
    }
  } finally { keyboard.dispose() }
})

test('the shipped artifact executes the real Ghostty parser, render state and key encoder', async () => {
  const { ghostty, evidence } = await engine()
  assert.equal(evidence.engine, 'libghostty-vt')
  assert.equal(evidence.selfTestPassed, true)
  const terminal = ghostty.createTerminal(40, 8)
  const keyboard = ghostty.createKeyEncoder()
  try {
    terminal.write('')
    terminal.write(new Uint8Array())
    terminal.write('hello\r\n\x1b[38;2;12;34;56mcolor\x1b[0m')
    assert.equal(terminal.getLine(0)?.slice(0, 5).map(cell => String.fromCodePoint(cell.codepoint)).join(''), 'hello')
    const cell = terminal.getLine(1)?.[0]
    assert.equal(cell?.codepoint, 99)
    assert.equal(cell?.fg_r, 12)
    assert.equal(cell?.fg_g, 34)
    assert.equal(cell?.fg_b, 56)
    assert.deepEqual(keyboard.encode({ action: KeyAction.PRESS, key: Key.C, mods: Mods.CTRL, utf8: 'c' }), new Uint8Array([3]))
  } finally { keyboard.dispose(); terminal.free() }
})

test('missing or corrupted Ghostty cannot pass as a working terminal', async () => {
  await assert.rejects(instantiateGhostty(new Uint8Array()), /integrity/)
  const corrupted = new Uint8Array(await readFile(wasmPath))
  corrupted[corrupted.length - 1] ^= 1
  await assert.rejects(instantiateGhostty(corrupted), /integrity/)
})

test('without Web Crypto, corruption is still rejected before any Wasm compilation', async t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto')!
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: {} })
  t.after(() => Object.defineProperty(globalThis, 'crypto', descriptor))
  const compile = t.mock.method(WebAssembly, 'compile', () => {
    throw new Error('unverified bytes must never reach the compiler')
  })
  const artifact = new Uint8Array(await readFile(wasmPath))
  for (const index of [0, Math.floor(artifact.length / 2), artifact.length - 1]) {
    const corrupted = artifact.slice()
    corrupted[index] ^= 1
    await assert.rejects(instantiateGhostty(corrupted), /integrity/)
  }
  await assert.rejects(instantiateGhostty(new Uint8Array()), /integrity/)
  assert.equal(compile.mock.callCount(), 0)
})

test('an available Web Crypto digest failure is not hidden by the fallback', async t => {
  const failure = new Error('digest denied')
  t.mock.method(crypto.subtle, 'digest', async () => { throw failure })
  await assert.rejects(engine(), error => error === failure)
})

test('Ghostty preserves UTF-8 across chunks, graphemes, alternate screen and history', async () => {
  const { ghostty } = await engine()
  const terminal = ghostty.createTerminal(40, 4)
  try {
    const bytes = new TextEncoder().encode('日本語 e\u0301 👩‍💻')
    for (const byte of bytes) terminal.write(new Uint8Array([byte]))
    assert.equal(terminal.getLine(0)?.[0].codepoint, '日'.codePointAt(0))
    assert.equal(terminal.getGraphemeString(0, 7), 'e\u0301')
    terminal.write('\x1b[?1049h\x1b[Hfull screen')
    assert.equal(terminal.isAlternateScreen(), true)
    terminal.write('\x1b[?1049l')
    assert.equal(terminal.isAlternateScreen(), false)
    assert.equal(terminal.getLine(0)?.[0].codepoint, '日'.codePointAt(0))
    for (let i = 0; i < 100; i++) terminal.write(`\r\nline ${i}`)
    assert(terminal.getScrollbackLength() >= 96)
    terminal.resize(20, 8)
    assert.deepEqual(terminal.getDimensions(), { cols: 20, rows: 8 })
    assert(terminal.getScrollbackLength() > 0)
  } finally { terminal.free() }
})

test('configuration theme changes update Ghostty render state without resetting content', async () => {
  const { ghostty } = await engine()
  const terminal = ghostty.createTerminal(40, 4)
  try {
    terminal.write('survives\r\n\x1b[31mred')
    const before = terminal.getCursor()
    terminal.setTheme({ fgColor: 0x010203, bgColor: 0x040506, cursorColor: 0x070809, palette: Array(16).fill(0xabcdef) })
    assert.equal(terminal.getLine(0)?.[0].codepoint, 115)
    assert.deepEqual(terminal.getCursor(), before)
    assert.deepEqual(terminal.getColors().background, { r: 4, g: 5, b: 6 })
    assert.equal(terminal.getLine(1)?.[0].fg_r, 0xab)
  } finally { terminal.free() }
})

test('the line-based scrollback setting is not mistaken for bytes; UTF-16 IPC splits stay intact', async () => {
  const { ghostty } = await engine()
  const terminal = ghostty.createTerminal(80, 24, { scrollbackLimit: 5000 })
  try {
    terminal.write('A\ud83d')
    terminal.write('\ude00B')
    assert.equal(terminal.getLine(0)?.[1].codepoint, 0x1f600)
    terminal.write(Array.from({ length: 3000 }, (_, i) => `\r\nline ${i}`).join(''))
    assert(terminal.getScrollbackLength() >= 2976)
  } finally { terminal.free() }
})

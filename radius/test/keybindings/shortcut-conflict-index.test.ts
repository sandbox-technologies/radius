import assert from 'node:assert/strict'
import test from 'node:test'
import { BROWSER_SHORTCUTS, buildConflictList, createShortcutConflictResolver,
  getDefaultShortcutAccelerator, type BrowserShortcutId } from '../../src/shared/shortcuts/contracts.ts'

for (const platform of ['darwin', 'win32', 'linux'] as const) {
  test(`batch conflicts exactly match individual conflicts on ${platform}`, () => {
    const variants = [null, '', 'CommandOrControl+T', 'Control+T', 'cmd+shift+t', 'Shift+Cmd+T',
      'Command+Q', 'Alt+F4', 'F12', 'Escape', 'Ctrl+Alt+Delete', 'Ctrl+invalid+keys']
    for (let seed = 0; seed < 12; seed++) {
      const effective = Object.fromEntries(BROWSER_SHORTCUTS.map((shortcut, i) => [shortcut.id,
        seed === 0 ? getDefaultShortcutAccelerator(shortcut.id, platform) : variants[(i + seed * 7) % variants.length],
      ])) as Partial<Record<BrowserShortcutId, string | null>>
      const resolve = createShortcutConflictResolver(effective, platform)
      for (const shortcut of BROWSER_SHORTCUTS) {
        const accelerator = effective[shortcut.id] ?? null
        assert.deepEqual(resolve(shortcut.id, accelerator), buildConflictList(shortcut.id, accelerator, effective, platform), shortcut.id)
      }
      for (const accelerator of variants) {
        const custom = 'custom.test' as BrowserShortcutId
        assert.deepEqual(resolve(custom, accelerator), buildConflictList(custom, accelerator, effective, platform))
      }
    }
  })
}

test('snapshot resolver isolates overrides, platforms and returned conflict objects', () => {
  const effective = { 'tabs.new': 'CommandOrControl+T', 'tabs.close': 'CommandOrControl+T' }
  const first = createShortcutConflictResolver(effective, 'darwin')
  const expected = buildConflictList('tabs.new', 'Command+T', effective, 'darwin')
  const exposed = first('tabs.new', 'Command+T')
  assert(exposed.length > 0)
  exposed[0].label = 'mutated'; exposed.length = 0
  assert.deepEqual(first('tabs.new', 'Command+T'), expected)
  effective['tabs.close'] = 'F9'
  assert.deepEqual(first('tabs.new', 'Command+T'), expected, 'prior snapshot remains stable')
  const second = createShortcutConflictResolver(effective, 'darwin')
  assert.deepEqual(second('tabs.new', 'Command+T'), buildConflictList('tabs.new', 'Command+T', effective, 'darwin'))
  const windows = createShortcutConflictResolver(effective, 'win32')
  assert.deepEqual(windows('tabs.new', 'Control+T'), buildConflictList('tabs.new', 'Control+T', effective, 'win32'))
  assert.deepEqual(first('tabs.new', null), [])
})

test('snapshot conflict lookup reads the accelerator catalog once, not once per command', () => {
  let reads = 0
  const effective = new Proxy({}, { get: () => { reads++; return 'Command+T' } })
  const resolve = createShortcutConflictResolver(effective, 'darwin')
  assert.equal(reads, BROWSER_SHORTCUTS.length)
  for (const shortcut of BROWSER_SHORTCUTS) resolve(shortcut.id, 'Command+T')
  assert.equal(reads, BROWSER_SHORTCUTS.length, 'Queries use the snapshot index without rereading config')
})

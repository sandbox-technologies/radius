import assert from 'node:assert/strict'
import test from 'node:test'
import { nuxAppearancePreview, refreshNuxAppearancePreview } from '../../src/main/features/nux/nux-appearance-preview'
import { defaultSpaceLook } from '../../src/shared/profiles/space-look'
import type { BrowserShellSpace } from '../../src/shared/profiles/spaces'

test('large Space previews retain catalog order across selection and cached theme updates', () => {
  const spaces = Array.from({ length: 100 }, (_, index) => ({ id: `space-${index}`,
    profileId: 'arc', name: `Space ${index}`, color: 'blue', createdAtMs: index }))
  const expected = spaces.map(space => space.id)
  const windows = (space: BrowserShellSpace) => [{ id: space.id, updatedAt: 1, groups: [],
    tabs: Array.from({ length: 100 }, (_, index) => ({ id: `${space.id}-${index}`, url: 'https://example.test' })) }]
  for (const selected of [spaces[0], spaces[16], spaces[99]]) {
    const preview = nuxAppearancePreview(spaces, selected.id, windows)
    assert.deepEqual(preview.spaces.map(space => space.id), expected)
    assert.equal(preview.selectedSpaceID, selected.id)
    assert.equal(preview.spaces.find(space => space.id === selected.id)?.previewItems.length, 100,
      'the selected Space still gets artwork before the total tab budget is exhausted')
    const refreshed = refreshNuxAppearancePreview(preview, spaces, spaces[50].id)!
    assert.deepEqual(refreshed.spaces.map(space => space.id), expected)
    assert.equal(refreshed.selectedSpaceID, spaces[50].id)
  }
})

test('Continue reuses prepared tabs and full themes; later edits keep artwork without reads', () => {
  const spaces = ['Personal', 'Work'].map(name => ({ id: name, profileId: name, name,
    color: 'blue', createdAtMs: 1, look: { ...defaultSpaceLook(), grain: .7, transparency: .4 } }))
  let reads = 0
  const prepared = nuxAppearancePreview(spaces, spaces[0].id, space => {
    reads++
    return [{ id: space.id, updatedAt: 1, groups: [], tabs: [{ id: 'tab', url: 'https://example.test/',
      title: space.name, favicons: ['data:image/png;base64,YWJj'] }] }]
  })
  const current = refreshNuxAppearancePreview(prepared, spaces, spaces[0].id)
  assert.deepEqual(current, prepared, 'selection and customization have identical initial themes and artwork')
  const kept = [{ ...spaces[1], name: 'Renamed', look: { ...spaces[1].look, grain: .1 } }]
  const updated = refreshNuxAppearancePreview(prepared, kept, kept[0].id)
  assert.equal(updated?.spaces.length, 1)
  assert.equal(updated?.spaces[0].name, 'Renamed')
  assert.equal(updated?.spaces[0].look.grain, .1)
  assert.equal(updated?.spaces[0].previewItems, prepared.spaces[1].previewItems)
  assert.equal(reads, 2)
  assert.equal(prepared.spaces[1].look.grain, .7, 'editing does not mutate the prepared snapshot')
  assert.equal(refreshNuxAppearancePreview(prepared, [{ ...spaces[0], id: 'new' }], 'new'), undefined)
})

test('appearance uses committed names, icons, colors and tabs without tutorial fixtures', () => {
  const spaces: BrowserShellSpace[] = [
    { id: 'work', profileId: 'arc', name: 'Design', color: 'blue', icon: '🎨', createdAtMs: 1,
      look: { ...defaultSpaceLook(), colors: [{ hex: '#D98899', x: .3, y: .4 }] } },
    { id: 'home', profileId: 'dia', name: 'Home', color: 'green', icon: 'symbol:house', createdAtMs: 2 },
  ]
  const before = structuredClone(spaces)
  const preview = nuxAppearancePreview(spaces, 'home', space => [{
    id: space.id, updatedAt: 1, activeTabId: 'one',
    tabs: [{ id: 'one', title: `${space.name} notes`, url: 'https://example.test/private?token=secret', pinned: true }],
    groups: [{ id: 'group', name: 'Project', collapsed: false, createdAt: 1, tabIds: ['one'] }],
  }])
  assert.equal(preview.selectedSpaceID, 'home')
  assert.deepEqual(preview.spaces.map(space => space.name), ['Design', 'Home'])
  assert.equal(preview.spaces[0].colorHex, '#D98899')
  assert.equal(preview.spaces[1].icon, 'house')
  assert.equal(preview.spaces[1].previewItems[0].title, 'Home notes')
  assert.deepEqual(preview.spaces[1].folderNames, ['Project'])
  assert.ok(!JSON.stringify(preview).includes('token=secret'))
  assert.deepEqual(spaces, before)
})

test('missing imports never synthesize sample spaces or sites', () => {
  assert.deepEqual(nuxAppearancePreview([], undefined, () => { throw Error('unexpected read') }), { selectedSpaceID: '', spaces: [] })
})

test('appearance preserves complete per-space looks and uses cached raster favicons without exposing URLs', () => {
  const look = { ...defaultSpaceLook(), grain: .8, colors: [{ hex: '#112233', x: .1, y: .9 }] }
  const spaces = [{ id: 'one', profileId: 'profile', name: 'One', color: 'blue', createdAtMs: 1, look }]
  const jpeg = 'data:image/jpeg;base64,YWJj'
  const cached = 'data:image/png;base64,ZGVm'
  const calls: string[] = []
  const preview = nuxAppearancePreview(spaces, 'one', () => [{ id: 'window', updatedAt: 1, groups: [], tabs: [
    { id: 'a', title: 'A', url: 'https://a.test/private', favicons: [jpeg] },
    { id: 'b', title: 'B', url: 'https://b.test/private', favicons: ['https://b.test/favicon.ico'] },
  ] }], (_space, url) => { calls.push(url); return cached })
  assert.deepEqual(preview.spaces[0].look, look)
  assert.notEqual(preview.spaces[0].look, look)
  assert.deepEqual(calls, ['https://b.test/private'])
  assert.deepEqual(preview.spaces[0].previewItems.map(item => item.faviconDataUrl), [jpeg, cached])
  assert.ok(!JSON.stringify(preview).includes('/private'))
})

test('favicon fallback rejects network URLs, svg and oversized payloads', () => {
  const space = { id: 'one', profileId: 'profile', name: 'One', color: 'blue', createdAtMs: 1 }
  for (const icon of ['https://site.test/favicon.ico', 'data:image/svg+xml;base64,YWJj', 'data:image/png;base64,' + 'A'.repeat(140 * 1024)]) {
    const preview = nuxAppearancePreview([space], 'one', () => [{ id: 'w', updatedAt: 1, groups: [], tabs: [{ id: 't', url: 'https://site.test' }] }], () => icon)
    assert.equal(preview.spaces[0].previewItems[0].faviconDataUrl, undefined)
  }
})

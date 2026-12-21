import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const mainSource = readFileSync(
  new URL('../../src/main/index.ts', import.meta.url),
  'utf8',
)

function sourceBetween(source: string, start: string, end: string): string {
  const startIndex = source.indexOf(start)
  assert.notEqual(startIndex, -1, `missing source marker: ${start}`)
  const endIndex = source.indexOf(end, startIndex + start.length)
  assert.notEqual(endIndex, -1, `missing source marker: ${end}`)
  return source.slice(startIndex, endIndex)
}

test('every Cmd+T shortcut commits one native tab immediately', () => {
  const schedulerSource = sourceBetween(
    mainSource,
    'function scheduleNativeBlankBrowserTabShortcut',
    'function resolveDownloadScopeForWindow',
  )

  assert.match(schedulerSource, /tryPromoteWarmNewtabSurfaceForShortcut\(window\)/)
  assert.match(schedulerSource, /createNativeBlankBrowserTabs\(window, 1, \{\s*active: true,/)
  assert.match(schedulerSource, /requestNewTabAddressBarFocus\(window, createdTabIds\[0\], cause\)/)
  assert.match(schedulerSource, /NEW_TAB_SHORTCUT_REFILL_SETTLE_MS/)
  assert.match(schedulerSource, /clearTimeout\(pending\.settleTimer\)/)
  assert.doesNotMatch(schedulerSource, /NEW_TAB_SHORTCUT_LEADING_CREATE_DELAY_MS/)
  assert.doesNotMatch(schedulerSource, /NEW_TAB_SHORTCUT_REPEAT_COALESCE_MS/)
  assert.doesNotMatch(schedulerSource, /existing\.count \+= 1/)
  assert.doesNotMatch(schedulerSource, /leadingTimer|repeatTimer/)
})

test('rapid Cmd+T shortcuts retain the compact native result path without batching input', () => {
  const createBurstSource = sourceBetween(
    mainSource,
    'function createNativeBlankBrowserTabs',
    'function scheduleNativeBlankBrowserTabShortcut',
  )

  // The managed Electron fixture verifies the compact native options at runtime.
  assert.match(createBurstSource, /return window\.tabs\.createMany\(normalizedCount, \{/)
  assert.match(createBurstSource, /active, metadata, cause, index: options\.index/)
  assert.doesNotMatch(createBurstSource, /\.createBrowserTabs\(/)
  assert.doesNotMatch(createBurstSource, /createNativeBlankBrowserTabsForBurst/)
  assert.doesNotMatch(createBurstSource, /activeTabAlreadyCreated/)
  assert.doesNotMatch(createBurstSource, /NATIVE_NEW_TAB_SHORTCUT_BACKGROUND_CHUNK_SIZE/)
  assert.doesNotMatch(createBurstSource, /finalizeDeferredCurrentWindowNotification/)
  assert.doesNotMatch(createBurstSource, /setImmediate\(resolve\)/)
  assert.doesNotMatch(createBurstSource, /currentNativeBrowserTab/)
})

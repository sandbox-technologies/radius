import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { acceptNewTabFocusOperation } from '@renderer/features/navigation/lib/new-tab-focus-operation-gate'

const repoRoot = resolve(import.meta.dirname, '../..')

function source(path: string): string {
  return readFileSync(resolve(repoRoot, path), 'utf8')
}

test('new-tab focus handoff accepts one request per native operation', () => {
  const handledOperationIds = new Set<string>()

  assert.equal(acceptNewTabFocusOperation(handledOperationIds, 'create:1'), true)
  assert.equal(acceptNewTabFocusOperation(handledOperationIds, 'create:1'), false)
  assert.equal(acceptNewTabFocusOperation(handledOperationIds, '  create:2  '), true)
  assert.equal(acceptNewTabFocusOperation(handledOperationIds, 'create:2'), false)
  assert.equal(acceptNewTabFocusOperation(handledOperationIds, ''), false)
})

test('new-tab focus handoff keeps a bounded operation history', () => {
  const handledOperationIds = new Set<string>()
  for (let index = 0; index < 65; index += 1) {
    assert.equal(acceptNewTabFocusOperation(handledOperationIds, `create:${index}`), true)
  }

  assert.equal(handledOperationIds.size, 64)
  assert.equal(handledOperationIds.has('create:0'), false)
  assert.equal(handledOperationIds.has('create:64'), true)
})

test('foreground chat creation leaves focus with the new chat', () => {
  const main = source('src/main/index.ts')
  const runtime = source('src/renderer/features/tabs/hooks/use-contentview-runtime.ts')
  assert.doesNotMatch(main, /requestNewTabAddressBarFocus/)
  assert.doesNotMatch(runtime, /scheduleAcceptedNewTabAddressBarFocus/)
})

test('new-tab operation IDs cannot collide within the same millisecond', () => {
  const main = source('src/main/index.ts')
  const causeFactory = main.match(
    /function newTabShortcutCause[\s\S]*?\n\}/,
  )?.[0]

  assert.ok(causeFactory)
  assert.match(causeFactory, /randomUUID\(\)/)
  assert.doesNotMatch(causeFactory, /Date\.now\(\)/)
})

test('Cmd+T preempts the old omnibar before focusing the newly active tab', () => {
  const policy = source('src/main/features/browser-surfaces/native-surface-shortcut-policy.ts')
  const main = source('src/main/index.ts')

  assert.match(
    policy,
    /id === 'address-bar\.focus' \? 'allow' : 'preempt'/,
  )
  assert.match(main, /createNativeBlankBrowserTabs\(window, 1, \{\s*active: true,/)
})

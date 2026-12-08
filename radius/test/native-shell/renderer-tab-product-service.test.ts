import assert from 'node:assert/strict'
import test from 'node:test'

import type { BrowserTab } from '../../src/renderer/features/tabs/runtime/browser-tab-model.ts'
import {
  RendererTabProductService,
} from '../../src/renderer/features/tabs/runtime/renderer-tab-product-service.ts'

function tab(overrides: Partial<BrowserTab> = {}): BrowserTab {
  return {
    tabId: 7,
    url: 'https://example.com',
    title: 'Example',
    pinned: false,
    ...overrides,
  } as BrowserTab
}

test('tab product service forwards project cleanup only for the current chat owner', () => {
  const service = new RendererTabProductService()
  const calls: number[] = []
  const firstOwner = {}
  const currentOwner = {}

  service.prepareProjectTab(1)
  service.bindChat(firstOwner, {
    prepareProjectTab: (tabId) => calls.push(tabId),
    renameChatTab: () => false,
  })
  service.bindChat(currentOwner, {
    prepareProjectTab: (tabId) => calls.push(tabId * 10),
    renameChatTab: () => false,
  })
  assert.equal(service.releaseChat(firstOwner), false)
  service.prepareProjectTab(2)
  assert.deepEqual(calls, [20])

  assert.equal(service.releaseChat(currentOwner), true)
  service.prepareProjectTab(3)
  assert.deepEqual(calls, [20])
})

test('tab product service normalizes ordinary titles before the Electron commit', () => {
  const service = new RendererTabProductService()
  const nativeTitles: Array<string | null | undefined> = []
  service.bindRuntime({}, {
    getTab: () => tab(),
    setNativeTitleOverride: (_tabId, title) => {
      nativeTitles.push(title)
      return true
    },
  })

  assert.equal(service.setTabTitleOverride(7, '  Renamed   Tab  '), true)
  assert.deepEqual(nativeTitles, ['Renamed Tab'])
})

test('tab product service propagates async native completion instead of claiming optimistic acceptance', async () => {
  const service = new RendererTabProductService()
  let complete: (value: boolean) => void = () => {}
  service.bindRuntime({}, { getTab: () => tab(), setNativeTitleOverride: () => new Promise<boolean>(resolve => { complete = resolve }) })
  const result = service.setTabTitleOverride(7, 'Name')
  assert(result instanceof Promise)
  complete(false)
  assert.equal(await result, false)
})

test('tab product service renames a chat conversation and clears native title metadata', () => {
  const service = new RendererTabProductService()
  const calls: string[] = []
  service.bindRuntime({}, {
    getTab: () => tab({ url: 'radius://chat/?id=conversation-1' }),
    setNativeTitleOverride: (_tabId, title) => {
      calls.push(`native:${String(title)}`)
      return true
    },
  })
  service.bindChat({}, {
    prepareProjectTab: () => {},
    renameChatTab: (_tab, title) => {
      calls.push(`chat:${String(title)}`)
      return true
    },
  })

  assert.equal(service.setTabTitleOverride(7, '  Better Chat  '), true)
  assert.deepEqual(calls, ['chat:Better Chat', 'native:null'])
})

test('tab product service falls back to native metadata when chat cannot resolve the tab', () => {
  const service = new RendererTabProductService()
  const nativeTitles: Array<string | null | undefined> = []
  service.bindRuntime({}, {
    getTab: () => tab({ url: 'radius://chat/?id=missing' }),
    setNativeTitleOverride: (_tabId, title) => {
      nativeTitles.push(title)
      return true
    },
  })
  service.bindChat({}, {
    prepareProjectTab: () => {},
    renameChatTab: () => false,
  })

  assert.equal(service.setTabTitleOverride(7, 'Fallback'), true)
  assert.deepEqual(nativeTitles, ['Fallback'])
})

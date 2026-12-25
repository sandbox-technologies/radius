import assert from 'node:assert/strict'
import { test } from 'vitest'

import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'

import { BrowserShellChatErrorBanner } from '../../src/renderer/features/chat/components/chat-error-banner.tsx'

const MODEL_UNAVAILABLE_ERROR = new Error(
  "The 'gpt-6.2-sol' model is not supported when using Codex with a ChatGPT account.",
)

type BannerProps = React.ComponentProps<typeof BrowserShellChatErrorBanner>

async function withBanner(props: BannerProps, run: (dom: JSDOM) => Promise<void>) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>')
  const globalDescriptors = new Map<string, PropertyDescriptor | undefined>()
  const installGlobal = (key: string, value: unknown) => {
    globalDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  installGlobal('window', dom.window)
  installGlobal('document', dom.window.document)
  installGlobal('Node', dom.window.Node)
  installGlobal('Element', dom.window.Element)
  installGlobal('HTMLElement', dom.window.HTMLElement)
  installGlobal('SVGElement', dom.window.SVGElement)
  installGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  dom.window.requestAnimationFrame = (callback) => dom.window.setTimeout(() => callback(Date.now()), 0)
  dom.window.cancelAnimationFrame = (id) => dom.window.clearTimeout(id)
  Object.defineProperty(dom.window, 'browserShell', {
    configurable: true,
    value: { openSettings: async () => {}, updateSettingsPreferences: async () => ({}) },
  })

  const rootElement = dom.window.document.getElementById('root')
  assert.ok(rootElement)
  const root = createRoot(rootElement)
  try {
    await act(async () => {
      root.render(React.createElement(BrowserShellChatErrorBanner, props))
    })
    await run(dom)
  } finally {
    await act(async () => root.unmount())
    for (const [key, descriptor] of globalDescriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete (globalThis as Record<string, unknown>)[key]
    }
    dom.window.close()
  }
}

function actionLabels(dom: JSDOM): string[] {
  return Array.from(dom.window.document.querySelectorAll('button'))
    .map((button) => button.textContent?.trim() ?? '')
    .filter(Boolean)
}

test('model-unavailable error offers Choose model in place of Try again', async () => {
  const events: string[] = []
  await withBanner({
    error: MODEL_UNAVAILABLE_ERROR,
    onRetry: () => events.push('retry'),
    onDismiss: () => events.push('dismiss'),
    onChooseModel: () => events.push('choose-model'),
  }, async (dom) => {
    const text = dom.window.document.body.textContent ?? ''
    assert.match(text, /Model unavailable/)
    assert.match(text, /This model isn't available\. Choose another model\./)
    assert.ok(text.includes(MODEL_UNAVAILABLE_ERROR.message), 'keeps the Codex message with the model name')

    const labels = actionLabels(dom)
    assert.ok(labels.includes('Open settings'))
    assert.ok(labels.some((label) => label.startsWith('Choose model')))
    assert.ok(!labels.some((label) => label.startsWith('Try again')), 'a retry can never succeed')

    const choose = Array.from(dom.window.document.querySelectorAll('button'))
      .find((button) => button.textContent?.trim().startsWith('Choose model'))
    assert.ok(choose)
    await act(async () => {
      choose.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
    })
    assert.deepEqual(events, ['dismiss', 'choose-model'])
  })
})

test('Cmd/Ctrl+Enter does not resend on a model-unavailable error', async () => {
  const events: string[] = []
  await withBanner({
    error: MODEL_UNAVAILABLE_ERROR,
    onRetry: () => events.push('retry'),
    onDismiss: () => events.push('dismiss'),
    onChooseModel: () => events.push('choose-model'),
  }, async (dom) => {
    await act(async () => {
      dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }))
      dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }))
    })
    assert.deepEqual(events, [])
  })
})

test('without onChooseModel the model-unavailable banner shows no primary action', async () => {
  await withBanner({
    error: MODEL_UNAVAILABLE_ERROR,
    onRetry: () => {},
    onDismiss: () => {},
  }, async (dom) => {
    const labels = actionLabels(dom)
    assert.deepEqual(labels.filter((label) => label !== 'Open settings' && !/dismiss|close/i.test(label)), [])
    assert.match(dom.window.document.body.textContent ?? '', /Model unavailable/)
  })
})

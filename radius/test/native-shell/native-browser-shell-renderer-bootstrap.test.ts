import assert from 'node:assert/strict'
import test from 'node:test'

import {
  NativeBrowserShellRendererBootstrap,
} from '../../src/renderer/features/native-shell/native-browser-shell-renderer-bootstrap.ts'
import type { PwaWindowContext } from '../../src/shared/pwa/contracts.ts'
import { RendererNativeBrowserShellModeStore } from '../../src/renderer/features/native-shell/native-browser-shell-mode.ts'

test('a late popup renderer configures compact native mode before publishing its context', async () => {
  const mode = new RendererNativeBrowserShellModeStore()
  const context: PwaWindowContext = { mode: 'page-popup', title: 'Sign in', url: 'https://example.test/auth' }
  const bootstrap = new NativeBrowserShellRendererBootstrap({
    getWindowFullscreenState: async () => false, getWindowContext: async () => context,
    onWindowFullscreenChanged: () => () => {}, platform: 'darwin',
  }, mode, { resolve: resolved => {
    assert.equal(resolved.mode, 'page-popup')
    assert.equal(mode.getSnapshot().mode, 'native')
    assert.equal(mode.getSnapshot().nativeSplitControlEnabled, false)
    return true
  } }, { setFullscreen: () => false }, () => {})
  await bootstrap.initialize()
  bootstrap.dispose()
})

test('renderer bootstrap resolves window kind and native policy before publishing context', async () => {
  const events: string[] = []
  const context: PwaWindowContext = {
    appId: 'app-1',
    mode: 'pwa',
    url: 'https://example.com/app',
  }
  const bootstrap = new NativeBrowserShellRendererBootstrap(
    {
      getWindowFullscreenState: async () => false,
      getWindowContext: async () => {
        events.push('resolve-window-context')
        return context
      },
      onWindowFullscreenChanged: () => () => {},
      platform: 'darwin',
    },
    {
      configure: (configuration) => {
        events.push(`configure:${configuration.isStandaloneWindow}`)
        return true
      },
    },
    {
      resolve: (resolved) => {
        events.push(`publish:${resolved.mode}`)
        return true
      },
    },
    { setFullscreen: () => false },
    () => {
      events.push('start-application-bootstrap')
    },
    () => {},
    () => {},
    () => {
      events.push('start-shortcut-transport')
    },
    () => {
      events.push('start-application-shortcuts')
    },
  )

  assert.equal(await bootstrap.initialize({
    allowLegacyReactFallback: true,
    nativeShellPreference: 'native',
  }), context)
  assert.deepEqual(events, [
    'start-shortcut-transport',
    'start-application-shortcuts',
    'start-application-bootstrap',
    'resolve-window-context',
    'configure:true',
    'publish:pwa',
  ])
})

test('renderer bootstrap is idempotent and falls back to browser context on IPC failure', async () => {
  let applicationStarts = 0
  let shortcutTransportStarts = 0
  let contextRequests = 0
  const configurations: boolean[] = []
  const published: PwaWindowContext[] = []
  const bootstrap = new NativeBrowserShellRendererBootstrap(
    {
      getWindowFullscreenState: async () => false,
      getWindowContext: async () => {
        contextRequests += 1
        throw new Error('window context unavailable')
      },
      onWindowFullscreenChanged: () => () => {},
      platform: 'darwin',
    },
    {
      configure: (configuration) => {
        configurations.push(configuration.isStandaloneWindow)
        return true
      },
    },
    {
      resolve: (context) => {
        published.push(context)
        return true
      },
    },
    { setFullscreen: () => false },
    () => {
      applicationStarts += 1
    },
    () => {},
    () => {},
    () => {
      shortcutTransportStarts += 1
    },
    () => {},
  )

  const first = bootstrap.initialize()
  const second = bootstrap.initialize()
  assert.equal(first, second)
  assert.deepEqual(await first, { mode: 'browser' })
  assert.equal(applicationStarts, 1)
  assert.equal(shortcutTransportStarts, 1)
  assert.equal(contextRequests, 1)
  assert.deepEqual(configurations, [false])
  assert.deepEqual(published, [{ mode: 'browser' }])
  bootstrap.dispose()
})

test('renderer bootstrap owns fullscreen observation outside React', async () => {
  let fullscreenListener: ((fullscreen: boolean) => void) | null = null
  let unsubscribed = false
  const fullscreenValues: boolean[] = []
  const bootstrap = new NativeBrowserShellRendererBootstrap(
    {
      getWindowContext: async () => ({ mode: 'browser' }),
      getWindowFullscreenState: async () => true,
      onWindowFullscreenChanged: (listener) => {
        fullscreenListener = listener
        return () => { unsubscribed = true }
      },
      platform: 'darwin',
    },
    { configure: () => true },
    { resolve: () => true },
    {
      setFullscreen: (fullscreen) => {
        fullscreenValues.push(fullscreen)
        return true
      },
    },
    () => {},
  )

  await bootstrap.initialize()
  await Promise.resolve()
  assert.deepEqual(fullscreenValues, [true])
  fullscreenListener?.(false)
  assert.deepEqual(fullscreenValues, [true, false])

  bootstrap.dispose()
  assert.equal(unsubscribed, true)
})

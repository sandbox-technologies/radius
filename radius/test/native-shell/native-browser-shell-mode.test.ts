import assert from 'node:assert/strict'
import test from 'node:test'

import {
  normalizeNativeBrowserShellPreference,
  RendererNativeBrowserShellModeStore,
  resolveNativeBrowserShellMode,
  resolveNativeSplitControlEnabled,
} from '../../src/renderer/features/native-shell/native-browser-shell-mode.ts'

test('native browser shell preference accepts explicit native and React overrides', () => {
  assert.equal(normalizeNativeBrowserShellPreference(undefined), 'auto')
  assert.equal(normalizeNativeBrowserShellPreference('auto'), 'auto')
  assert.equal(normalizeNativeBrowserShellPreference('1'), 'native')
  assert.equal(normalizeNativeBrowserShellPreference('TRUE'), 'native')
  assert.equal(normalizeNativeBrowserShellPreference('native'), 'native')
  assert.equal(normalizeNativeBrowserShellPreference('0'), 'react')
  assert.equal(normalizeNativeBrowserShellPreference('false'), 'react')
  assert.equal(normalizeNativeBrowserShellPreference('legacy'), 'react')
})

test('AppKit is the default browser sidebar on macOS', () => {
  assert.deepEqual(resolveNativeBrowserShellMode({
    isStandaloneWindow: false,
    platform: 'darwin',
  }), {
    mode: 'native',
    preference: 'auto',
    reason: 'default-native',
  })
  assert.deepEqual(resolveNativeBrowserShellMode({
    isStandaloneWindow: false,
    platform: 'darwin',
    value: '1',
  }), {
    mode: 'native',
    preference: 'native',
    reason: 'forced-native',
  })
})

test('the legacy React override is restricted to the test bridge', () => {
  assert.deepEqual(resolveNativeBrowserShellMode({
    isStandaloneWindow: false,
    platform: 'darwin',
    value: '0',
  }), {
    mode: 'native',
    preference: 'react',
    reason: 'react-fallback-disabled',
  })
  assert.deepEqual(resolveNativeBrowserShellMode({
    allowLegacyReactFallback: true,
    isStandaloneWindow: false,
    platform: 'darwin',
    value: '0',
  }), {
    mode: 'react',
    preference: 'react',
    reason: 'forced-react',
  })
})

test('React remains a compatibility host for unsupported, standalone, and failed native hosts', () => {
  assert.deepEqual(resolveNativeBrowserShellMode({
    isStandaloneWindow: false,
    platform: 'linux',
  }), {
    mode: 'react',
    preference: 'auto',
    reason: 'unsupported-platform',
  })
  assert.deepEqual(resolveNativeBrowserShellMode({
    isStandaloneWindow: true,
    platform: 'darwin',
  }), {
    mode: 'react',
    preference: 'auto',
    reason: 'standalone-window',
  })
  assert.deepEqual(resolveNativeBrowserShellMode({
    isStandaloneWindow: false,
    platform: 'darwin',
    runtimeUnavailableReason: 'native addon missing',
  }), {
    mode: 'react',
    preference: 'auto',
    reason: 'runtime-unavailable',
  })
})

test('compact popups use native chrome without split controls; PWA windows keep their host', () => {
  const store = new RendererNativeBrowserShellModeStore()
  store.configure({ isStandaloneWindow: true, pagePopupWindow: true, platform: 'darwin',
    nativeSplitControlPreference: '1' })
  assert.equal(store.getSnapshot().mode, 'native')
  assert.equal(store.getSnapshot().nativeSplitControlEnabled, false)
  store.configure({ isStandaloneWindow: true, pagePopupWindow: false, platform: 'darwin' })
  assert.equal(store.getSnapshot().reason, 'standalone-window')
  store.configure({ isStandaloneWindow: true, pagePopupWindow: true, platform: 'linux' })
  assert.equal(store.getSnapshot().reason, 'unsupported-platform')
  store.configure({ isStandaloneWindow: true, pagePopupWindow: true, platform: 'darwin',
    allowLegacyReactFallback: true, nativeShellPreference: 'react' })
  assert.equal(store.getSnapshot().reason, 'forced-react')
})

test('native split control defaults on with the native shell and keeps an explicit fallback', () => {
  assert.equal(resolveNativeSplitControlEnabled(true, '1'), true)
  assert.equal(resolveNativeSplitControlEnabled(true, 'TRUE'), true)
  assert.equal(resolveNativeSplitControlEnabled(true, 'on'), true)
  assert.equal(resolveNativeSplitControlEnabled(true, undefined), true)
  assert.equal(resolveNativeSplitControlEnabled(true, ''), true)
  assert.equal(resolveNativeSplitControlEnabled(true, '0'), false)
  assert.equal(resolveNativeSplitControlEnabled(true, 'false'), false)
  assert.equal(resolveNativeSplitControlEnabled(true, 'off'), false)
  assert.equal(resolveNativeSplitControlEnabled(true, 'legacy'), false)
  assert.equal(resolveNativeSplitControlEnabled(false, '1'), false)
  assert.equal(resolveNativeSplitControlEnabled(false, undefined), false)
})

test('renderer mode store owns runtime fallback and split-control policy', () => {
  const store = new RendererNativeBrowserShellModeStore()
  let notifications = 0
  const unsubscribe = store.subscribe(() => { notifications += 1 })

  assert.equal(store.configure({
    isStandaloneWindow: false,
    nativeShellPreference: 'native',
    nativeSplitControlPreference: undefined,
    platform: 'darwin',
  }), true)
  assert.deepEqual(store.getSnapshot(), {
    mode: 'native',
    preference: 'native',
    reason: 'forced-native',
    nativeSplitControlEnabled: true,
    nativePaneHeaders: true,
    revision: 1,
  })

  assert.equal(store.reportUnavailable('native addon missing'), true)
  assert.deepEqual(store.getSnapshot(), {
    mode: 'react',
    preference: 'native',
    reason: 'runtime-unavailable',
    nativeSplitControlEnabled: false,
    nativePaneHeaders: false,
    revision: 2,
  })
  assert.equal(store.reportUnavailable('native addon missing'), false)
  assert.equal(notifications, 2)

  unsubscribe()
})

test('renderer mode store does not expose the legacy sidebar outside test mode', () => {
  const store = new RendererNativeBrowserShellModeStore()
  store.configure({
    isStandaloneWindow: false,
    nativeShellPreference: 'react',
    platform: 'darwin',
  })
  assert.deepEqual(store.getSnapshot(), {
    mode: 'native',
    preference: 'react',
    reason: 'react-fallback-disabled',
    nativeSplitControlEnabled: true,
    nativePaneHeaders: true,
    revision: 1,
  })

  store.configure({
    allowLegacyReactFallback: true,
    isStandaloneWindow: false,
    nativeShellPreference: 'react',
    platform: 'darwin',
  })
  assert.deepEqual(store.getSnapshot(), {
    mode: 'react',
    preference: 'react',
    reason: 'forced-react',
    nativeSplitControlEnabled: false,
    nativePaneHeaders: false,
    revision: 2,
  })
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { chatEnvironment, isUsableChatPage, sustainedRenderers } from '../e2e/verify-packaged-chat-newtab.mjs'

test('warm and cold launches isolate profiles, ignore dev overrides and require real authentication', () => {
  const inherited = {
    ELECTRON_EARLY_REGISTER_SCHEMES: 'radius',
    ELECTRON_RUN_AS_NODE: '1',
    ELECTRON_OVERRIDE_DIST_PATH: '/other',
    RADIUS_AUTH_BYPASS: '1',
    RADIUS_DISABLE_WARM_NEWTAB_SURFACE: '1',
  }
  for (const cold of [false, true]) {
    const env = chatEnvironment(inherited, '/fixture', cold)
    assert.equal(env.BROWSER_SHELL_USER_DATA_DIR, '/fixture')
    assert.equal(env.RADIUS_DISABLE_WARM_NEWTAB_SURFACE, cold ? '1' : undefined)
    assert.equal(env.ELECTRON_OS_CRYPT_APP_NAME, 'Radius Packaged Chat Smoke')
    assert.equal(env.ELECTRON_EARLY_REGISTER_SCHEMES, undefined)
    assert.equal(env.ELECTRON_RUN_AS_NODE, undefined)
    assert.equal(env.ELECTRON_OVERRIDE_DIST_PATH, undefined)
    assert.equal(env.RADIUS_AUTH_BYPASS, undefined)
  }
})

test('a usable chat needs an origin, mounted composer, script and stylesheet', () => {
  const page = { origin: 'radius://chat', appMounted: true, composerVisible: true,
    scriptSources: ['main.js?v=1'], styleSources: ['main.css'] }
  assert.ok(isUsableChatPage(page))
  for (const key of Object.keys(page)) assert.ok(!isUsableChatPage({ ...page, [key]: undefined }))
  assert.ok(!isUsableChatPage({ ...page, origin: 'null' }))
})

test('only a renderer above the CPU bound across all samples fails the smoke test', () => {
  const renderer = { pid: 1, command: 'Electron --type=renderer', cpu: 80 }
  const sample = [renderer, { ...renderer, pid: 2, command: 'Electron' }]
  assert.deepEqual(sustainedRenderers([sample, sample, sample]), [[1, 3]])
  assert.deepEqual(sustainedRenderers([sample, [{ ...renderer, cpu: 79 }], sample]), [])
})

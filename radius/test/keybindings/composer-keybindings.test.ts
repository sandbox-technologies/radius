import assert from 'node:assert/strict'
import test from 'node:test'
import composerKeybindings from '../../../packages/chat-core/src/composerKeybindings'
import { BROWSER_SHORTCUTS, getShortcut, isShortcutRemappable, normalizeAcceleratorForCompare } from '../../src/shared/shortcuts/contracts'
import { getRadiusCoreSurfaceAllowedRequestPaths, getRadiusCoreSurfaceAllowedSubscriptionPaths } from '../../src/shared/radius-core-surfaces/capabilities'

const { COMPOSER_SHORTCUTS, defaultComposerKeybindings, matchesComposerAccelerator } = composerKeybindings
const key = (overrides: Partial<KeyboardEvent> = {}) => ({ key: 'p', code: 'KeyP', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false, defaultPrevented: false, isComposing: false, ...overrides })
test('composer shortcuts are remappable, surface-owned, and do not collide with browser defaults', () => {
  for (const definition of COMPOSER_SHORTCUTS) {
    const entry = getShortcut(`chat.${definition.action}`)!
    assert.equal(entry.register, 'never-global')
    assert.equal(isShortcutRemappable(entry), true)
    for (const platform of ['darwin', 'win32', 'linux'] as const) {
      const normalized = normalizeAcceleratorForCompare(entry.accelerator, platform)
      const collisions = BROWSER_SHORTCUTS.filter(other => other.id !== entry.id && other.accelerator && normalizeAcceleratorForCompare(other.accelerator, platform) === normalized)
      assert.deepEqual(collisions.map(other => other.id), [], `${entry.id} on ${platform}`)
    }
  }
})
test('keyboard matching handles platform modifiers, Option characters, composition and unbinding', () => {
  assert.ok(defaultComposerKeybindings(true).matches(key({ metaKey: true }), 'model-picker'))
  assert.ok(defaultComposerKeybindings(false).matches(key({ ctrlKey: true }), 'model-picker'))
  assert.equal(defaultComposerKeybindings(false).matches(key({ metaKey: true }), 'model-picker'), false)
  assert.ok(defaultComposerKeybindings(true).matches(key({ key: '†', code: 'KeyT', altKey: true }), 'effort-picker'))
  assert.ok(matchesComposerAccelerator(key({ key: 'F8', code: 'F8' }), 'F8', true))
  assert.equal(matchesComposerAccelerator(key({ key: 'F8' }), null, true), false)
  assert.equal(defaultComposerKeybindings(true).matches(key({ metaKey: true, isComposing: true }), 'model-picker'), false)
  assert.equal(defaultComposerKeybindings(true).matches(key({ metaKey: true, repeat: true }), 'model-picker'), false)
})
test('internal chat pages can read and subscribe to live keyboard preferences', () => {
  for (const surface of ['chat', 'newtab'] as const) {
    const requests = getRadiusCoreSurfaceAllowedRequestPaths(surface)
    const subscriptions = getRadiusCoreSurfaceAllowedSubscriptionPaths(surface)
    assert.ok(requests.includes('settings.getKeybindings'))
    assert.ok(subscriptions.includes('settings.onKeybindingsUpdated'))
    assert.ok(requests.includes('settings.getChatModelFavorites'))
    assert.ok(requests.includes('settings.updateChatModelFavorite'))
    assert.ok(subscriptions.includes('settings.onChatModelFavoritesUpdated'))
    // Chat's validated updatePreferences grant is covered by its own dispatch test.
    assert.equal(requests.includes('settings.getPreferences'), false)
  }
})
test('Mac labels list modifiers in the ⌃⌥⇧⌘ order; PC labels are unchanged', () => {
  const mac = defaultComposerKeybindings(true)
  assert.equal(mac.label('provider-previous'), '⇧⌘↑')
  assert.equal(mac.label('provider-next'), '⇧⌘↓')
  assert.equal(mac.label('model-picker'), '⌘P')
  assert.equal(mac.label('speed-toggle'), '⌥F')
  assert.equal(mac.label('model-select-3'), '⌥3')
  const pc = defaultComposerKeybindings(false)
  assert.equal(pc.label('provider-previous'), 'Ctrl+Shift+Up')
  assert.equal(pc.label('provider-next'), 'Ctrl+Shift+Down')
  assert.equal(pc.label('model-picker'), 'Ctrl+P')
  assert.equal(pc.label('speed-toggle'), 'Alt+F')
})

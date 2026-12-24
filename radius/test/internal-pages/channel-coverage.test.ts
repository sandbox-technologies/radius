import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { assertInternalPageChannelCoverage } from '../../src/shared/internal-pages/channel-coverage'
import config from '../../src/shared/radius-core-surfaces/capabilities.json'
import surfaces from '../../src/shared/radius-core-surfaces/surfaces.json'
import { BROWSER_SHORTCUT_TRIGGER_CHANNEL } from '../../src/shared/shortcuts/contracts'

const require = createRequire(import.meta.url)
const { createResourceBundleManifest } = require('../../scripts/build-radius-webui-resources.cjs')
const { bridgeConfigForSurface } = require('../../scripts/build-radius-core-extension.cjs')

test('all declared chat and diff messages have surface-scoped capabilities', () => {
  assert.doesNotThrow(() => assertInternalPageChannelCoverage(config))
})

for (const [group, channels] of Object.entries({
  chatHost: ['newtab:start-chat-result', 'chat:visibility-state',
    'newtab:focus-input', 'newtab:omnibar-focus-changed', 'newtab:auth-completed'],
  diffsHost: ['project-git-diff:set-turn-files', 'project-git-diff:live-turn'],
  diffsPage: ['project-git-diff:stats-changed'],
  shortcutHost: [BROWSER_SHORTCUT_TRIGGER_CHANNEL],
})) {
  for (const channel of channels) {
    test(`removing ${channel} fails the build-time contract check`, () => {
      const broken = structuredClone(config)
      const groups = broken.channelGroups as Record<string, string[]>
      groups[group] = groups[group].filter(entry => entry !== channel)
      assert.throws(() => assertInternalPageChannelCoverage(broken), error =>
        error instanceof Error && error.message.includes(channel))
    })
  }
}

test('the generated WebUI and extension bridges enforce the same scoped channels', () => {
  const manifest = createResourceBundleManifest()
  assert.equal(manifest.bundles.length, surfaces.surfaces.length)
  for (const surface of surfaces.surfaces) {
    const native = manifest.bundles.find((bundle: { name: string }) => bundle.name === surface.name).bridge
    const extension = bridgeConfigForSurface(surface)
    assert.deepEqual(native.allowedEmbedderChannels, extension.allowedEmbedderChannels)
    assert.deepEqual(native.allowedPageChannels, extension.allowedPageChannels)
    assert.equal(native.allowedPageChannels.includes('terminal:close-browser-tab'), surface.name === 'terminal')
    assert.equal(native.allowedPageChannels.includes('project-git-diff:stats-changed'), surface.name === 'diffs')
    assert.equal(native.allowedEmbedderChannels.includes('project-git-diff:live-turn'), surface.name === 'diffs')
    assert.equal(native.allowedEmbedderChannels.includes(BROWSER_SHORTCUT_TRIGGER_CHANNEL), surface.name === 'chat')
  }
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { createWindowNewtabPolicy } from '../../src/main/browser-runtime/window-newtab-policy'
import { modelsForProvider } from '@shared/chat/browser-shell-runtime-provider-data'
import type { BrowserShellProfileRecord } from '@shared/profiles/contracts'
import { prepareWindowCreationUrl } from '../../src/main/browser-runtime/split-url-policy'
import { readNewtabPresentationSeedFromUrl, withNewtabPresentationSeed } from '@shared/internal-pages/newtab-presentation-seed'
import type { BrowserWindowModel } from '@inspector/browser-runtime'

test('main owns defaults, project/source-project memory and profile generations without renderer settings', () => {
  let profile: BrowserShellProfileRecord = { id: 'profile', name: 'Profile', avatar: 'P',
    partition: 'owned', createdAtMs: 1, color: 'blue' }
  const policy = createWindowNewtabPolicy(() => profile, {})
  const models = modelsForProvider('claude-code')
  assert(models.length >= 2)
  const preferences = { radiusChatDefaults: { model: models[0].id, intelligenceLevel: 'high', permissions: 'bypass' },
    chatLastUsedRuntime: { projects: { '/repo': { model: models[1].id } } } }
  policy.update(preferences)
  const plain = policy.seed(), scoped = policy.seed({ projectPath: '/worktree', sourceProjectPath: '/repo' })
  assert.equal(plain.runtime.selection.model, models[0].id)
  assert.equal(scoped.runtime.selection.model, models[1].id)
  assert.notEqual(plain.generation, scoped.generation)
  assert.equal(scoped.runtime.selection.permissionMode, 'bypass')
  const model: BrowserWindowModel = { revision: 1, layoutRevision: 1, ids: [], states: [], groups: [],
    activeTabId: null, layout: { slots: [], activeSlotId: null, focusedCellId: null } }
  const prepared = prepareWindowCreationUrl(model, undefined, withNewtabPresentationSeed('radius://newtab', plain),
    undefined, 'profile', policy.seed, { projectPath: '/repo' })
  assert.equal(readNewtabPresentationSeedFromUrl(prepared.url)?.runtime.selection.model, models[1].id,
    'global URL defaults must not overwrite the native workspace default')
  policy.update({ radiusChatDefaults: { model: models[1].id, intelligenceLevel: 'medium' } })
  assert.equal(policy.seed().runtime.selection.model, models[1].id)
  profile = { ...profile, id: 'private', offTheRecord: true }
  assert.equal(policy.seed().profile.offTheRecord, true)
  assert.equal(policy.seed().profile.id, 'private')
  assert.notEqual(policy.seed().generation, plain.generation)
})

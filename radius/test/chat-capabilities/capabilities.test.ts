import test from 'node:test'
import assert from 'node:assert/strict'

import {
  getBrowserShellRuntimeCapabilities,
  supportsVision,
} from '../../src/shared/chat/capabilities.ts'

test('browser-shell runtime capabilities are honest for current runtimes', () => {
  assert.deepEqual(getBrowserShellRuntimeCapabilities('codex-bridge'), {
    images: true,
    pdfs: true,
    attachments: true,
    mcp: false,
    skills: true,
    checkpoints: false,
  })
})

test('supportsVision mirrors the per-provider images capability', () => {
  assert.equal(supportsVision('codex-bridge'), true)
  assert.equal(supportsVision('codex-bridge', 'some-model-id'), true)
  assert.equal(supportsVision(null), false)
  assert.equal(supportsVision(undefined), false)
})

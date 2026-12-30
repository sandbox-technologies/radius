import test from 'node:test'
import assert from 'node:assert/strict'

import {
  pickExtractor,
} from '../../../src/main/lib/content-fetch/content-fetch-controller.ts'
import {
  getTabContextFlag,
  resetTabContextFlags,
  setTabContextFlag,
} from '../../../src/main/lib/content-fetch/feature-flags.ts'
import '../../../src/main/lib/content-fetch/extractors/index.ts'

test('feature-flag defaults: site extractors on', () => {
  resetTabContextFlags()
  assert.equal(getTabContextFlag('tab-context-generic'), true)
  assert.equal(getTabContextFlag('tab-context-github'), true)
  assert.equal(getTabContextFlag('tab-context-notion'), true)
})

test('flipping a site flag off causes pickExtractor to fall through to generic', () => {
  resetTabContextFlags()
  assert.equal(pickExtractor('https://github.com/foo/bar/issues/1')?.name, 'github')
  setTabContextFlag('tab-context-github', false)
  assert.equal(pickExtractor('https://github.com/foo/bar/issues/1')?.name, 'generic')
  resetTabContextFlags()
})

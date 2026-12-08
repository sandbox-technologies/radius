import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { getModels, getProviders, getSupportedThinkingLevels, clampThinkingLevel } from '@earendil-works/pi-ai/models'
import { getPiCatalogModel } from '../../src/main/lib/pi/pi-model-catalog'
import type { PiInferenceProviderId } from '../../src/shared/pi/inference-providers'

test('demand-loaded main configuration lookup returns the installed catalog without a copied model table', () => {
  for (const provider of getProviders()) for (const model of getModels(provider)) {
    // tsx can materialize distinct ESM/CJS module instances; consumers depend
    // on the installed catalog values, not object identity across loaders.
    assert.deepEqual(getPiCatalogModel(provider as PiInferenceProviderId, model.id), model)
  }
})

test('the pinned data-only model export uses the same model objects and thinking rules as Pi', async () => {
  const sdk = await import('@earendil-works/pi-ai')
  assert.equal(getModels, sdk.getModels)
  assert.equal(clampThinkingLevel, sdk.clampThinkingLevel)
  assert.equal(getSupportedThinkingLevels, sdk.getSupportedThinkingLevels)
  for (const provider of getProviders()) {
    assert.deepEqual(getModels(provider), sdk.getModels(provider))
    for (const model of getModels(provider)) {
      assert.deepEqual(getSupportedThinkingLevels(model), sdk.getSupportedThinkingLevels(model))
      for (const level of ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'] as const) {
        assert.equal(clampThinkingLevel(model, level), sdk.clampThinkingLevel(model, level))
      }
    }
  }
})

test('the catalog implementation has only its generated data dependency, not provider transports', () => {
  const models = new URL(import.meta.resolve('@earendil-works/pi-ai/models'))
  const code = readFileSync(models, 'utf8')
  assert.deepEqual([...code.matchAll(/^import .*? from ["'](.*?)["'];?$/gm)].map(match => match[1]), ['./models.generated.js'])
  assert.doesNotMatch(code, /import\s*\(|require\s*\(/)
  assert.doesNotMatch(readFileSync(new URL('./models.generated.js', models), 'utf8'), /\bimport\b|require\s*\(/)
})

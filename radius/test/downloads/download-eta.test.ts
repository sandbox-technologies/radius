import assert from 'node:assert/strict'
import test from 'node:test'

import { formatDownloadEta } from '../../src/shared/downloads/eta.ts'

test('download ETA shows seconds under a minute, rounded up', () => {
  assert.equal(formatDownloadEta(0.2), '1s')
  assert.equal(formatDownloadEta(12), '12s')
  assert.equal(formatDownloadEta(58.1), '59s')
})

test('download ETA carries a rounded-up 60 seconds into the next minute', () => {
  assert.equal(formatDownloadEta(59.5), '1m')
  assert.equal(formatDownloadEta(119.5), '2m')
  assert.equal(formatDownloadEta(3599.5), '1h')
})

test('download ETA shows minutes and seconds under an hour', () => {
  assert.equal(formatDownloadEta(60), '1m')
  assert.equal(formatDownloadEta(61), '1m 1s')
  assert.equal(formatDownloadEta(150.2), '2m 31s')
})

test('download ETA carries a rounded-up 60 minutes into the next hour', () => {
  assert.equal(formatDownloadEta(3600), '1h')
  assert.equal(formatDownloadEta(3601), '1h 1m')
  assert.equal(formatDownloadEta(7199), '2h')
  assert.equal(formatDownloadEta(5400), '1h 30m')
})

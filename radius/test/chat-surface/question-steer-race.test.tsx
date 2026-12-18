// @vitest-environment node
import { expect, it } from 'vitest'
import { steerServiceFixture } from '../chat/steer-service-fixture'

it('rejects a stale question without redirecting it to another turn', async () => {
  const f = steerServiceFixture()
  expect(await f.direct('old')).toMatchObject({ ok: false })
  expect(f.deliveries).toHaveLength(0)
  expect(f.fallback).toHaveLength(0)
})

it.each([true, false])('only a regular steer can fall back to the queue, question=%s', async question => {
  const f = steerServiceFixture({ dispatch: async () => 'Original turn ended' })
  const result = await f.direct(question ? 'turn' : undefined)
  expect(result.ok).toBe(!question)
  expect(f.fallback).toHaveLength(question ? 0 : 1)
  expect(f.notices).toHaveLength(0)
})

it('delivers duplicate answers once and records the steer only after acceptance', async () => {
  const pending = Promise.withResolvers<null>()
  const f = steerServiceFixture({ dispatch: () => pending.promise })
  const results = [f.direct('turn'), f.direct('turn')]
  expect(f.notices).toHaveLength(0)
  pending.resolve(null)
  expect((await Promise.all(results)).every(result => result.ok)).toBe(true)
  expect(f.deliveries).toMatchObject([{ message: 'Yes' }])
  expect(f.notices).toHaveLength(1)
})

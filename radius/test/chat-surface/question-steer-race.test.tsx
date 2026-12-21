// @vitest-environment node
import { setImmediate } from 'node:timers/promises'
import { expect, it } from 'vitest'
import { fixture } from '../chat/steer-bridge-fixture'

const answer = {
  type: 'steer', chatId: 'chat', clientMessageId: 'answer', text: 'Yes',
  preserveDraft: true, expectedTurnId: 'turn',
}

it('rejects stale answers without steering or queueing them', () => {
  const f = fixture()
  f.replace()
  f.direct(answer)
  expect(f.requests).toHaveLength(0)
  expect(f.results).toMatchObject([{ clientMessageId: 'answer', ok: false }])
  expect(f.fallback).toHaveLength(0)
})

it.each(['completed', 'replaced'])('does not redirect a rejected answer when the original turn is %s', async state => {
  const f = fixture()
  f.direct(answer)
  if (state === 'replaced') f.replace()
  else f.stop()
  f.reply({ ok: false, error: 'Original turn ended' })
  await setImmediate()
  expect(f.requests).toHaveLength(1)
  expect(f.results).toMatchObject([{ clientMessageId: 'answer', ok: false }])
  expect(f.fallback).toHaveLength(0)
})

it('delivers duplicate answer events once and persists only after acceptance', async () => {
  const f = fixture()
  f.direct(answer)
  f.direct(answer)
  expect(f.requests).toMatchObject([{ turnId: 'turn', requestId: 'request', message: 'Yes', clientMessageId: 'answer' }])
  expect(f.results).toHaveLength(0)
  f.reply({ ok: true })
  await setImmediate()
  expect(f.results).toMatchObject([{ clientMessageId: 'answer', ok: true }])
  expect(f.requests[0].metadata).toMatchObject({ delivery: 'steer', turnId: 'turn' })
})

it.each([true, false])('targets the original request with mixed attachments and handles acceptance=%s', async ok => {
  const f = fixture()
  const image = { id: 'image', originalName: 'image.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,aW1hZ2U=' }
  const text = { id: 'text', originalName: 'notes.txt', mimeType: 'text/plain', dataUrl: 'data:text/plain;base64,aGk=' }
  const imageAttachments = [image, f.file, text]
  f.direct({ type: 'steer', chatId: 'chat', clientMessageId: 'files', text: 'Inspect', imageAttachments })
  f.replace()
  await setImmediate()
  expect(f.requests).toMatchObject([{
    turnId: 'turn', requestId: 'request', attachments: [f.file, text],
    images: [{ type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' }],
  }])
  f.reply(ok ? { ok: true } : { ok: false, error: 'Not readable' })
  await setImmediate()
  expect(f.requests).toHaveLength(1)
  if (ok) {
    expect(f.requests[0].metadata).toMatchObject({ imageAttachments, turnId: 'turn' })
  } else {
    expect(f.fallback).toMatchObject([{ clientMessageId: 'files', imageAttachments }])
  }
})

it.each([true, false])('only rolls back the original queued ID on refusal (accepted=%s)', async accepted => {
  const commands: unknown[] = []
  const f = fixture(async command => {
    commands.push(command)
    return accepted
  })
  f.queue({ type: 'queue-steer', chatId: 'chat', queuedMessageId: 'original' })
  await setImmediate()
  expect(commands).toEqual([{ action: 'steer', conversationId: 'chat', id: 'original' }])
  expect(f.results).toEqual(accepted ? [] : [{ clientMessageId: 'original', ok: false, queued: true }])
  expect(f.fallback).toHaveLength(0)
})

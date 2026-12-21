import assert from 'node:assert/strict'
import test from 'node:test'
import { JSDOM } from 'jsdom'
import React, { act, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import {
  getStoredImageAttachment,
  getStoredImageAttachmentDataUrl,
  materializeImageAttachmentsForSend,
  resetImageAttachmentStoreAvailabilityForTests,
  stripTransientAttachmentData,
  useBrowserShellImageAttachments,
} from '../../src/renderer/features/chat/input/browser-shell-image-attachments'

type StoredRecord = NonNullable<Awaited<ReturnType<typeof getStoredImageAttachment>>>

// Controllable storage completions reproduce acceptance racing an outstanding
// cache write. Reads/deletes still run asynchronously like IndexedDB requests.
function createAttachmentStore(deferWrites: boolean) {
  const records = new Map<string, StoredRecord>()
  const writes: Array<() => void> = []
  function request<T>(run: () => T, defer = false) {
    const result = { result: undefined as T | undefined, onsuccess: undefined as (() => void) | undefined }
    const complete = () => {
      result.result = run()
      result.onsuccess?.()
    }
    if (defer) writes.push(complete)
    else queueMicrotask(complete)
    return result
  }
  const database = {
    close() {},
    transaction: () => ({
      objectStore: () => ({
        put: (record: StoredRecord) => request(() => { records.set(record.id, record); return record.id }, deferWrites),
        get: (id: string) => request(() => records.get(id)),
        delete: (id: string) => request(() => { records.delete(id) }),
      }),
    }),
  }
  return {
    indexedDB: { open: () => request(() => database) },
    finishWrites: () => { writes.splice(0).forEach(complete => complete()) },
  }
}

async function withAttachmentHook(
  deferWrites: boolean,
  run: (current: () => ReturnType<typeof useBrowserShellImageAttachments>, finishWrites: () => void) => Promise<void>,
) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>')
  const store = createAttachmentStore(deferWrites)
  const replacements = { window: dom.window, document: dom.window.document, indexedDB: store.indexedDB, IS_REACT_ACT_ENVIRONMENT: true }
  const originals = Object.keys(replacements).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  for (const [key, value] of Object.entries(replacements)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  resetImageAttachmentStoreAvailabilityForTests()
  let current!: ReturnType<typeof useBrowserShellImageAttachments>
  function Probe() {
    current = useBrowserShellImageAttachments()
    return null
  }
  const root = createRoot(dom.window.document.getElementById('root')!)
  try {
    await act(async () => root.render(<StrictMode><Probe /></StrictMode>))
    const initial = current
    await act(async () => root.render(<StrictMode><Probe /></StrictMode>))
    assert.equal(current, initial, 'unrelated parent renders preserve the attachment controller')
    await run(() => current, store.finishWrites)
  } finally {
    await act(async () => { store.finishWrites() })
    await act(async () => root.unmount())
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
    resetImageAttachmentStoreAvailabilityForTests()
    dom.window.close()
  }
}

for (const deferWrites of [false, true]) {
  test(`accepted images remain available for previews/resends with ${deferWrites ? 'pending' : 'completed'} storage`, async () => {
    await withAttachmentHook(deferWrites, async (current, finishWrites) => {
      const empty = current()
      await act(async () => current().addFiles([new File(['sent-image'], 'sent.png', { type: 'image/png' })], 'paste'))
      assert.notEqual(current(), empty)
      const sentId = current().attachments[0]!.id
      const sentMetadata = stripTransientAttachmentData(await materializeImageAttachmentsForSend(current().attachments))
      assert.equal(sentMetadata[0]!.dataUrl, undefined)
      assert.equal(sentMetadata[0]!.absolutePath, undefined)
      await act(async () => current().addFiles([new File(['new-image'], 'new.png', { type: 'image/png' })], 'paste'))
      const newId = current().attachments[1]!.id
      await act(async () => current().clearAttachments([sentId]))
      assert.deepEqual(current().attachments.map(item => item.id), [newId])
      await act(async () => { finishWrites() })
      assert.equal(await getStoredImageAttachmentDataUrl(sentId), 'data:image/png;base64,c2VudC1pbWFnZQ==')

      await act(async () => { assert.equal(current().undoAttachmentChange(), true) })
      assert.equal(current().attachments.length, 0)
      assert.equal(current().canUndoAttachmentChange, false, 'sent items are removed from composer undo history')
      await act(async () => { assert.equal(current().redoAttachmentChange(), true) })
      assert.deepEqual(current().attachments.map(item => item.id), [newId])
      await act(async () => { finishWrites() })
      assert.ok(await getStoredImageAttachment(sentId), 'undo/redo of new input cannot delete the sent image')

      await act(async () => current().restoreAttachments(sentMetadata))
      const resend = await materializeImageAttachmentsForSend(current().attachments.filter(item => item.id === sentId))
      assert.equal(resend[0]!.dataUrl, 'data:image/png;base64,c2VudC1pbWFnZQ==')
    })
  })
}

test('send cleanup preserves pending sent data while manual removal still deletes pending discarded data', async () => {
  await withAttachmentHook(true, async (current, finishWrites) => {
    await act(async () => current().addFiles([
      new File(['sent'], 'sent.png', { type: 'image/png' }),
      new File(['discarded'], 'discarded.png', { type: 'image/png' }),
    ]))
    const [sent, discarded] = current().attachments
    await act(async () => current().removeAttachment(discarded!.id))
    await act(async () => current().clearAttachments([sent!.id]))
    await act(async () => { finishWrites() })
    assert.ok(await getStoredImageAttachment(sent!.id))
    assert.equal(await getStoredImageAttachment(discarded!.id), null)
  })
})

test('clearing the whole composer also retains image saves that finish after send', async () => {
  await withAttachmentHook(true, async (current, finishWrites) => {
    await act(async () => current().addFiles([new File(['sent'], 'sent.png', { type: 'image/png' })]))
    const id = current().attachments[0]!.id
    await act(async () => current().clearAttachments())
    await act(async () => { finishWrites() })
    assert.equal(current().attachments.length, 0)
    assert.equal(current().canUndoAttachmentChange, false)
    assert.ok(await getStoredImageAttachment(id))
  })
})

test('acceptance retains both pending saves when an image is undone and redone before sending', async () => {
  await withAttachmentHook(true, async (current, finishWrites) => {
    await act(async () => current().addFiles([new File(['sent'], 'sent.png', { type: 'image/png' })]))
    const id = current().attachments[0]!.id
    await act(async () => { current().undoAttachmentChange() })
    await act(async () => { current().redoAttachmentChange() })
    await act(async () => current().clearAttachments([id]))
    await act(async () => { finishWrites() })
    assert.ok(await getStoredImageAttachment(id))
    assert.equal(current().canUndoAttachmentChange, false)
    assert.equal(current().canRedoAttachmentChange, false)
  })
})

for (const undoBeforeAcceptance of [false, true]) {
  test(`acceptance preserves newer attachment order in ${undoBeforeAcceptance ? 'redo' : 'undo'} history`, async () => {
    await withAttachmentHook(false, async (current) => {
      await act(async () => current().addFiles([new File(['sent'], 'sent.png', { type: 'image/png' })]))
      const sentId = current().attachments[0]!.id
      await act(async () => current().addFiles([
        new File(['B'], 'B.png', { type: 'image/png' }),
        new File(['C'], 'C.png', { type: 'image/png' }),
      ]))
      const [, b, c] = current().attachments
      await act(async () => current().removeAttachment(b!.id))
      if (undoBeforeAcceptance) await act(async () => { current().undoAttachmentChange() })
      await act(async () => current().clearAttachments([sentId]))
      if (undoBeforeAcceptance) await act(async () => { current().redoAttachmentChange() })
      assert.deepEqual(current().attachments.map(item => item.id), [c!.id])
      await act(async () => { current().undoAttachmentChange() })
      assert.deepEqual(current().attachments.map(item => item.id), [b!.id, c!.id])
      await act(async () => { current().undoAttachmentChange() })
      assert.deepEqual(current().attachments, [])
      await act(async () => { current().redoAttachmentChange() })
      assert.deepEqual(current().attachments.map(item => item.id), [b!.id, c!.id])
    })
  })
}

test('attachments cleared for a send that never went out come back with their file, even without storage', async () => {
  await withAttachmentHook(true, async (current) => {
    await act(async () => current().addFiles([new File(['only-copy'], 'only.png', { type: 'image/png' })], 'paste'))
    const taken = current().attachments
    await act(async () => current().clearAttachments())
    assert.equal(current().attachments.length, 0)
    await act(async () => current().returnAttachments(taken))
    await act(async () => current().returnAttachments(taken))
    assert.deepEqual(current().attachments.map(item => item.id), [taken[0]!.id])
    const [ready] = await materializeImageAttachmentsForSend(current().attachments)
    assert.equal(ready!.dataUrl, 'data:image/png;base64,b25seS1jb3B5')
  })
})

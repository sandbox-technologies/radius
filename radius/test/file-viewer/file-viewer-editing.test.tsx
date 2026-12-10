import assert from 'node:assert/strict'
import test from 'node:test'
import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import { useFileViewerEditing } from '../../src/renderer/features/file-viewer/use-file-viewer-editing.ts'
import type { BrowserShellReadTextFileResponse, BrowserShellWriteTextFileRequest, BrowserShellWriteTextFileResponse } from '../../src/shared/files/contracts.ts'

type TextFile = Extract<BrowserShellReadTextFileResponse, { previewKind: 'text' }>

test('file editing saves snapshots, retains failed drafts and guards navigation', async (context) => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://radius.test' })
  const beforeUnloadListeners = new Set<unknown>()
  const addEventListener = dom.window.addEventListener.bind(dom.window)
  const removeEventListener = dom.window.removeEventListener.bind(dom.window)
  context.mock.method(dom.window, 'addEventListener', (type, listener, options) => {
    if (type === 'beforeunload') beforeUnloadListeners.add(listener)
    return addEventListener(type, listener, options)
  })
  context.mock.method(dom.window, 'removeEventListener', (type, listener, options) => {
    if (type === 'beforeunload') beforeUnloadListeners.delete(listener)
    return removeEventListener(type, listener, options)
  })
  const previousWindow = globalThis.window
  const previousDocument = globalThis.document
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
  const root = createRoot(dom.window.document.getElementById('root')!)
  const original = {
    success: true as const, previewKind: 'text' as const, path: '/project/file.ts',
    content: 'original', sizeBytes: 8, readBytes: 8, truncated: false, mtimeMs: 1, revision: 'a'.repeat(64),
  }
  let controls: ReturnType<typeof useFileViewerEditing>
  let savedContent: string | null = null
  let disk: TextFile = original
  let discarded = 0
  let focusRestored = 0
  let writes: BrowserShellWriteTextFileRequest[] = []
  let nextResult: BrowserShellWriteTextFileResponse = { success: false, path: original.path, error: 'Changed on disk', conflict: true, recoveryPath: '/recovery/previous-file.ts' }
  let settle: ((response: BrowserShellWriteTextFileResponse) => void) | undefined
  let defer = false
  const writeTextFile = async (request: BrowserShellWriteTextFileRequest) => {
    writes.push(request)
    if (defer) return new Promise<BrowserShellWriteTextFileResponse>((resolve) => { settle = resolve })
    return nextResult
  }
  Object.assign(dom.window, { browserShell: { writeTextFile }, confirm: () => false })
  function Harness({ file = original, autoSave = false }: { file?: TextFile | null; autoSave?: boolean }) {
    const [loadedFile, setLoadedFile] = React.useState(file)
    React.useEffect(() => { setLoadedFile(file) }, [file])
    controls = useFileViewerEditing({
      file: loadedFile,
      autoSave,
      onSaved: (response) => {
        savedContent = response.content
        disk = response
        setLoadedFile(response)
      },
      onDiscard: () => {
        discarded += 1
        setLoadedFile({ ...disk })
      },
      onDiscardCancelled: () => { focusRestored += 1 },
    })
    return null
  }
  const edit = (contents: string) => {
    controls.onEditChange({ file: { name: original.path, contents } } as Parameters<typeof controls.onEditChange>[0])
  }
  try {
    await React.act(async () => { root.render(<Harness />) })
    assert.equal(controls!.editing, true, 'text files are editable without entering edit mode')
    assert.equal(controls!.dirty, false)
    assert.equal(beforeUnloadListeners.size, 0, 'opening a clean file must not register an unload guard')
    const cleanUnload = new dom.window.Event('beforeunload', { cancelable: true })
    dom.window.dispatchEvent(cleanUnload)
    assert.equal(cleanUnload.defaultPrevented, false)
    await React.act(async () => { edit('changed') })
    assert.equal(controls!.editing, true)
    assert.equal(controls!.dirty, true)
    assert.equal(beforeUnloadListeners.size, 1, 'unsaved edits register an unload guard')
    assert.equal(controls!.allowNavigation(), false)
    assert.equal(focusRestored, 1, 'cancelling file navigation restores editor focus')
    const beforeUnload = new dom.window.Event('beforeunload', { cancelable: true })
    dom.window.dispatchEvent(beforeUnload)
    assert.equal(beforeUnload.defaultPrevented, true)

    await React.act(async () => { await controls.save() })
    assert.equal(controls!.saveError, 'Changed on disk')
    assert.equal(controls!.recoveryPath, '/recovery/previous-file.ts')
    assert.equal(controls!.editing, true)
    assert.equal(controls!.dirty, true)
    assert.deepEqual(writes[0], { path: original.path, content: 'changed', expectedRevision: original.revision })

    nextResult = { success: true, path: original.path, revision: 'b'.repeat(64), sizeBytes: 7, mtimeMs: 2 }
    defer = true
    const shortcut = new dom.window.KeyboardEvent('keydown', { key: 's', metaKey: true, cancelable: true })
    await React.act(async () => { dom.window.dispatchEvent(shortcut) })
    assert.equal(shortcut.defaultPrevented, true)
    assert.equal(controls!.saving, true)
    assert.equal(beforeUnloadListeners.size, 1, 'saving retains the unload guard')
    assert.equal(controls!.allowNavigation(), false)
    assert.equal(focusRestored, 1, 'blocked navigation during save does not steal focus')
    await React.act(async () => { await controls.save() })
    assert.equal(writes.length, 2)
    await React.act(async () => { settle?.(nextResult) })
    assert.equal(savedContent, 'changed')
    assert.equal(controls!.editing, true, 'saving keeps the file editable')
    assert.equal(controls!.dirty, false)
    assert.equal(controls!.recoveryPath, null, 'successful saves clear recovery UI after the baseline updates')
    assert.equal(beforeUnloadListeners.size, 0, 'saving a clean baseline removes the unload guard')

    await React.act(async () => { edit('discard me') })
    await React.act(async () => { controls.discard() })
    assert.equal(discarded, 0)
    assert.equal(focusRestored, 2, 'cancelling discard restores the existing editor')
    dom.window.confirm = () => true
    await React.act(async () => { controls.discard() })
    assert.equal(discarded, 1)
    assert.equal(focusRestored, 2, 'confirmed discard does not restore the old editor')
    assert.equal(controls!.editing, true, 'discarding reloads an editable file')
    assert.equal(controls!.dirty, false)
    assert.equal(beforeUnloadListeners.size, 0, 'discarding removes the unload guard')
    await React.act(async () => { edit('changed') })
    assert.equal(controls!.dirty, false, 'discard restores the last saved baseline')

    await React.act(async () => { root.render(<Harness file={{ ...original, truncated: true }} />); })
    assert.equal(controls!.canEdit, false)
    assert.equal(controls!.editing, false)
    await React.act(async () => { root.render(<Harness file={{ ...original, revision: null }} />) })
    assert.equal(controls!.canEdit, false)
    assert.equal(controls!.editing, false)
    await React.act(async () => { root.render(<Harness file={null} />) })
    assert.equal(controls!.editing, false)

    await React.act(async () => { root.render(<Harness />) })
    assert.equal(controls!.editing, true, 'loading another text file starts editing automatically')
    await React.act(async () => { edit('first save') })
    let saving: Promise<void>
    await React.act(async () => { saving = controls.save() })
    await React.act(async () => { edit('typed during save'); settle?.(nextResult); await saving })
    assert.equal(controls!.editing, true)
    assert.equal(controls!.dirty, true)
    defer = false
    await React.act(async () => { await controls.save() })
    assert.equal(writes.at(-1)?.expectedRevision, nextResult.revision)
    assert.equal(savedContent, 'typed during save')

    writes = []
    await React.act(async () => { edit('typed during save') })
    await React.act(async () => { await controls.save() })
    assert.equal(writes.length, 0)
    let allowed = false
    await React.act(async () => { allowed = controls.allowNavigation() })
    assert.equal(allowed, true)
    const nextFile = { ...original, path: '/project/next.ts', content: 'next', revision: 'c'.repeat(64) }
    await React.act(async () => { root.render(<Harness file={nextFile} />) })
    assert.equal(controls!.editing, true)
    await React.act(async () => { edit('next edited'); await controls.save() })
    assert.equal(writes.at(-1)?.path, nextFile.path)
    assert.equal(writes.at(-1)?.expectedRevision, nextFile.revision)

    const markdown = { ...original, path: '/project/notes.md', content: '# Original' }
    const pending = new Map<number, () => void>()
    let timerId = 0
    context.mock.method(dom.window, 'setTimeout', (handler: () => void) => {
      timerId += 1
      pending.set(timerId, handler)
      return timerId
    })
    context.mock.method(dom.window, 'clearTimeout', (id: number) => { pending.delete(id) })
    const runAutosave = () => {
      assert.equal(pending.size, 1)
      const [id, handler] = [...pending][0]
      pending.delete(id)
      handler()
    }
    await React.act(async () => { root.render(<Harness file={markdown} autoSave />) })
    assert.equal(pending.size, 0, 'opening a file does not write it')
    writes = []
    let serializations = 0
    const lazyDraft = (text: string) => () => {
      serializations += 1
      return text
    }
    await React.act(async () => { controls.updateDraft(lazyDraft('# Heading')) })
    const firstTimer = timerId
    await React.act(async () => { controls.updateDraft(lazyDraft('# Heading edited')) })
    assert.equal(pending.has(firstTimer), false)
    assert.equal(serializations, 0, 'typing does not serialize the document')
    assert.equal(writes.length, 0)
    defer = true
    await React.act(async () => { runAutosave() })
    assert.deepEqual(writes[0], { path: markdown.path, content: '# Heading edited', expectedRevision: markdown.revision })
    assert.equal(serializations, 1)
    await React.act(async () => { controls.updateDraft(lazyDraft('# Heading edited again')) })
    assert.equal(pending.size, 0, 'an in-progress save does not overlap the next one')
    await React.act(async () => { settle?.({ success: true, path: markdown.path, revision: 'second', sizeBytes: 16, mtimeMs: 2 }) })
    assert.equal(controls!.dirty, true)
    assert.equal(serializations, 1, 'completing a write does not serialize a newer draft')
    await React.act(async () => { runAutosave() })
    assert.equal(serializations, 2)
    assert.deepEqual(writes[1], { path: markdown.path, content: '# Heading edited again', expectedRevision: 'second' })
    await React.act(async () => { settle?.({ success: false, path: markdown.path, error: 'Changed on disk', conflict: true }) })
    assert.equal(controls!.saveError, 'Changed on disk')
    assert.equal(controls!.dirty, true)
    assert.equal(pending.size, 0, 'a failed automatic save waits for manual recovery')
    await React.act(async () => { controls.updateDraft(lazyDraft('# Heading edited')); await controls.save() })
    assert.equal(controls!.dirty, false)
    assert.equal(controls!.saveError, null)
    assert.equal(writes.length, 2, 'reverting to saved content does not write again')
  } finally {
    await React.act(async () => { root.unmount() })
    dom.window.close()
    Object.assign(globalThis, { window: previousWindow, document: previousDocument, IS_REACT_ACT_ENVIRONMENT: false })
  }
})

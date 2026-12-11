import * as React from 'react'
import type { FileEditChangeHandler } from '@pierre/diffs/react'
import {
  FILE_VIEWER_DISCARD_CONFIRMATION_MESSAGE,
  type BrowserShellReadTextFileResponse,
  type BrowserShellWriteTextFileRequest,
  type BrowserShellWriteTextFileResponse,
} from '@shared/files/contracts'

type TextFile = Extract<BrowserShellReadTextFileResponse, { previewKind: 'text' }>
type FileDraft = string | (() => string)
type EditSession = { original: TextFile; draft: FileDraft; saving: boolean }
const AUTO_SAVE_DELAY_MS = 650

function readDraft(draft: FileDraft): string {
  return typeof draft === 'function' ? draft() : draft
}

async function writeTextFile(request: BrowserShellWriteTextFileRequest): Promise<BrowserShellWriteTextFileResponse> {
  const corona = (window as Window & {
    chrome?: { corona?: { fs?: { write?: (request: BrowserShellWriteTextFileRequest) => Promise<BrowserShellWriteTextFileResponse> } } }
  }).chrome?.corona?.fs
  return typeof corona?.write === 'function'
    ? await corona.write(request)
    : await window.browserShell.writeTextFile(request)
}

export function useFileViewerEditing({
  file,
  autoSave = false,
  onSaved,
  onDiscard,
  onDiscardCancelled,
}: {
  file: TextFile | null
  autoSave?: boolean
  onSaved: (response: TextFile) => void
  onDiscard: () => void
  onDiscardCancelled: () => void
}) {
  const sessionRef = React.useRef<EditSession | null>(null)
  const [editing, setEditing] = React.useState(false)
  const [dirty, setDirty] = React.useState(false)
  const [saving, setSaving] = React.useState(false)
  const [editGeneration, setEditGeneration] = React.useState(0)
  const [saveError, setSaveError] = React.useState<string | null>(null)
  const [recoveryPath, setRecoveryPath] = React.useState<string | null>(null)
  const canEdit = Boolean(file && !file.truncated && file.revision)

  const finish = React.useCallback(() => {
    sessionRef.current = null
    setEditing(false)
    setDirty(false)
    setSaving(false)
    setSaveError(null)
    setRecoveryPath(null)
  }, [])

  React.useEffect(() => {
    if (sessionRef.current?.original === file) return
    finish()
    if (!file || !canEdit) return
    sessionRef.current = { original: file, draft: file.content, saving: false }
    setEditing(true)
  }, [canEdit, file, finish])

  const updateDraft = React.useCallback((draft: FileDraft) => {
    const session = sessionRef.current
    if (!session || session.draft === draft) return
    session.draft = draft
    setDirty(draft !== session.original.content)
    if (autoSave) setEditGeneration((generation) => generation + 1)
  }, [autoSave])
  const onEditChange = React.useCallback<FileEditChangeHandler<undefined, undefined>>((event) => {
    updateDraft(event.file.contents)
  }, [updateDraft])

  const allowNavigation = React.useCallback(() => {
    const session = sessionRef.current
    if (session?.saving) return false
    if (session && session.draft !== session.original.content && !window.confirm(FILE_VIEWER_DISCARD_CONFIRMATION_MESSAGE)) {
      onDiscardCancelled()
      return false
    }
    finish()
    return true
  }, [finish, onDiscardCancelled])

  const discard = React.useCallback(() => {
    if (allowNavigation()) onDiscard()
  }, [allowNavigation, onDiscard])

  const save = React.useCallback(async () => {
    const session = sessionRef.current
    if (!session || session.saving || !session.original.revision || session.draft === session.original.content) return
    const draft = session.draft
    try {
      const content = readDraft(draft)
      if (content === session.original.content) {
        session.draft = content
        setDirty(false)
        setSaveError(null)
        setRecoveryPath(null)
        return
      }

      session.saving = true
      setSaving(true)
      setSaveError(null)
      const result = await writeTextFile({ path: session.original.path, content, expectedRevision: session.original.revision })
      if (sessionRef.current !== session) return
      if (!result.success) {
        setSaveError(result.error)
        if (result.recoveryPath) setRecoveryPath(result.recoveryPath)
        return
      }
      setRecoveryPath(null)
      const saved: TextFile = {
        ...session.original,
        content,
        revision: result.revision,
        sizeBytes: result.sizeBytes,
        readBytes: result.sizeBytes,
        mtimeMs: result.mtimeMs,
      }
      session.original = saved
      // A newer formatted draft must wait for the next autosave to serialize.
      if (session.draft === draft) session.draft = content
      const hasNewEdits = session.draft !== content
      setDirty(hasNewEdits)
      if (autoSave || !hasNewEdits) onSaved(saved)
    } catch (error) {
      if (sessionRef.current === session) setSaveError(error instanceof Error ? error.message : String(error))
    } finally {
      session.saving = false
      if (sessionRef.current === session) setSaving(false)
    }
  }, [autoSave, onSaved])

  React.useEffect(() => {
    if (!autoSave || !dirty || saving || saveError) return
    const timeout = window.setTimeout(() => { void save() }, AUTO_SAVE_DELAY_MS)
    return () => window.clearTimeout(timeout)
  }, [autoSave, dirty, editGeneration, save, saveError, saving])

  React.useEffect(() => {
    if (!editing || (!dirty && !saving)) return
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      const session = sessionRef.current
      if (!session || (!session.saving && session.draft === session.original.content)) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload)
    }
  }, [editing, dirty, saving])

  React.useEffect(() => {
    if (!editing) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 's') return
      event.preventDefault()
      event.stopPropagation()
      void save()
    }
    window.addEventListener('keydown', handleKeyDown, true)
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [editing, save])

  const copyDraft = React.useCallback(async () => {
    const session = sessionRef.current
    if (!session) return false
    await navigator.clipboard.writeText(readDraft(session.draft))
    return true
  }, [])

  return { canEdit, editing, dirty, saving, saveError, recoveryPath, onEditChange, updateDraft, allowNavigation, discard, save, copyDraft }
}

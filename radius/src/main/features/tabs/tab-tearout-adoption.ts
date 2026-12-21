import type { BrowserWindow } from 'electron'
import type { PendingTearOutAdoption } from '@shared/tabs/tab-tearout'

export type NativeAdoptionSession = {
  sourceWindowId: number
  adoptionClaimed?: boolean
  closeSourceWindow: boolean
}

export type CommitNativeAdoptionDeps<Session extends NativeAdoptionSession = NativeAdoptionSession> = {
  pendingAdoptions: Map<number, PendingTearOutAdoption>
  transferNative?: (
    source: BrowserWindow,
    target: BrowserWindow,
    pending: PendingTearOutAdoption,
  ) => Promise<NonNullable<PendingTearOutAdoption['nativeCommit']>>
  cleanupPreviewSession: (
    previewSessionId: string,
    reasonWindowId: undefined,
    mode: 'commit' | 'cancel',
  ) => Promise<void> | void
  onWindowAdopted: (window: BrowserWindow) => void
  getWindow: (windowId: number) => BrowserWindow | null
  sourceOwnsPendingTransfer: (session: Session, pending: PendingTearOutAdoption) => boolean
  pendingAvailableEvent: string
}

/** Commit a native tab transfer into the destination window, then present it. */
export async function commitNativeAdoption<Session extends NativeAdoptionSession>(
  {
    pendingAdoptions,
    transferNative,
    cleanupPreviewSession,
    onWindowAdopted,
    getWindow,
    sourceOwnsPendingTransfer,
    pendingAvailableEvent,
  }: CommitNativeAdoptionDeps<Session>,
  session: Session,
  target: BrowserWindow,
): Promise<void> {
  const pending = pendingAdoptions.get(target.id)
  const source = getWindow(session.sourceWindowId)
  if (!transferNative || !pending || !source || source.isDestroyed()) throw Error('The native transfer owner is unavailable')
  // No renderer ACK or document readiness controls native ownership. Preserve
  // the small application handoff for an adapter that may attach much later.
  session.adoptionClaimed = true
  let committed = false
  try {
    const nativeCommit = await transferNative(source, target, pending)
    committed = true
    const applicationHandoff = { ...pending, nativeCommit }
    cleanupPreviewSession(pending.previewSessionId, undefined, 'commit')
    if (!target.isDestroyed()) {
      pendingAdoptions.set(target.id, applicationHandoff)
      if (!target.isVisible()) target.showInactive()
      onWindowAdopted(target)
      target.webContents.send(pendingAvailableEvent, { previewSessionId: pending.previewSessionId })
    }
    if (session.closeSourceWindow && !source.isDestroyed() && source.getBrowserTabs().length === 0) source.close()
  } catch (error) {
    // A presentation failure cannot return already-transferred tabs or close
    // their destination. Only a verified unconsumed native transfer cancels.
    if (!committed && sourceOwnsPendingTransfer(session, pending)) {
      cleanupPreviewSession(pending.previewSessionId, undefined, 'cancel')
    }
    throw error
  }
}

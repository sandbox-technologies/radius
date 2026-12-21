import type { SpacePresentationPreparation } from './profile-spaces-controller'

export interface ReloadTarget {
  isDestroyed(): boolean
  getOSProcessId(): number
  isLoadingMainFrame(): boolean
  getRestorableHostState?(): { phase: string; checkpointBytes: number }
  _acquireBackgroundRendering?(): number
  _releaseBackgroundRendering?(lease: number): boolean
  once(event: string, listener: () => void): unknown
  removeListener(event: string, listener: () => void): unknown
}

// Restoration IPC protects execution only after did-finish-load. A discarded
// hidden Space must first load its replacement document. Hold a native hidden
// rendering lease for that gap only; never show, select or reload it here.
export function prepareSpaceWithReloadProtection(
  target: ReloadTarget,
  prepare: () => SpacePresentationPreparation,
): SpacePresentationPreparation {
  if (!target.getRestorableHostState || !target._acquireBackgroundRendering || !target._releaseBackgroundRendering
    || target.isDestroyed() || (target.getOSProcessId() > 0 && !target.isLoadingMainFrame())) return prepare()
  const state = target.getRestorableHostState()
  if (!state.checkpointBytes || (state.phase !== 'checkpointed' && state.phase !== 'restoring')) return prepare()

  let token: number | undefined
  let stopped = false
  const release = (id: number) => {
    if (target.isDestroyed()) return
    try {
      if (!target._releaseBackgroundRendering?.(id)) console.warn('[spaces] Reload protection no longer held')
    } catch (error) {
      console.warn('[spaces] Could not release reload protection', error)
    }
  }
  const stop = () => {
    if (stopped) return
    stopped = true
    clearTimeout(deadline)
    target.removeListener('did-start-loading', start)
    target.removeListener('did-finish-load', stop)
    target.removeListener('did-stop-loading', stop)
    target.removeListener('render-process-gone', stop)
    target.removeListener('destroyed', stop)
    if (token !== undefined) release(token)
  }
  const start = () => {
    if (stopped || target.isDestroyed()) return
    try {
      if (target.getRestorableHostState?.().phase !== 'restoring') return
      const id = target._acquireBackgroundRendering?.()
      // Native visibility notifications can reenter cleanup during acquisition.
      if (stopped && id !== undefined) release(id)
      else token = id
    } catch (error) {
      // Never throw through an Electron load event or replace its decision.
      stop()
      console.warn('[spaces] Could not protect Space reload', error)
    }
  }
  // Bound only this extra lease, not the switch or its readiness promise.
  const deadline = setTimeout(stop, 15_000)
  deadline.unref()
  try {
    target.once('did-finish-load', stop)
    target.once('did-stop-loading', stop)
    target.once('render-process-gone', stop)
    target.once('destroyed', stop)
    if (state.phase === 'restoring' && target.isLoadingMainFrame()) start()
    else target.once('did-start-loading', start)
    const preparation = prepare()
    void preparation.ready.then(stop, stop)
    return {
      ready: preparation.ready,
      cancel() {
        try { preparation.cancel() } finally { stop() }
      },
    }
  } catch (error) {
    stop()
    throw error
  }
}

import type { NativeBrowserShellIntent, NativeBrowserShellState } from './contracts'

type NativeSplitResizeIntent = Extract<
  NativeBrowserShellIntent,
  { action: 'resize-split' }
>

type ActiveResizeSession = {
  beforeIndex: number
  initialSizes: number[]
  phase: NativeSplitResizeIntent['phase']
  sequence: number
  sessionId: string
  sizes: number[]
  splitId: string
  nativeRevision: number
  layoutRevision: number
}

function validSizes(sizes: readonly number[]): boolean {
  return sizes.length >= 2 && sizes.every((size) => Number.isFinite(size) && size > 0)
}

function preservesAdjacentPair(
  initial: readonly number[],
  next: readonly number[],
  beforeIndex: number,
): boolean {
  if (initial.length !== next.length) return false
  const tolerance = 0.000_001
  for (const index of initial.keys()) {
    if (index === beforeIndex || index === beforeIndex + 1) continue
    if (Math.abs(initial[index] - next[index]) > tolerance) return false
  }
  return Math.abs(
    (initial[beforeIndex] + initial[beforeIndex + 1])
      - (next[beforeIndex] + next[beforeIndex + 1]),
  ) <= tolerance
}

/**
 * Window-owned protocol guard for an AppKit-owned split-resize gesture.
 *
 * This service deliberately has no DOM registration or geometry callbacks.
 * AppKit owns transient pane and Chromium viewport geometry; this object only
 * rejects malformed, stale, or out-of-order events before the final Electron
 * transaction is allowed to commit.
 */
export class NativeSplitResizeSessionService {
  private active: ActiveResizeSession | null = null

  apply(intent: NativeSplitResizeIntent): boolean {
    if (
      intent.beforeIndex < 0 ||
      !Number.isSafeInteger(intent.beforeIndex) ||
      !Number.isSafeInteger(intent.sequence) || intent.sequence < 0 ||
      !Number.isSafeInteger(intent.sourceNativeRevision) || intent.sourceNativeRevision < 0 ||
      !Number.isSafeInteger(intent.sourceNativeLayoutRevision) || intent.sourceNativeLayoutRevision < 0 ||
      !intent.sessionId || !intent.splitId ||
      !['begin', 'update', 'commit', 'cancel'].includes(intent.phase) ||
      intent.beforeIndex + 1 >= intent.sizes.length ||
      !validSizes(intent.sizes)
    ) return false

    if (intent.phase === 'begin') {
      if (intent.sequence !== 0 || this.active?.sessionId === intent.sessionId) return false
      this.active = {
        beforeIndex: intent.beforeIndex,
        initialSizes: [...intent.sizes],
        phase: intent.phase,
        sequence: intent.sequence,
        sessionId: intent.sessionId,
        sizes: [...intent.sizes],
        splitId: intent.splitId,
        nativeRevision: intent.sourceNativeRevision,
        layoutRevision: intent.sourceNativeLayoutRevision,
      }
      return true
    }

    const active = this.active
    if (
      !active ||
      active.sessionId !== intent.sessionId ||
      active.splitId !== intent.splitId ||
      active.beforeIndex !== intent.beforeIndex ||
      // AppKit may observe metadata publications during a gesture. They do not
      // change the captured layout, but an envelope may never move backwards.
      intent.sourceNativeRevision < active.nativeRevision ||
      active.layoutRevision !== intent.sourceNativeLayoutRevision
    ) return false
    if (intent.sequence <= active.sequence) return false
    if (active.phase === 'commit') return false
    if (!preservesAdjacentPair(active.initialSizes, intent.sizes, active.beforeIndex)) return false

    if (intent.phase === 'cancel') {
      this.active = null
      return true
    }

    this.active = {
      ...active,
      phase: intent.phase,
      sequence: intent.sequence,
      sizes: [...intent.sizes],
      nativeRevision: intent.sourceNativeRevision,
    }
    return true
  }

  reject(sessionId: string): boolean {
    if (this.active?.sessionId !== sessionId) return false
    this.active = null
    return true
  }

  getActiveForTest(): ActiveResizeSession | null {
    return this.active
      ? {
          ...this.active,
          initialSizes: [...this.active.initialSizes],
          sizes: [...this.active.sizes],
        }
      : null
  }

  reset(): void {
    this.active = null
  }

  resetForTest(): void { this.reset() }
}

type LayoutNode = NativeBrowserShellState['splitLayout']['slots'][number]['root']
function findSplit(node: LayoutNode, id: string): Extract<LayoutNode, { kind: 'split' }> | null {
  if (node.kind === 'leaf') return null
  if (node.id === id) return node
  for (const child of node.children) {
    const match = findSplit(child, id)
    if (match) return match
  }
  return null
}

/** Validate against the current native projection, never optional UI topology. */
export function nativeSplitResizeTargetAvailable(
  state: Pick<NativeBrowserShellState, 'nativeRevision' | 'nativeLayoutRevision' | 'splitLayout'>,
  intent: NativeSplitResizeIntent,
): boolean {
  return intent.sourceNativeRevision === state.nativeRevision && nativeSplitResizeLayoutAvailable(state, intent)
}

/** Main's native weights-only command validates this same fence at commit.
 * The legacy renderer path above keeps its whole-model projection guard. */
export function nativeSplitResizeLayoutAvailable(
  state: Pick<NativeBrowserShellState, 'nativeLayoutRevision' | 'splitLayout'>,
  intent: NativeSplitResizeIntent,
): boolean {
  if (intent.sourceNativeLayoutRevision !== state.nativeLayoutRevision) return false
  const slot = state.splitLayout.slots.find(slot => slot.id === state.splitLayout.activeSlotId)
  const split = slot && findSplit(slot.root, intent.splitId)
  if (!split || intent.beforeIndex + 1 >= split.children.length ||
      intent.sizes.length !== split.children.length || !validSizes(intent.sizes)) return false
  if (intent.phase !== 'begin') return true
  const sizes = split.sizes?.length === split.children.length && validSizes(split.sizes)
    ? split.sizes : new Array<number>(split.children.length).fill(1 / split.children.length)
  const total = sizes.reduce((sum, value) => sum + value, 0)
  const intentTotal = intent.sizes.reduce((sum, value) => sum + value, 0)
  return Number.isFinite(total) && Number.isFinite(intentTotal) && intent.sizes.every((value, index) =>
    Math.abs(value / intentTotal - sizes[index] / total) <= 0.000_001)
}

export type PipCorner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'

export type PipSize = { width: number; height: number }
export type PipPoint = { x: number; y: number }

export const PIP_CORNERS: readonly PipCorner[] = ['top-left', 'top-right', 'bottom-left', 'bottom-right']
export const PIP_MARGIN_PX = 12
export const PIP_MIN_WIDTH_PX = 180
export const PIP_MAX_WIDTH_PX = 640
export const PIP_DEFAULT_WIDTH_PX = 280
export const PIP_LARGE_WIDTH_PX = 460
export const PIP_STACK_VISIBLE_BEHIND = 2
const PIP_STACK_CASCADE_X_PX = 28
const PIP_STACK_CASCADE_Y_PX = 14
/** Movement below this is a click, not a drag. */
export const PIP_DRAG_THRESHOLD_PX = 4

export function isPipCorner(value: unknown): value is PipCorner {
  return typeof value === 'string' && (PIP_CORNERS as readonly string[]).includes(value)
}

/** Largest width that still fits the layer with margins on every side. */
export function maxPipWidth(layer: PipSize, aspect: number, margin = PIP_MARGIN_PX): number {
  const byWidth = layer.width - margin * 2
  const byHeight = (layer.height - margin * 2) / Math.max(aspect, 0.01)
  return Math.max(0, Math.min(PIP_MAX_WIDTH_PX, byWidth, byHeight))
}

export function clampPipWidth(width: number, layer: PipSize, aspect: number, margin = PIP_MARGIN_PX): number {
  const max = maxPipWidth(layer, aspect, margin)
  return Math.max(Math.min(PIP_MIN_WIDTH_PX, max), Math.min(width, max))
}

export type BrowserPipStackLayout = { size: PipSize; cascade: PipPoint; spread: PipPoint }

export function layoutBrowserPipStack(
  layer: PipSize,
  aspect: number,
  tileCount: number,
  requestedWidth: number,
  expanded: boolean,
): BrowserPipStackLayout {
  const widthShare = expanded ? 0.85 : 0.75
  const heightShare = expanded ? 0.6 : 0.4
  const widthBudget = Math.max(0, Math.floor(Math.min(layer.width * widthShare, layer.width - PIP_MARGIN_PX * 2)))
  const heightBudget = Math.max(0, Math.floor(Math.min(layer.height * heightShare, layer.height - PIP_MARGIN_PX * 2)))
  const depth = Math.max(0, Math.min(tileCount - 1, PIP_STACK_VISIBLE_BEHIND))
  // Reserve room for the visible tabs. Let the cascade take at most a quarter
  // of the budget per axis so even a narrow transcript leaves room for the front.
  const cascadeDivisor = 4 * Math.max(1, depth)
  const cascade = {
    x: Math.min(PIP_STACK_CASCADE_X_PX, Math.floor(widthBudget / cascadeDivisor)),
    y: Math.min(PIP_STACK_CASCADE_Y_PX, Math.floor(heightBudget / cascadeDivisor)),
  }
  const spread = { x: cascade.x * depth, y: cascade.y * depth }
  const maxWidth = Math.min(
    expanded ? PIP_MAX_WIDTH_PX : PIP_DEFAULT_WIDTH_PX,
    widthBudget - spread.x,
    (heightBudget - spread.y) / aspect,
  )
  // Preserve room to drag smaller even when the transcript forces a small card.
  const minWidth = Math.min(PIP_MIN_WIDTH_PX, maxWidth * 0.75)
  const width = Math.max(minWidth, Math.min(requestedWidth, maxWidth))
  return { size: { width, height: Math.round(width * aspect) }, cascade, spread }
}

export function layoutBrowserPipControls(layer: PipSize, origin: PipPoint, size: PipSize, corner: PipCorner, scale: number) {
  const height = 24
  const columnGap = 4
  const inset = 8
  const width = Math.min(height * 2 + columnGap, layer.width / scale)
  const cardRight = origin.x + size.width * (corner.endsWith('left') ? scale : 1)
  const cardTop = origin.y + (corner.startsWith('top') ? 0 : size.height * (1 - scale))
  // Clamp in transcript coordinates before converting to the scaled card's insets.
  const right = Math.max(width * scale, Math.min(layer.width, cardRight - inset * scale))
  const top = Math.max(0, Math.min(layer.height - height * scale, cardTop + inset * scale))
  return { right: (cardRight - right) / scale, top: (top - cardTop) / scale, width, height, columnGap }
}

export function pipOrigin(corner: PipCorner, layer: PipSize, size: PipSize, margin = PIP_MARGIN_PX): PipPoint {
  const left = corner.endsWith('left') ? margin : layer.width - size.width - margin
  const top = corner.startsWith('top') ? margin : layer.height - size.height - margin
  return { x: Math.max(0, left), y: Math.max(0, top) }
}

/** The corner whose quadrant holds the window's center when it is released. */
export function nearestPipCorner(origin: PipPoint, size: PipSize, layer: PipSize): PipCorner {
  const centerX = origin.x + size.width / 2
  const centerY = origin.y + size.height / 2
  const vertical = centerY < layer.height / 2 ? 'top' : 'bottom'
  const horizontal = centerX < layer.width / 2 ? 'left' : 'right'
  return `${vertical}-${horizontal}`
}

export type PipSample = { x: number; y: number; t: number }

/** Only the last stretch of a drag counts toward the release velocity. */
export const PIP_VELOCITY_WINDOW_MS = 90

/**
 * Pointer velocity (px per ms) over the last PIP_VELOCITY_WINDOW_MS of a drag.
 * Callers include the release sample, so a drag that pauses before letting go
 * has no recent movement and does not flick.
 */
export function releaseVelocity(samples: readonly PipSample[]): PipPoint {
  const last = samples.at(-1)
  const first = samples.find((sample) => last && last.t - sample.t <= PIP_VELOCITY_WINDOW_MS)
  if (!last || !first || last.t - first.t < 8) return { x: 0, y: 0 }
  const dt = last.t - first.t
  return { x: (last.x - first.x) / dt, y: (last.y - first.y) / dt }
}

/**
 * How far a release keeps travelling, in ms of its release velocity. A quick
 * flick carries the window to the corner it was thrown toward, like iOS PiP.
 */
export const PIP_FLICK_PROJECTION_MS = 300

/** Snap target for a release at `velocity` (px per ms). */
export function projectedPipCorner(origin: PipPoint, velocity: PipPoint, size: PipSize, layer: PipSize): PipCorner {
  return nearestPipCorner({
    x: origin.x + velocity.x * PIP_FLICK_PROJECTION_MS,
    y: origin.y + velocity.y * PIP_FLICK_PROJECTION_MS,
  }, size, layer)
}

export type SpringTiming = { durationMs: number; easing: string }

/**
 * A unit-mass spring (stiffness, damping) sampled into a CSS `linear()` easing
 * plus the time it takes to settle, so CSS transitions move like a spring.
 */
export function springTiming(stiffness: number, damping: number, samples = 40): SpringTiming {
  const dt = 1 / 1000
  let x = 0
  let v = 0
  let t = 0
  const trace: Array<[number, number]> = [[0, 0]]
  while (t < 3) {
    v += (-stiffness * (x - 1) - damping * v) * dt
    x += v * dt
    t += dt
    trace.push([t, x])
    if (Math.abs(1 - x) < 0.002 && Math.abs(v) < 0.02) break
  }
  const points: string[] = []
  for (let i = 0; i <= samples; i += 1) {
    const at = (i / samples) * t
    const value = trace[Math.min(trace.length - 1, Math.round(at / dt))][1]
    points.push((i === samples ? 1 : value).toFixed(4))
  }
  return { durationMs: Math.round(t * 1000), easing: `linear(${points.join(', ')})` }
}

/**
 * Codex's PiP stack springs (from its native stack controller): the tile that
 * leads a move is stiffer than the ones that follow it, so followers trail.
 */
export const PIP_LEAD_SPRING = springTiming(320, 42)
export const PIP_FOLLOW_SPRING = springTiming(150, 30)

/**
 * The resize handle sits on the corner facing the layer's interior, so
 * dragging it away from the anchored corner grows the window. Follows
 * whichever axis moved further, keeping the frame's aspect ratio.
 */
export function resizedPipWidth(corner: PipCorner, startWidth: number, delta: PipPoint, aspect: number): number {
  const signX = corner.endsWith('right') ? -1 : 1
  const signY = corner.startsWith('bottom') ? -1 : 1
  const fromX = startWidth + signX * delta.x
  const fromY = startWidth + (signY * delta.y) / Math.max(aspect, 0.01)
  return Math.abs(fromX - startWidth) >= Math.abs(fromY - startWidth) ? fromX : fromY
}

/** The corner diagonally opposite the anchor, where the resize handle goes. */
export function interiorCorner(corner: PipCorner): PipCorner {
  const vertical = corner.startsWith('top') ? 'bottom' : 'top'
  const horizontal = corner.endsWith('left') ? 'right' : 'left'
  return `${vertical}-${horizontal}`
}

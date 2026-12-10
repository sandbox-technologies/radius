import * as React from 'react'
import { Maximize2, Minimize2, X } from 'lucide-react'

import type { BrowserHarnessPreviewFrame } from '@shared/browser-harness/preview-contracts'
import { RADIUS_INTERACTION_DURATION_MS } from '@shared/ui-motion'
import { rendererAgentTabsBridgeService } from '@renderer/features/tabs/agent-tabs/renderer-agent-tabs-bridge-service'

import {
  agentBrowserPreviewStore,
  useAgentBrowserPreview,
} from './agent-browser-preview-store'
import {
  PIP_DEFAULT_WIDTH_PX,
  PIP_DRAG_THRESHOLD_PX,
  PIP_LARGE_WIDTH_PX,
  PIP_STACK_VISIBLE_BEHIND,
  PIP_VELOCITY_WINDOW_MS,
  PIP_FOLLOW_SPRING,
  PIP_LEAD_SPRING,
  interiorCorner,
  isPipCorner,
  layoutBrowserPipControls,
  layoutBrowserPipStack,
  nearestPipCorner,
  pipOrigin,
  projectedPipCorner,
  releaseVelocity,
  type BrowserPipStackLayout,
  type PipSample,
  resizedPipWidth,
  type PipCorner,
  type PipPoint,
  type PipSize,
} from './agent-browser-pip-geometry'

const PLACEMENT_STORAGE_KEY = 'radius.agentBrowserPip.placement'

type Placement = { corner: PipCorner; width: number; expanded?: true }

function readPlacement(): Placement {
  const fallback: Placement = { corner: 'bottom-right', width: PIP_DEFAULT_WIDTH_PX }
  try {
    const raw = window.localStorage.getItem(PLACEMENT_STORAGE_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as Partial<Placement>
    return {
      corner: isPipCorner(parsed.corner) ? parsed.corner : fallback.corner,
      width: typeof parsed.width === 'number' && Number.isFinite(parsed.width) ? parsed.width : fallback.width,
      expanded: parsed.expanded === true ? true : undefined,
    }
  } catch {
    return fallback
  }
}

function writePlacement(placement: Placement): void {
  try {
    window.localStorage.setItem(PLACEMENT_STORAGE_KEY, JSON.stringify(placement))
  } catch {
    // Placement is a convenience; the window still works without storage.
  }
}

function hostLabel(url: string): string {
  try {
    return new URL(url).host || url
  } catch {
    return url
  }
}

type Gesture =
  | { kind: 'drag'; pointerId: number; start: PipPoint; origin: PipPoint; moved: boolean; tileId: number | null }
  | { kind: 'resize'; pointerId: number; start: PipPoint; startWidth: number }

/** Codex's tile shadow: black at 16%, 6 px down, 10 px radius (CSS blur is twice the CA radius). */
const TILE_SHADOW = '0 6px 20px rgba(0,0,0,0.16)'
const TILE_SHADOW_LIFTED = '0 14px 32px rgba(0,0,0,0.24)'
const TILE_RADIUS_PX = 10
/** Wheel events have no end event, including during trackpad momentum. */
const PIP_WHEEL_IDLE_MS = 120
/** Codex's appear/disappear: scale from 0.72, fade, and an 18 px blur that clears. */
const APPEAR_SCALE = 0.72
const APPEAR_BLUR_PX = 18
const APPEAR_MS = RADIUS_INTERACTION_DURATION_MS
const GLASS = 'bg-black/45 text-white shadow-[inset_0_0_0_0.5px_rgba(255,255,255,0.18)] backdrop-blur-md'

/**
 * Picture-in-picture view of the tabs this chat's agent is driving. Lives in
 * the chat's transcript area. With several tabs they cascade behind the front
 * one in the order the agent first touched them (like Codex's PiP stack), and
 * clicking one moves it to the front. Drag or flick the stack to any corner (it springs into
 * place), resize it from its inner corner or with the expand button, click the
 * front tile to open its tab, or close it until the next browser turn.
 */
export function AgentBrowserPip({ conversationId }: { conversationId: string | null | undefined }) {
  const { entry, dismissed, suspended } = useAgentBrowserPreview(conversationId)
  const layerRef = React.useRef<HTMLDivElement | null>(null)
  const samplesRef = React.useRef<PipSample[]>([])
  const wheelPanRef = React.useRef<{ origin: PipPoint; timer: number; releaseCapture: () => void } | null>(null)
  const [layer, setLayer] = React.useState<PipSize>({ width: 0, height: 0 })
  const [placement, setPlacement] = React.useState<Placement>(readPlacement)
  const [gesture, setGesture] = React.useState<Gesture | null>(null)
  const [dragOrigin, setDragOrigin] = React.useState<PipPoint | null>(null)
  const [liveWidth, setLiveWidth] = React.useState<number | null>(null)
  /** Tabs the user brought to the front, most recent first (Codex's move-to-front). */
  const [leadIds, setLeadIds] = React.useState<number[]>([])
  /** Tabs whose tile has painted once, so a new tab's tile can animate in. */
  const [appearedIds, setAppearedIds] = React.useState<ReadonlySet<number>>(() => new Set())
  const [phase, setPhase] = React.useState<'hidden' | 'entering' | 'shown' | 'leaving'>('hidden')
  const lastShownRef = React.useRef<{
    tiles: BrowserHarnessPreviewFrame[]
    layout: BrowserPipStackLayout
    origin: PipPoint
  } | null>(null)

  React.useLayoutEffect(() => {
    const element = layerRef.current
    if (!element || typeof ResizeObserver === 'undefined') return undefined
    const update = () => setLayer({ width: element.clientWidth, height: element.clientHeight })
    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  // Tabs already on screen need no preview. The stack keeps the order the
  // agent first touched tabs in; a tab the user brings forward moves to the
  // front and the rest keep their order (Codex's promote-to-lead).
  const shown = suspended ? [] : (entry?.tiles ?? []).filter((tile) => !tile.targetVisible)
  const led = leadIds
    .map((id) => shown.find((tile) => tile.targetWebContentsId === id))
    .filter((tile): tile is BrowserHarnessPreviewFrame => Boolean(tile))
  const tiles = [...led, ...shown.filter((tile) => !led.includes(tile))]
  const frame = tiles[0] ?? null
  const aspect = frame && frame.width > 0 && frame.height > 0 ? frame.height / frame.width : 10 / 16
  const expanded = placement.expanded === true
  const layout = layoutBrowserPipStack(layer, aspect, tiles.length, liveWidth ?? placement.width, expanded)
  const { size, spread } = layout
  const fromLeft = placement.corner.endsWith('left')
  const fromTop = placement.corner.startsWith('top')
  const minX = fromLeft ? 0 : spread.x
  const minY = fromTop ? 0 : spread.y
  const maxX = Math.max(minX, layer.width - size.width - (fromLeft ? spread.x : 0))
  const maxY = Math.max(minY, layer.height - size.height - (fromTop ? spread.y : 0))
  const restingOrigin = pipOrigin(placement.corner, layer, size)
  const origin = dragOrigin ?? restingOrigin
  const visible = Boolean(frame) && !dismissed && size.width > 0 && size.height > 0
  // A live page replaces its preview immediately, not after an exit fade.
  // Also prune a retained dismissal snapshot so a later visibility event
  // cannot leave (or resurrect) a duplicate tile while the stack exits.
  let exitSnapshot = suspended ? null : lastShownRef.current
  if (exitSnapshot && entry) {
    const retained = exitSnapshot.tiles.filter((tile) => !entry.tiles.some((current) => (
      current.requestId === tile.requestId && current.turnId === tile.turnId
      && current.targetWebContentsId === tile.targetWebContentsId && current.targetVisible
    )))
    exitSnapshot = retained.length ? { ...exitSnapshot, tiles: retained } : null
  }
  const committedSnapshot = visible ? { tiles, layout, origin } : exitSnapshot
  React.useLayoutEffect(() => { lastShownRef.current = committedSnapshot })
  const hasExitSnapshot = committedSnapshot !== null

  // Presence: animate in on the first frame, out when the turn's stack goes
  // away or is closed, keeping the last tiles on screen while they leave.
  React.useEffect(() => {
    if (!visible && !hasExitSnapshot) {
      if (phase !== 'hidden') setPhase('hidden')
      return undefined
    }
    if (visible) {
      if (phase === 'hidden' || phase === 'leaving') {
        setPhase('entering')
        return undefined
      }
      if (phase !== 'entering') return undefined
      // Paint once at the start state so the fade-in has something to animate from.
      let inner = 0
      const outer = requestAnimationFrame(() => { inner = requestAnimationFrame(() => setPhase('shown')) })
      return () => { cancelAnimationFrame(outer); cancelAnimationFrame(inner) }
    }
    if (phase === 'entering' || phase === 'shown') {
      setPhase('leaving')
      return undefined
    }
    if (phase !== 'leaving') return undefined
    const timer = setTimeout(() => setPhase('hidden'), APPEAR_MS)
    return () => clearTimeout(timer)
  }, [visible, phase, hasExitSnapshot])

  // Picks last for the turn; the next turn starts from the agent's order.
  const turnId = entry?.frame.turnId
  React.useEffect(() => { setLeadIds([]) }, [turnId])

  // Let a new tab's tile paint once in its appear state, then animate it in.
  const tileIds = tiles.map((tile) => tile.targetWebContentsId).join(',')
  React.useEffect(() => {
    const ids = tileIds ? tileIds.split(',').map(Number) : []
    if (ids.every((id) => appearedIds.has(id))) return undefined
    let inner = 0
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => setAppearedIds((prev) => new Set([...prev, ...ids])))
    })
    return () => { cancelAnimationFrame(outer); cancelAnimationFrame(inner) }
  }, [tileIds, appearedIds])

  const promote = (id: number) => setLeadIds((prev) => [id, ...prev.filter((other) => other !== id)])

  const commitPlacement = React.useCallback((next: Placement) => {
    setPlacement(next)
    writePlacement(next)
  }, [])

  const releaseWheelPan = React.useCallback(() => {
    const pan = wheelPanRef.current
    if (!pan) return
    window.clearTimeout(pan.timer)
    pan.releaseCapture()
    wheelPanRef.current = null
    return pan.origin
  }, [])

  const snapWheelPan = () => {
    const panOrigin = releaseWheelPan()
    if (!panOrigin) return
    commitPlacement({ ...placement, corner: nearestPipCorner(panOrigin, size, layer) })
    setDragOrigin(null)
  }
  const settleWheelPan = React.useEffectEvent(snapWheelPan)
  const onWheel = React.useEffectEvent((event: WheelEvent, captureWheel: () => () => void) => {
    if (!visible || gesture || event.defaultPrevented || event.ctrlKey
      || event.deltaMode !== event.DOM_DELTA_PIXEL || (!event.deltaX && !event.deltaY)) return

    const pan = wheelPanRef.current
    if (!pan && !(event.target as Element | null)?.closest?.('[data-agent-browser-pip]')) return
    event.preventDefault()
    event.stopPropagation()
    const previous = pan?.origin ?? restingOrigin
    const next = {
      x: Math.max(minX, Math.min(maxX, previous.x - event.deltaX)),
      y: Math.max(minY, Math.min(maxY, previous.y - event.deltaY)),
    }
    if (pan) window.clearTimeout(pan.timer)
    wheelPanRef.current = {
      origin: next,
      timer: window.setTimeout(() => settleWheelPan(), PIP_WHEEL_IDLE_MS),
      releaseCapture: pan?.releaseCapture ?? captureWheel(),
    }
    setDragOrigin(next)
  })

  React.useEffect(() => {
    const element = layerRef.current
    const continuePan = (event: WheelEvent) => onWheel(event, captureWheel)
    const startPan = (event: WheelEvent) => {
      if (!wheelPanRef.current) continuePan(event)
    }
    function captureWheel() {
      // Keep the gesture when moving the PiP changes the next wheel event's target.
      window.addEventListener('wheel', continuePan, { capture: true, passive: false })
      return () => window.removeEventListener('wheel', continuePan, true)
    }
    // React's delegated wheel listener is passive, so it cannot prevent chat scrolling.
    element?.addEventListener('wheel', startPan, { passive: false })
    return () => {
      element?.removeEventListener('wheel', startPan)
      releaseWheelPan()
    }
  }, [releaseWheelPan])

  const focusTab = React.useCallback(() => {
    if (!frame) return
    const id = frame.targetWebContentsId
    // Side chats share the host renderer that owns the tabs; full-page chats
    // ask the host through their surface bridge.
    void rendererAgentTabsBridgeService.focusTabByWebContentsId(id).then((focused) => (
      focused ? true : window.browserShell.browserHarnessPreview?.focusTarget?.(id) ?? false
    )).catch(() => false)
  }, [frame])

  const onCardPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest('[data-pip-control]')) return
    const startOrigin = releaseWheelPan() ?? origin
    event.currentTarget.setPointerCapture(event.pointerId)
    samplesRef.current = [{ x: event.clientX, y: event.clientY, t: event.timeStamp }]
    const tileId = Number((event.target as HTMLElement).closest<HTMLElement>('[data-pip-tile]')?.dataset.pipTile)
    setGesture({
      kind: 'drag',
      pointerId: event.pointerId,
      start: { x: event.clientX, y: event.clientY },
      origin: startOrigin,
      moved: false,
      tileId: Number.isFinite(tileId) ? tileId : null,
    })
  }

  const onResizePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    snapWheelPan()
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    setGesture({ kind: 'resize', pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY }, startWidth: size.width })
  }

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!gesture || gesture.pointerId !== event.pointerId) return
    const delta = { x: event.clientX - gesture.start.x, y: event.clientY - gesture.start.y }
    if (gesture.kind === 'resize') {
      setLiveWidth(resizedPipWidth(placement.corner, gesture.startWidth, delta, aspect))
      return
    }
    const samples = samplesRef.current
    samples.push({ x: event.clientX, y: event.clientY, t: event.timeStamp })
    while (samples.length > 2 && event.timeStamp - samples[0].t > PIP_VELOCITY_WINDOW_MS * 2) samples.shift()
    if (!gesture.moved && Math.hypot(delta.x, delta.y) < PIP_DRAG_THRESHOLD_PX) return
    if (!gesture.moved) setGesture({ ...gesture, moved: true })
    // Follow the pointer, easing off past the layer's edges.
    const rubber = (value: number, min: number, max: number) => (
      value < min ? min + (value - min) / 3 : value > max ? max + (value - max) / 3 : value
    )
    setDragOrigin({ x: rubber(gesture.origin.x + delta.x, minX, maxX), y: rubber(gesture.origin.y + delta.y, minY, maxY) })
  }

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!gesture || gesture.pointerId !== event.pointerId) return
    if (gesture.kind === 'resize') {
      if (liveWidth !== null) commitPlacement({ ...placement, width: size.width })
      setLiveWidth(null)
    } else if (gesture.moved && dragOrigin) {
      // Count the release itself, so pausing before letting go cancels a flick.
      if (event.type === 'pointerup') samplesRef.current.push({ x: event.clientX, y: event.clientY, t: event.timeStamp })
      const velocity = event.type === 'pointerup' ? releaseVelocity(samplesRef.current) : { x: 0, y: 0 }
      commitPlacement({ ...placement, corner: projectedPipCorner(dragOrigin, velocity, size, layer) })
      // Like Codex, the tile you grabbed leads once the drag ends.
      if (gesture.tileId !== null && gesture.tileId !== frame?.targetWebContentsId) promote(gesture.tileId)
    } else {
      // A pointer press can take over a wheel pan and release without moving.
      if (dragOrigin) commitPlacement({ ...placement, corner: nearestPipCorner(dragOrigin, size, layer) })
      if (event.type === 'pointerup') {
        // A click on a tab behind brings it to the front; on the front one opens it.
        if (gesture.tileId !== null && gesture.tileId !== frame?.targetWebContentsId) promote(gesture.tileId)
        else focusTab()
      }
    }
    samplesRef.current = []
    setDragOrigin(null)
    setGesture(null)
  }

  const toggleSize = () => commitPlacement(expanded
    ? { corner: placement.corner, width: PIP_DEFAULT_WIDTH_PX }
    : { corner: placement.corner, width: PIP_LARGE_WIDTH_PX, expanded: true })
  const handleCorner = interiorCorner(placement.corner)
  const dragging = dragOrigin !== null
  const springing = gesture === null && !dragging
  const leadSpring = `${PIP_LEAD_SPRING.durationMs}ms ${PIP_LEAD_SPRING.easing}`
  const followSpring = `${PIP_FOLLOW_SPRING.durationMs}ms ${PIP_FOLLOW_SPRING.easing}`
  const quick = `${RADIUS_INTERACTION_DURATION_MS}ms ease-out`
  const appear = `${APPEAR_MS}ms cubic-bezier(0.2, 0, 0, 1)`
  const disappear = `${APPEAR_MS}ms cubic-bezier(0.4, 0, 1, 1)`
  // Stay mounted through the exit: the first render after the stack goes away
  // still has phase 'shown', and unmounting there would skip the fade.
  const rendered = visible || phase !== 'hidden'
  const leaving = !visible && rendered
  const present = visible && phase === 'shown'
  const snapshot = visible ? null : exitSnapshot
  const renderedTiles = snapshot?.tiles ?? tiles
  const renderedFrame = renderedTiles[0] ?? null
  const { size: renderedSize, cascade } = snapshot?.layout ?? layout
  const renderedOrigin = snapshot?.origin ?? origin
  const scale = present ? (dragging ? 1.025 : 1) : APPEAR_SCALE
  const controls = layoutBrowserPipControls(layer, renderedOrigin, renderedSize, placement.corner, scale)
  // Cascade toward the middle, away from the anchored edges.
  const cascadeX = fromLeft ? cascade.x : -cascade.x
  const cascadeY = fromTop ? cascade.y : -cascade.y
  // When the agent finishes, the tabs behind leave first, then the front one.
  const finished = leaving || Boolean(entry?.ended)

  return (
    <div ref={layerRef} className="pointer-events-none absolute inset-0" data-agent-browser-pip-layer="">
      {rendered && renderedFrame ? (
        <div
          role="group"
          aria-label={`Agent browser preview: ${renderedFrame.title || hostLabel(renderedFrame.url)}`}
          aria-hidden={leaving || undefined}
          data-agent-browser-pip=""
          data-corner={placement.corner}
          tabIndex={0}
          className="group absolute left-0 top-0 select-none outline-none focus-visible:ring-2 focus-visible:ring-blue-500/70 motion-reduce:!transition-none"
          style={{
            borderRadius: TILE_RADIUS_PX,
            transform: `translate3d(${renderedOrigin.x}px, ${renderedOrigin.y}px, 0) scale(${scale})`,
            transformOrigin: placement.corner.replace('-', ' '),
            width: renderedSize.width,
            height: renderedSize.height,
            cursor: dragging ? 'grabbing' : 'pointer',
            opacity: present ? 1 : 0,
            filter: present ? 'blur(0px)' : `blur(${APPEAR_BLUR_PX}px)`,
            pointerEvents: leaving ? 'none' : 'auto',
            // Snapping and size changes spring; following the pointer is 1:1.
            transition: leaving
              ? `transform ${disappear}, opacity ${disappear}, filter ${disappear}`
              : springing
                ? `transform ${leadSpring}, width ${leadSpring}, height ${leadSpring}, opacity ${appear}, filter ${appear}`
                : 'none',
          }}
          onPointerDown={onCardPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onKeyDown={(event) => {
            // Keys on the expand/close buttons belong to those buttons.
            if (event.target !== event.currentTarget) return
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              focusTab()
            } else if (event.key === 'Escape' && conversationId) {
              agentBrowserPreviewStore.dismiss(conversationId)
            }
          }}
        >
          {renderedTiles.map((tile, depth) => {
            const front = depth === 0
            // Tabs past the visible limit wait hidden in the last visible slot,
            // so bringing one forward animates it in from there.
            const slot = Math.min(depth, PIP_STACK_VISIBLE_BEHIND)
            const out = !appearedIds.has(tile.targetWebContentsId)
              || depth > PIP_STACK_VISIBLE_BEHIND
              || (finished && !front)
            // The tile moving to the front leads; the ones making room follow.
            const spring = front ? leadSpring : followSpring
            return (
              <div
                key={tile.targetWebContentsId}
                data-pip-tile={tile.targetWebContentsId}
                aria-label={front ? undefined : `Show ${tile.title || hostLabel(tile.url)}`}
                className="absolute inset-0 overflow-hidden bg-neutral-900 motion-reduce:!transition-none"
                style={{
                  borderRadius: TILE_RADIUS_PX,
                  zIndex: renderedTiles.length - depth,
                  transform: `translate(${cascadeX * slot}px, ${cascadeY * slot}px) scale(${out ? APPEAR_SCALE : 1})`,
                  boxShadow: front && dragging ? TILE_SHADOW_LIFTED : TILE_SHADOW,
                  opacity: out ? 0 : 1,
                  filter: out ? `blur(${APPEAR_BLUR_PX}px)` : 'blur(0px)',
                  pointerEvents: out ? 'none' : undefined,
                  transition: out
                    ? `transform ${disappear}, opacity ${disappear}, filter ${disappear}`
                    : `transform ${spring}, box-shadow ${quick}, opacity ${appear}, filter ${appear}`,
                }}
              >
                <img
                  src={tile.dataUrl}
                  alt=""
                  draggable={false}
                  className="block h-full w-full object-cover object-top"
                />
              </div>
            )
          })}
          <div
            data-pip-control=""
            className="pointer-events-none absolute grid grid-cols-2 opacity-0 transition-opacity duration-[var(--interaction-duration,80ms)] group-hover:opacity-100 group-focus-visible:opacity-100"
            style={{ ...controls, zIndex: renderedTiles.length + 2, display: finished ? 'none' : undefined }}
          >
            <button
              type="button"
              className={`pointer-events-auto flex min-w-0 items-center justify-center overflow-hidden rounded-full transition-colors duration-[var(--interaction-duration,80ms)] hover:bg-black/70 ${GLASS}`}
              aria-label={expanded ? 'Make preview smaller' : 'Make preview larger'}
              onClick={toggleSize}
            >
              {expanded
                ? <Minimize2 className="h-3 w-3" strokeWidth={2.25} aria-hidden />
                : <Maximize2 className="h-3 w-3" strokeWidth={2.25} aria-hidden />}
            </button>
            <button
              type="button"
              className={`pointer-events-auto flex min-w-0 items-center justify-center overflow-hidden rounded-full transition-colors duration-[var(--interaction-duration,80ms)] hover:bg-black/70 ${GLASS}`}
              aria-label="Close browser preview"
              onClick={() => conversationId && agentBrowserPreviewStore.dismiss(conversationId)}
            >
              <X className="h-3.5 w-3.5" strokeWidth={2.25} aria-hidden />
            </button>
          </div>
          {/* Invisible grab area on the inner corner for resizing. */}
          <div
            aria-hidden
            data-pip-control=""
            data-pip-resize-handle=""
            className="absolute h-6 w-6"
            style={{
              zIndex: renderedTiles.length + 1,
              [handleCorner.startsWith('top') ? 'top' : 'bottom']: -6,
              [handleCorner.endsWith('left') ? 'left' : 'right']: -6,
              cursor: handleCorner === 'top-left' || handleCorner === 'bottom-right' ? 'nwse-resize' : 'nesw-resize',
            }}
            // Move/up events bubble to the card's handlers.
            onPointerDown={onResizePointerDown}
          />
        </div>
      ) : null}
    </div>
  )
}

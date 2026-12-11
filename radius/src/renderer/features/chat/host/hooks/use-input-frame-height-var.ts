import * as React from 'react'

import {
  measureChatInputBackingBottomExtensionPx,
  measureStartGreetingBottomInsetPx,
} from '@renderer/features/chat/components/chat-input-backing-geometry'

interface UseInputFrameHeightVarArgs {
  surfaceRef: React.RefObject<HTMLDivElement | null>
  inputFrameRef: React.RefObject<HTMLDivElement | null>
  isFullscreen: boolean
  bottomInsetExtra?: number
}

const START_LOGO_GAP_PX = 32
const START_LOGO_MIN_WIDTH_PX = 56
const START_LOGO_MAX_WIDTH_PX = 78
const START_LOGO_WIDTH_VIEWPORT_RATIO = 0.07
const START_LOGO_HEIGHT_RATIO = 405 / 450
const START_GROUP_VERTICAL_OFFSET_PX = -8

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

function getStartLogoHeightPx(viewportWidth: number): number {
  const logoWidth = clamp(
    viewportWidth * START_LOGO_WIDTH_VIEWPORT_RATIO,
    START_LOGO_MIN_WIDTH_PX,
    START_LOGO_MAX_WIDTH_PX,
  )
  return logoWidth * START_LOGO_HEIGHT_RATIO
}

/**
 * Publish the chat composer's measured height as the
 * `--chat-transcript-bottom-inset` CSS custom property on the
 * surface root, so the transcript can reserve scroll padding equal
 * to the floating input frame's height in fullscreen mode.
 *
 * No-ops when `isFullscreen` is `false` (the docked layout uses a
 * static flex layout instead) and when `ResizeObserver` is
 * unavailable (the initial measurement still runs synchronously
 * inside `useLayoutEffect`).
 */
export function useInputFrameHeightVar({
  surfaceRef,
  inputFrameRef,
  isFullscreen,
  bottomInsetExtra = 0,
}: UseInputFrameHeightVarArgs): void {
  const startBottomRef = React.useRef<{
    bottomOffset: number
    inputCenterY: number
    inputFrameHeight: number
    logoHeight: number
    surfaceHeight: number
    surfaceWidth: number
    bottom: number
  } | null>(null)

  React.useLayoutEffect(() => {
    if (!isFullscreen) return

    const inputFrame = inputFrameRef.current
    if (!inputFrame) return

    const sync = () => {
      const surface = surfaceRef.current
      if (!surface) return

      const inputFrameHeight = inputFrame.getBoundingClientRect().height
      const nextHeight = Math.ceil(inputFrameHeight)
      const inputBackingBottomExtension = measureChatInputBackingBottomExtensionPx(inputFrame)
      const surfaceHeight = surface.getBoundingClientRect().height || window.innerHeight
      const surfaceWidth = surface.getBoundingClientRect().width || window.innerWidth
      const logoHeight = getStartLogoHeightPx(surfaceWidth)
      const inputFrameStyle = window.getComputedStyle(inputFrame)
      const bottomOffset = Number.parseFloat(inputFrameStyle.bottom)
      const safeBottomOffset = Number.isFinite(bottomOffset) ? bottomOffset : 0
      const startBottom = startBottomRef.current
      const shouldRecalculateStartBottom =
        !startBottom
        || Math.abs(startBottom.surfaceHeight - surfaceHeight) > 1
        || Math.abs(startBottom.surfaceWidth - surfaceWidth) > 1
        || Math.abs(startBottom.bottomOffset - safeBottomOffset) > 1
        || Math.abs(startBottom.inputFrameHeight - inputFrameHeight) > 1
        || Math.abs(startBottom.logoHeight - logoHeight) > 1
      const startGeometry = shouldRecalculateStartBottom
        ? (() => {
            const groupHeight = logoHeight + START_LOGO_GAP_PX + inputFrameHeight
            const groupTop = (surfaceHeight - groupHeight) / 2 + START_GROUP_VERTICAL_OFFSET_PX
            const inputTop = groupTop + logoHeight + START_LOGO_GAP_PX
            const nextStartBottom = inputTop + inputFrameHeight
            startBottomRef.current = {
              bottom: nextStartBottom,
              bottomOffset: safeBottomOffset,
              inputCenterY: inputTop + inputFrameHeight / 2,
              inputFrameHeight,
              logoHeight,
              surfaceHeight,
              surfaceWidth,
            }
            return startBottomRef.current
          })()
        : startBottom
      const pixelAlignedStartBottom = startGeometry.bottom
      const restingInputBottom = surfaceHeight - safeBottomOffset
      const startTranslateY = pixelAlignedStartBottom - restingInputBottom

      surface.style.setProperty('--chat-input-frame-height', `${nextHeight}px`)
      surface.style.setProperty('--chat-input-frame-half-height', `${nextHeight / 2}px`)
      surface.style.setProperty(
        '--chat-start-greeting-bottom-inset',
        `${measureStartGreetingBottomInsetPx(inputFrame, inputFrameHeight)}px`,
      )
      surface.style.setProperty(
        '--chat-input-backing-bottom-extension',
        `${inputBackingBottomExtension}px`,
      )
      surface.style.setProperty('--internal-chat-start-logo-height', `${startGeometry.logoHeight}px`)
      surface.style.setProperty(
        '--internal-chat-start-input-top',
        `${startGeometry.inputCenterY}px`,
      )
      surface.style.setProperty('--internal-chat-start-input-translate-y', `${startTranslateY}px`)
      surface.style.setProperty(
        '--chat-transcript-bottom-inset',
        `${Math.max(nextHeight + bottomInsetExtra + 16, 96)}px`,
      )
      // How much of the transcript's bottom edge the floating input actually
      // hides. The transcript subtracts it from its bottom inset to know how
      // far above the scroll end it still looks scrolled to the bottom. Measure
      // the opaque input card, not the frame: the frame's top padding is
      // transparent, and text behind it stays readable.
      const surfaceBottom = surface.getBoundingClientRect().bottom || window.innerHeight
      const occluder = inputFrame.querySelector<HTMLElement>('[data-chat-input-shell]') ?? inputFrame
      const inputFrameTop = occluder.getBoundingClientRect().top
      surface.style.setProperty(
        '--chat-transcript-bottom-occlusion',
        `${Math.max(0, Math.ceil(surfaceBottom - inputFrameTop))}px`,
      )
    }

    sync()

    if (typeof ResizeObserver === 'undefined') return
    const resizeObserver = new ResizeObserver(sync)
    resizeObserver.observe(inputFrame)
    const surface = surfaceRef.current
    if (surface) {
      resizeObserver.observe(surface)
    }
    return () => resizeObserver.disconnect()
  }, [bottomInsetExtra, inputFrameRef, isFullscreen, surfaceRef])
}

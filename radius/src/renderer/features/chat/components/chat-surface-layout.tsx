/**
 * ChatSurfaceLayout — JSX shell composed by `ActiveChatSurface`.
 *
 * Owns the visual structure of the chat surface (transcript area +
 * banners-above-input + drop-zoned input wrapper) plus the measurement
 * state needed for fullscreen dock resizing. Mirrors the desktop's
 * `ChatWindowLayout` slot shape so a consumer wires:
 *   - `messagesContent`     → the rendered `ChatScrollableTranscript`
 *   - `inputContent`        → the rendered composer
 *   - `errorBanner`         → `BrowserShellChatErrorBanner` instance
 *   - `authFallbackBanner`  → `AuthFallbackBanner` instance
 *   - `permissionBanner`    → anchored agent permission approval prompt
 *   - `inputShellRef`       → ref attached to the drop-zone wrapper
 *   - `dragHandlers`        → drag enter/over/leave/drop on the wrapper
 *   - `fileInput`           → hidden `<input type=file>` for picker
 *   - `presentation`        → `default | fullscreen` (controls the
 *                             outer chrome and `ChatPageShell` wrap)
 *
 * Imports route through the chat-ui public surface (root barrel) so the
 * package layout can move without touching this consumer.
 */

import * as React from 'react'

import { ChatPageShell } from '@inspector/chat-ui'

import { useInputFrameHeightVar } from '@renderer/features/chat/host/hooks/use-input-frame-height-var'

export const CHAT_SURFACE_CONTENT_FADE_DURATION_MS = 520
const CHAT_SURFACE_CONTENT_FADE_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)'

interface ChatSurfaceDragHandlers {
  onDragEnterCapture?: React.DragEventHandler<HTMLDivElement>
  onDragOverCapture?: React.DragEventHandler<HTMLDivElement>
  onDragLeaveCapture?: React.DragEventHandler<HTMLDivElement>
  onDropCapture?: React.DragEventHandler<HTMLDivElement>
}

interface ChatSurfaceLayoutProps {
  messagesContent: React.ReactNode
  inputContent: React.ReactNode
  errorBanner?: React.ReactNode
  authFallbackBanner?: React.ReactNode
  permissionBanner?: React.ReactNode
  /** Floating content over the transcript area, kept clear of the composer. */
  transcriptOverlay?: React.ReactNode
  inputShellRef?: React.Ref<HTMLDivElement>
  dragHandlers?: ChatSurfaceDragHandlers
  /** Hidden file input rendered inside the drop zone (picker target). */
  fileInput?: React.ReactNode
  /** Tracks file hover state; visual treatment is owned by the slotted composer. */
  isDragOver?: boolean
  bottomDock?: React.ReactNode
  bottomDockHeight?: number
  bottomDockOpen?: boolean
  bottomDockResizing?: boolean
  compactInputGap?: boolean
  fadeOutContent?: boolean
  presentation?: 'default' | 'fullscreen'
  className?: string
  style?: React.CSSProperties
}

export interface BrowserShellChatComposerFrameProps {
  inputContent: React.ReactNode
  errorBanner?: React.ReactNode
  authFallbackBanner?: React.ReactNode
  permissionBanner?: React.ReactNode
  inputShellRef?: React.Ref<HTMLDivElement>
  dragHandlers?: ChatSurfaceDragHandlers
  fileInput?: React.ReactNode
  isDragOver?: boolean
  constrainWidth?: boolean
}

function assignRef<T>(ref: React.Ref<T> | undefined, value: T | null): void {
  if (!ref) return
  if (typeof ref === 'function') {
    ref(value)
    return
  }
  ref.current = value
}

export function BrowserShellChatComposerFrame({
  inputContent,
  errorBanner,
  authFallbackBanner,
  permissionBanner,
  inputShellRef,
  dragHandlers,
  fileInput,
  isDragOver = false,
  constrainWidth = true,
}: BrowserShellChatComposerFrameProps) {
  const dropZoneRef = React.useRef<HTMLDivElement | null>(null)
  const setDropZoneRef = React.useCallback((node: HTMLDivElement | null) => {
    dropZoneRef.current = node
    assignRef(inputShellRef, node)
  }, [inputShellRef])

  return (
    <div
      className={constrainWidth ? 'pointer-events-none relative mx-auto w-full max-w-3xl' : 'pointer-events-none relative w-full'}
    >
      {permissionBanner ? (
        <div className="px-2">
          {permissionBanner}
        </div>
      ) : null}
      {authFallbackBanner}
      {errorBanner}
      <div
        ref={setDropZoneRef}
        data-chat-input-drop-zone=""
        data-chat-input-frame-drop-active={isDragOver ? 'true' : undefined}
        className="pointer-events-none rounded-2xl transition-colors"
        {...dragHandlers}
      >
        {fileInput}
        {inputContent}
      </div>
    </div>
  )
}

export function ChatSurfaceLayout({
  transcriptOverlay,
  messagesContent,
  inputContent,
  errorBanner,
  authFallbackBanner,
  permissionBanner,
  inputShellRef,
  dragHandlers,
  fileInput,
  isDragOver = false,
  bottomDock,
  bottomDockHeight = 0,
  bottomDockOpen = false,
  bottomDockResizing = false,
  compactInputGap = false,
  fadeOutContent = false,
  presentation = 'default',
  className,
  style,
}: ChatSurfaceLayoutProps) {
  const isFullscreen = presentation === 'fullscreen'
  const surfaceRef = React.useRef<HTMLDivElement | null>(null)
  const inputFrameRef = React.useRef<HTMLDivElement | null>(null)
  const activeBottomDockHeight = isFullscreen && bottomDockOpen ? bottomDockHeight : 0

  useInputFrameHeightVar({
    surfaceRef,
    inputFrameRef,
    isFullscreen,
    bottomInsetExtra: activeBottomDockHeight,
  })

  const surfaceStyle = isFullscreen
    ? {
        ...style,
        ['--chat-transcript-bottom-inset' as string]: `${Math.max(96, activeBottomDockHeight + 96)}px`,
        ['--chat-bottom-dock-height' as string]: `${activeBottomDockHeight}px`,
      }
    : { ...style, background: 'var(--pane-bg-solid, var(--window-c-bg-base, #fff))' }
  const messagesFrameClassName = isFullscreen
    ? 'absolute inset-0 overflow-hidden'
    : 'min-h-0 flex-1 overflow-hidden'
  const contentFrameClassName = isFullscreen
    ? 'absolute inset-0 min-w-0 overflow-hidden'
    : 'relative flex h-full min-h-0 flex-col'
  const contentFrameStyle: React.CSSProperties = {
    opacity: fadeOutContent ? 0 : 1,
    transition: `opacity ${CHAT_SURFACE_CONTENT_FADE_DURATION_MS}ms ${CHAT_SURFACE_CONTENT_FADE_EASING}`,
    pointerEvents: fadeOutContent ? 'none' : undefined,
  }
  const inputFrameClassName = isFullscreen
    ? `pointer-events-none absolute inset-x-0 bottom-0 z-20 px-4 pb-1 ${compactInputGap ? 'pt-1' : 'pt-4'}`
    : 'relative w-full shrink-0'
  const inputFrameStyle: React.CSSProperties | undefined = isFullscreen
    ? {
        bottom: activeBottomDockHeight,
        transition: bottomDockResizing ? 'none' : undefined,
      }
    : undefined
  const surface = (
    <div
      ref={surfaceRef}
      data-browser-shell-chat-presentation={presentation}
      className={`relative flex h-full min-h-0 flex-col ${className ?? ''}`.trim()}
      style={surfaceStyle}
    >
      <div className={contentFrameClassName} style={contentFrameStyle}>
        <div
          data-chat-transcript-frame=""
          className={transcriptOverlay && !isFullscreen ? `relative ${messagesFrameClassName}` : messagesFrameClassName}
        >
          {messagesContent}
          {transcriptOverlay && !isFullscreen ? (
            <div className="pointer-events-none absolute inset-0 z-30">{transcriptOverlay}</div>
          ) : null}
        </div>

        {transcriptOverlay && isFullscreen ? (
          // The fullscreen composer floats over the transcript; stay above it.
          <div
            className="pointer-events-none absolute inset-x-0 top-0 z-30"
            // Clear the composer and, when open, the bottom dock under it.
            style={{ bottom: `calc(var(--chat-input-frame-height, 0px) + ${activeBottomDockHeight}px)` }}
          >
            {transcriptOverlay}
          </div>
        ) : null}

        <div
          ref={inputFrameRef}
          data-chat-input-frame=""
          className={inputFrameClassName}
          style={inputFrameStyle}
        >
          <BrowserShellChatComposerFrame
            permissionBanner={permissionBanner}
            authFallbackBanner={authFallbackBanner}
            errorBanner={errorBanner}
            inputShellRef={inputShellRef}
            isDragOver={isDragOver}
            dragHandlers={dragHandlers}
            fileInput={fileInput}
            inputContent={inputContent}
            constrainWidth={isFullscreen}
          />
        </div>

      </div>

      {isFullscreen ? bottomDock : null}
    </div>
  )

  return isFullscreen ? <ChatPageShell style={style} contentWidth="full">{surface}</ChatPageShell> : surface
}

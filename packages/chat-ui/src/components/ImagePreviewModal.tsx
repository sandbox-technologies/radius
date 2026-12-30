'use client'

import * as React from 'react'
import { createPortal } from 'react-dom'
import { Download, X } from 'lucide-react'

type ImagePreviewModalProps = {
  open: boolean
  src: string
  alt?: string
  mediaKind?: 'image' | 'video'
  mediaSrc?: string
  onClose: () => void
}

export function ImagePreviewModal({
  open,
  src,
  alt = 'Image preview',
  mediaKind = 'image',
  mediaSrc,
  onClose,
}: ImagePreviewModalProps) {
  const overlayRoot = React.useMemo<HTMLElement | null>(() => {
    if (typeof window === 'undefined') return null
    return document.body
  }, [])
  const [isClosing, setIsClosing] = React.useState(false)
  const closeTimeoutRef = React.useRef<number | null>(null)
  const isVideo = mediaKind === 'video'
  const downloadableSrc = isVideo ? mediaSrc ?? src : src

  React.useEffect(() => {
    return () => {
      if (closeTimeoutRef.current !== null) {
        clearTimeout(closeTimeoutRef.current)
        closeTimeoutRef.current = null
      }
    }
  }, [])

  const handleClose = React.useCallback(() => {
    setIsClosing(true)
    closeTimeoutRef.current = window.setTimeout(() => {
      onClose()
      setIsClosing(false)
      closeTimeoutRef.current = null
    }, 200)
  }, [onClose])

  React.useEffect(() => {
    if (!open) return

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        handleClose()
      }
    }

    // Capture: the preview covers the chat, so Esc closes it before anything
    // underneath (a pending permission card, a message edit) can act on it.
    window.addEventListener('keydown', handleKeyDown, true)
    return () => window.removeEventListener('keydown', handleKeyDown, true)
  }, [open, handleClose])

  const clearDocumentSelection = React.useCallback(() => {
    if (typeof window === 'undefined') return
    window.getSelection()?.removeAllRanges()
  }, [])

  const handleImageMouseDown = React.useCallback(
    (event: React.MouseEvent<HTMLImageElement>) => {
      event.stopPropagation()

      const isContextClick =
        event.button === 2 || (event.button === 0 && event.ctrlKey)
      if (isContextClick) {
        // Prevent Chromium from node-selecting the fullscreen image before the
        // native image context menu opens. Leaving the contextmenu event's default
        // intact preserves Copy Image while avoiding a simultaneous selection copy.
        event.preventDefault()
        clearDocumentSelection()
      }
    },
    [clearDocumentSelection],
  )

  const handleImageContextMenu = React.useCallback((event: React.MouseEvent<HTMLImageElement>) => {
    event.stopPropagation()
    clearDocumentSelection()
  }, [clearDocumentSelection])

  const handleDownload = async (event: React.MouseEvent) => {
    event.stopPropagation()

    if (isVideo) {
      const link = document.createElement('a')
      link.href = downloadableSrc
      link.download = alt || 'video'
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      return
    }

    try {
      const response = await fetch(downloadableSrc)
      const blob = await response.blob()
      const url = window.URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      const extension = blob.type.split('/')[1] || 'png'
      link.download = `${alt.replace(/\.[^/.]+$/, '')}.${extension}`
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      window.URL.revokeObjectURL(url)
    } catch {
      const link = document.createElement('a')
      link.href = downloadableSrc
      link.download = alt || (isVideo ? 'video' : 'image')
      link.target = '_blank'
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
    }
  }

  if (!open && !isClosing) return null
  if (!overlayRoot) return null

  return createPortal(
    <div
      className={`fixed inset-0 z-[10000] flex select-none items-center justify-center overflow-hidden transition-opacity duration-200 ${
        isClosing ? 'opacity-0' : 'opacity-100'
      }`}
      role="dialog"
      aria-modal="true"
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div
        className="absolute inset-0 bg-black/80 backdrop-blur-[2px] transition-opacity"
        onMouseDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation()
          handleClose()
        }}
      />

      <div
        className={`group relative z-10 flex max-h-[90vh] max-w-[90vw] flex-col items-center justify-center transition-transform duration-200 ${
          isClosing ? 'scale-95' : 'scale-100'
        }`}
      >
        <div className="absolute right-3 top-3 flex items-center gap-2 opacity-0 transition-opacity duration-200 group-hover:opacity-100">
          <button
            onClick={handleDownload}
            className="rounded-md bg-black/50 p-1.5 text-white/90 backdrop-blur-sm transition-colors hover:bg-black/70 focus:outline-none focus:ring-2 focus:ring-white/20"
            aria-label={`Download ${isVideo ? 'video' : 'image'}`}
            title="Download"
          >
            <Download className="h-5 w-5" />
          </button>
          <button
            onClick={handleClose}
            className="rounded-md bg-black/50 p-1.5 text-white/90 backdrop-blur-sm transition-colors hover:bg-black/70 focus:outline-none focus:ring-2 focus:ring-white/20"
            aria-label="Close preview"
            title="Close"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {isVideo && mediaSrc ? (
          <video
            src={mediaSrc}
            poster={src}
            aria-label={alt}
            className="max-h-[85vh] max-w-[85vw] rounded-lg bg-black object-contain shadow-2xl"
            controls
            playsInline
            preload="metadata"
            onClick={(event) => event.stopPropagation()}
          />
        ) : (
          <img
            src={src}
            alt={alt}
            className="max-h-[85vh] max-w-[85vw] select-none rounded-lg object-contain shadow-2xl"
            draggable={false}
            onMouseDown={handleImageMouseDown}
            onContextMenu={handleImageContextMenu}
            onClick={(event) => event.stopPropagation()}
          />
        )}
      </div>
    </div>,
    overlayRoot,
  )
}

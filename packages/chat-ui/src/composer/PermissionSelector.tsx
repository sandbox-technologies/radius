'use client'

import * as React from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown } from 'lucide-react'

import { Tooltip } from '@inspector/ui'

import type { ChatInputPermissionOption } from './composerTypes'

type PermissionSelectorProps = {
  value: string
  options: ReadonlyArray<ChatInputPermissionOption>
  disabled?: boolean
  hideText?: boolean
  hideChevron?: boolean
  /** With hideText, slide the label open on hover/focus instead of hiding it outright. */
  revealTextOnHover?: boolean
  shortText?: boolean
  openDirection?: 'up' | 'down'
  isActive?: boolean
  onActivate?: () => void
  onChange?: (permissionMode: string) => void
}

function getVisibleOptions(options: ReadonlyArray<ChatInputPermissionOption>) {
  return options.filter((option) => !option.hidden)
}

const PERMISSION_SELECTOR_DROPDOWN_Z_INDEX = 50
const PERMISSION_SELECTOR_DROPDOWN_WIDTH = 400
const PERMISSION_SELECTOR_DROPDOWN_GAP = 4
const PERMISSION_SELECTOR_VIEWPORT_PADDING = 8
const PERMISSION_SELECTOR_ROW_HEIGHT = 48
const PERMISSION_SELECTOR_MENU_CHROME_HEIGHT = 40

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max))
}

export function PermissionSelector({
  value,
  options,
  disabled,
  hideText = false,
  hideChevron = false,
  revealTextOnHover = false,
  shortText = false,
  openDirection = 'up',
  isActive = false,
  onActivate,
  onChange,
}: PermissionSelectorProps) {
  const [open, setOpen] = React.useState(false)
  const [dropdownPos, setDropdownPos] = React.useState<{ top: number; left: number } | null>(null)
  const ref = React.useRef<HTMLDivElement | null>(null)
  const dropdownRef = React.useRef<HTMLDivElement | null>(null)

  const visibleOptions = React.useMemo(() => getVisibleOptions(options), [options])
  const selectedOption = React.useMemo(
    () => visibleOptions.find((option) => option.id === value) ?? visibleOptions[0],
    [value, visibleOptions],
  )

  const estimatedDropdownHeight = React.useMemo(
    () => Math.max(
      PERMISSION_SELECTOR_ROW_HEIGHT,
      (visibleOptions.length * PERMISSION_SELECTOR_ROW_HEIGHT) + PERMISSION_SELECTOR_MENU_CHROME_HEIGHT,
    ),
    [visibleOptions.length],
  )

  const updateDropdownPosition = React.useCallback(() => {
    const anchor = ref.current
    if (!anchor) {
      setDropdownPos(null)
      return
    }

    const rect = anchor.getBoundingClientRect()
    const dropdownWidth = dropdownRef.current?.offsetWidth ?? PERMISSION_SELECTOR_DROPDOWN_WIDTH
    const dropdownHeight = dropdownRef.current?.offsetHeight ?? estimatedDropdownHeight
    const preferredTop = openDirection === 'up'
      ? rect.top - dropdownHeight - PERMISSION_SELECTOR_DROPDOWN_GAP
      : rect.bottom + PERMISSION_SELECTOR_DROPDOWN_GAP

    const nextPosition = {
      left: clamp(
        rect.left,
        PERMISSION_SELECTOR_VIEWPORT_PADDING,
        window.innerWidth - dropdownWidth - PERMISSION_SELECTOR_VIEWPORT_PADDING,
      ),
      top: clamp(
        preferredTop,
        PERMISSION_SELECTOR_VIEWPORT_PADDING,
        window.innerHeight - dropdownHeight - PERMISSION_SELECTOR_VIEWPORT_PADDING,
      ),
    }

    setDropdownPos((current) => (
      current?.left === nextPosition.left && current.top === nextPosition.top
        ? current
        : nextPosition
    ))
  }, [estimatedDropdownHeight, openDirection])

  React.useEffect(() => {
    const onDocClick = (event: MouseEvent) => {
      const target = event.target as Node
      if (
        ref.current
        && !ref.current.contains(target)
        && !dropdownRef.current?.contains(target)
      ) {
        setOpen(false)
      }
    }

    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [])

  React.useEffect(() => {
    if (!open) return undefined
    // Capture, so Esc closes the menu before a pending permission card denies on it.
    const onEsc = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
    }

    document.addEventListener('keydown', onEsc, true)
    return () => document.removeEventListener('keydown', onEsc, true)
  }, [open])

  React.useLayoutEffect(() => {
    if (!open) {
      setDropdownPos(null)
      return undefined
    }

    updateDropdownPosition()
    window.addEventListener('resize', updateDropdownPosition)
    window.addEventListener('scroll', updateDropdownPosition, true)
    return () => {
      window.removeEventListener('resize', updateDropdownPosition)
      window.removeEventListener('scroll', updateDropdownPosition, true)
    }
  }, [open, updateDropdownPosition])

  React.useLayoutEffect(() => {
    if (!open || !dropdownRef.current) return undefined

    updateDropdownPosition()
    const animationFrame = window.requestAnimationFrame(updateDropdownPosition)
    return () => window.cancelAnimationFrame(animationFrame)
  }, [open, dropdownPos, updateDropdownPosition])

  if (!selectedOption) {
    return null
  }

  const selectedLabel = shortText ? (selectedOption.shortLabel ?? selectedOption.label) : selectedOption.label
  const showHoverRevealText = hideText && revealTextOnHover

  return (
    <div ref={ref} className="relative">
      <Tooltip title="Select permissions" placement="top">
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            onActivate?.()
            setOpen((previous) => !previous)
          }}
          onFocus={() => onActivate?.()}
          className={`chat-input-permission-toggle inline-flex h-8 max-w-[180px] items-center ${hideText && hideChevron ? 'justify-center gap-0 px-1.5' : 'gap-1.5 px-2'} rounded-full border border-transparent bg-transparent text-[13px] font-normal leading-none text-[var(--chat-toolbar-icon)] transition-colors hover:bg-[var(--chat-surface-muted)] hover:text-[var(--chat-toolbar-icon-hover)] active:bg-[var(--chat-surface-muted)] disabled:cursor-not-allowed disabled:opacity-50 ${isActive ? 'bg-[var(--chat-surface-muted)] text-[var(--chat-toolbar-icon-hover)]' : ''} whitespace-nowrap`}
          data-tone={selectedOption.tone}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={selectedOption.label}
        >
          {selectedOption.icon}
          {!hideText ? <span className="truncate">{selectedLabel}</span> : null}
          {showHoverRevealText ? (
            <span
              className="chat-input-permission-reveal-label text-[13px] font-normal leading-[18px]"
              data-visible={open ? 'true' : 'false'}
            >
              {selectedLabel}
            </span>
          ) : null}
          {!hideChevron ? <ChevronDown className="size-3 shrink-0" /> : null}
        </button>
      </Tooltip>

      {open && dropdownPos && typeof document !== 'undefined' ? createPortal(
        <div
          ref={dropdownRef}
          role="menu"
          data-chat-permission-menu=""
          className="chat-input-permission-menu fixed w-[400px] max-w-[calc(100vw-16px)] max-h-[calc(100vh-16px)] overflow-y-auto rounded-[20px] border border-neutral-200/80 bg-white p-1.5 shadow-lg dark:border-neutral-700/80 dark:bg-neutral-900"
          style={{
            left: dropdownPos.left,
            top: dropdownPos.top,
            zIndex: PERMISSION_SELECTOR_DROPDOWN_Z_INDEX,
          }}
        >
          <div className="px-3 pb-2 pt-1 text-[13px] text-neutral-400">How should actions be approved?</div>
          <div className="space-y-0.5">
            {visibleOptions.map((option) => {
              const isSelected = option.id === selectedOption.id
              const isDisabled = option.disabled

              // A truly `disabled` button swallows every mouse event (Chrome
              // hit-tests it as inert), so rows that must show a hover reason
              // stay technically enabled with aria-disabled + a click guard.
              const showsDisabledReason = Boolean(isDisabled && option.disabledReason)
              const row = (
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={isSelected}
                  data-tone={option.tone}
                  disabled={isDisabled && !showsDisabledReason}
                  aria-disabled={isDisabled || undefined}
                  onClick={() => {
                    if (isDisabled) return
                    onActivate?.()
                    onChange?.(option.id)
                    setOpen(false)
                  }}
                  className={`grid w-full grid-cols-[16px_minmax(0,1fr)_14px] items-center gap-2 rounded-[12px] px-3 py-2 text-left text-[13px] leading-[18px] ${
                    isDisabled
                      ? 'cursor-not-allowed text-neutral-400 dark:text-neutral-500'
                      : 'text-neutral-800 hover:bg-[var(--chat-menu-hover-bg,var(--chat-surface-muted))] active:bg-[var(--chat-menu-hover-bg,var(--chat-surface-muted))] dark:text-neutral-100 dark:hover:bg-neutral-800 dark:active:bg-neutral-700'
                  }`}
                >
                  <span className="inline-flex items-center justify-center text-neutral-500 dark:text-neutral-400">
                    {option.icon}
                  </span>
                  <span className="min-w-0"><span className="block">{option.label}</span>{option.description ? <span className="chat-input-permission-description mt-0.5 block text-[12px] leading-4 text-neutral-400">{option.description}</span> : null}</span>
                  {isSelected && !isDisabled ? (
                    <Check className="size-3.5 text-[var(--chat-toolbar-icon-hover)] dark:text-neutral-400" />
                  ) : null}
                </button>
              )

              // CSS-only hover bubble (RuntimeControlTooltip pattern): the
              // @inspector/ui Tooltip is stubbed to a passthrough div on
              // internal pages, so it can never render there.
              return showsDisabledReason ? (
                <div key={option.id} className="group/permission-disabled relative">
                  {row}
                  <div
                    role="tooltip"
                    className="pointer-events-none absolute bottom-full left-1/2 z-[1000] mb-1.5 w-max max-w-[220px] -translate-x-1/2 rounded-md border border-white/10 bg-black/90 px-2 py-1 text-[11px] font-medium leading-[14px] text-white opacity-0 shadow-[0_8px_24px_rgba(0,0,0,0.22)] backdrop-blur-sm group-focus-within/permission-disabled:opacity-100 group-hover/permission-disabled:opacity-100"
                  >
                    {option.disabledReason}
                  </div>
                </div>
              ) : (
                <React.Fragment key={option.id}>{row}</React.Fragment>
              )
            })}
          </div>
        </div>,
        document.body,
      ) : null}
    </div>
  )
}

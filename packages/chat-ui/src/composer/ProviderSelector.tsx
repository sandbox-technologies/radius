'use client'

import * as React from 'react'
import { Check, ChevronDown, ChevronRight } from 'lucide-react'

import { Tooltip } from '@inspector/ui'

import type { ChatInputProviderOption, ChatInputProviderStatusMap } from './composerTypes'

type ProviderSelectorProps = {
  value: string
  options: ChatInputProviderOption[]
  connectionStatus?: ChatInputProviderStatusMap
  onBeforeOpen?: () => void
  onOpenSettings?: () => void
  settingsLabel?: string
  disabled?: boolean
  hideText?: boolean
  shortText?: boolean
  openDirection?: 'up' | 'down'
  isActive?: boolean
  onActivate?: () => void
  enableShortcut?: boolean
  onChange?: (provider: string) => void
}

function getVisibleOptions(options: ChatInputProviderOption[]) {
  return options.filter((option) => !option.hidden)
}

function isExplicitlyDisconnected(option: ChatInputProviderOption, connectionStatus?: ChatInputProviderStatusMap) {
  if (!connectionStatus) return false
  if (option.id === 'Claude' || option.id === 'Radius Agent' || option.id === 'Radius Agent') return false
  return connectionStatus[option.id] === false
}

export function ProviderSelector({
  value,
  options,
  connectionStatus,
  onBeforeOpen,
  onOpenSettings,
  settingsLabel = 'Connect Agent',
  disabled,
  hideText = false,
  shortText = false,
  openDirection = 'up',
  isActive = false,
  onActivate,
  enableShortcut = false,
  onChange,
}: ProviderSelectorProps) {
  const [open, setOpen] = React.useState(false)
  const ref = React.useRef<HTMLDivElement | null>(null)

  const visibleOptions = React.useMemo(() => getVisibleOptions(options), [options])
  const selectedOption = React.useMemo(
    () => visibleOptions.find((option) => option.id === value) ?? visibleOptions[0],
    [value, visibleOptions],
  )

  const allProvidersConnected = React.useMemo(() => {
    if (!connectionStatus) return true
    return visibleOptions.every((option) => connectionStatus[option.id] === true)
  }, [connectionStatus, visibleOptions])

  React.useEffect(() => {
    const onDocClick = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) {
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

  React.useEffect(() => {
    if (!enableShortcut || disabled) return undefined

    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === '/') {
        event.preventDefault()
        onActivate?.()
        setOpen((previous) => !previous)
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [enableShortcut, disabled, onActivate])

  if (!selectedOption) {
    return null
  }

  const selectedLabel = shortText ? (selectedOption.shortLabel ?? selectedOption.label) : selectedOption.label

  return (
    <div ref={ref} className="relative">
      <Tooltip title="Rotate mode" shortcut="⇧ Tab" placement="top">
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            onActivate?.()
            if (!open) {
              onBeforeOpen?.()
            }
            setOpen((previous) => !previous)
          }}
          onFocus={() => onActivate?.()}
          className={`inline-flex h-8 max-w-[140px] items-center gap-1.5 rounded-full border border-transparent bg-transparent ${hideText ? 'px-1.5' : 'px-2'} text-[13px] font-normal leading-none text-[var(--chat-toolbar-icon)] transition-colors hover:bg-[var(--chat-surface-muted)] hover:text-[var(--chat-toolbar-icon-hover)] active:bg-[var(--chat-surface-muted)] disabled:cursor-not-allowed disabled:opacity-50 ${isActive ? 'bg-[var(--chat-surface-muted)] text-[var(--chat-toolbar-icon-hover)]' : ''} whitespace-nowrap`}
          aria-haspopup="menu"
          aria-expanded={open}
        >
          {selectedOption.icon}
          {!hideText ? <span className="truncate">{selectedLabel}</span> : null}
          <ChevronDown className="size-3 shrink-0" />
        </button>
      </Tooltip>

      {open ? (
        <div
          role="menu"
          className={`absolute left-0 z-50 w-44 rounded-[18px] border border-neutral-200/80 bg-white p-1.5 shadow-lg dark:border-neutral-700/80 dark:bg-neutral-900 ${
            openDirection === 'up' ? 'bottom-full mb-1' : 'top-full mt-1'
          }`}
        >
          <div className="space-y-0.5">
            {visibleOptions.map((option) => {
              const isDisconnected = isExplicitlyDisconnected(option, connectionStatus)
              const isDisabled = option.disabled || isDisconnected
              const isSelected = option.id === selectedOption.id

              return (
                <button
                  key={option.id}
                  type="button"
                  disabled={isDisabled}
                  onClick={() => {
                    if (isDisabled) return
                    onActivate?.()
                    onChange?.(option.id)
                    setOpen(false)
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-[9px] px-3 py-[5px] text-[13px] leading-[18px] ${
                    isDisabled
                      ? 'cursor-not-allowed text-neutral-400 dark:text-neutral-500'
                      : 'text-neutral-800 hover:bg-[var(--chat-menu-hover-bg,var(--chat-surface-muted))] active:bg-[var(--chat-menu-hover-bg,var(--chat-surface-muted))] dark:text-neutral-100 dark:hover:bg-neutral-800 dark:active:bg-neutral-700'
                  }`}
                >
                  <span className="inline-flex min-w-0 items-center gap-2">
                    {option.icon ? (
                      <span className={`inline-flex items-center justify-center ${isDisabled ? 'opacity-40' : ''}`}>
                        {option.icon}
                      </span>
                    ) : null}
                    <span className="truncate">{option.label}</span>
                  </span>
                  {isSelected && !isDisabled ? (
                    <Check className="size-3 text-neutral-500 dark:text-neutral-400" />
                  ) : null}
                </button>
              )
            })}

            {!allProvidersConnected && onOpenSettings ? (
              <>
                <div className="h-px bg-neutral-200/60 dark:bg-white/10" />
                <button
                  type="button"
                  onClick={() => {
                    onOpenSettings()
                    setOpen(false)
                  }}
                  className="flex w-full items-center justify-between rounded-[9px] px-3 py-[5px] text-[13px] leading-[18px] text-neutral-500 hover:bg-[var(--chat-menu-hover-bg,var(--chat-surface-muted))] hover:text-neutral-800 active:bg-[var(--chat-menu-hover-bg,var(--chat-surface-muted))] dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-100 dark:active:bg-neutral-700"
                >
                  <span>{settingsLabel}</span>
                  <ChevronRight className="size-3 flex-shrink-0" />
                </button>
              </>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  )
}

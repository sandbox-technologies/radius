import type { BrowserHarnessCursorPoint } from '@shared/browser-harness/cursor-contracts'
import { resolveInternalPageAlias } from '../../../../shared/internal-pages/urls.ts'

import { normalizeKeyName } from '../operations/key-names.ts'
import {
  BROWSER_RUN_NAVIGATE_TIMEOUT_MS,
} from './constants.ts'

export type BrowserRunClickInput = {
  x: number
  y: number
  button: 'left' | 'right' | 'middle'
  clickCount: number
}

export type BrowserRunDragInput = {
  path: BrowserHarnessCursorPoint[]
  button: 'left' | 'right' | 'middle'
  modifiers: Array<'alt' | 'control' | 'meta' | 'shift'>
}

export type BrowserRunKeypressInput = {
  key: string
  modifiers: Array<'alt' | 'control' | 'meta' | 'shift'>
}

export type BrowserRunScrollInput = {
  x?: number
  y?: number
  deltaX: number
  deltaY: number
}

export type BrowserRunDomNodeInput = {
  nodeId: string
}

export type BrowserRunTypeInput = {
  text: string
}

export type BrowserRunDomScrollInput = BrowserRunScrollInput & {
  nodeId?: string
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * Accepts both Playwright/CUA-style positional coordinates (`click(x, y, opts?)`)
 * and the object form (`click({ x, y, ... })`). A numeric first argument is
 * treated as `x`, the second as `y`, and a trailing object is merged in for
 * extra fields like `button`/`clickCount`/`deltaX`.
 */
function coercePositionalCoordinates(input: unknown, rest: readonly unknown[]): Record<string, unknown> {
  if (typeof input === 'number') {
    const [second, third] = rest
    const merged: Record<string, unknown> = { x: input }
    if (typeof second === 'number') merged.y = second
    const extra = typeof second === 'object' && second !== null ? second : third
    if (extra && typeof extra === 'object') Object.assign(merged, extra)
    return merged
  }
  return input && typeof input === 'object' ? input as Record<string, unknown> : {}
}

export function clampTimeout(value: unknown, fallback: number, max: number): number {
  const candidate = finiteNumber(value)
  return candidate === null ? fallback : Math.max(100, Math.min(candidate, max))
}

export function parseBrowserRunNavigateInput(input: { url: string; timeoutMs?: unknown }): { url: string; timeoutMs: number } {
  if (typeof input.url !== 'string' || input.url.trim().length === 0) {
    throw new Error('tab.goto expects a non-empty url string.')
  }
  const url = input.url.trim()
  try {
    const parsed = new URL(url)
    if (!['http:', 'https:', 'radius:'].includes(parsed.protocol)) {
      throw new Error(`Unsupported navigation protocol: ${parsed.protocol}`)
    }
    const isAllowedStartPage =
      (parsed.hostname === 'chat' || parsed.hostname === 'newtab') &&
      (parsed.pathname === '/' || parsed.pathname === '') &&
      !parsed.searchParams.has('id')
    if (parsed.protocol === 'radius:' && !isAllowedStartPage) {
      throw new Error('tab.goto only allows radius://chat/ internal navigation.')
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Unsupported navigation protocol')) throw error
    if (error instanceof Error && error.message.startsWith('tab.goto only allows')) throw error
    throw new Error(`tab.goto expects a valid URL: ${error instanceof Error ? error.message : String(error)}`)
  }
  return {
    url: resolveInternalPageAlias(url),
    timeoutMs: clampTimeout(input.timeoutMs, BROWSER_RUN_NAVIGATE_TIMEOUT_MS, BROWSER_RUN_NAVIGATE_TIMEOUT_MS),
  }
}

export function parseBrowserRunClickInput(input: unknown, ...rest: unknown[]): BrowserRunClickInput {
  const candidate = coercePositionalCoordinates(input, rest)
  const x = finiteNumber(candidate.x)
  const y = finiteNumber(candidate.y)
  if (x === null || y === null) {
    throw new Error('click expects numeric x and y viewport CSS pixel coordinates.')
  }
  const button = candidate.button === 'right' || candidate.button === 'middle' ? candidate.button : 'left'
  const rawClickCount = finiteNumber(candidate.clickCount)
  const clickCount = rawClickCount === null ? 1 : Math.max(1, Math.min(Math.round(rawClickCount), 3))
  return { x, y, button, clickCount }
}

export function parseBrowserRunMoveInput(input: unknown, ...rest: unknown[]): { x: number; y: number } {
  const candidate = coercePositionalCoordinates(input, rest)
  const x = finiteNumber(candidate.x)
  const y = finiteNumber(candidate.y)
  if (x === null || y === null) {
    throw new Error('move expects numeric x and y viewport CSS pixel coordinates.')
  }
  return { x, y }
}

export function parseBrowserRunDragInput(input: unknown): BrowserRunDragInput {
  const candidate = input && typeof input === 'object' ? input as Record<string, unknown> : {}
  const rawPath = Array.isArray(candidate.path) ? candidate.path : null
  if (!rawPath || rawPath.length < 2) {
    throw new Error('drag expects a path with at least two viewport CSS pixel points.')
  }
  const path = rawPath.map((point) => {
    const pointRecord = point && typeof point === 'object' ? point as Record<string, unknown> : {}
    const x = finiteNumber(pointRecord.x)
    const y = finiteNumber(pointRecord.y)
    if (x === null || y === null) {
      throw new Error('drag path points require numeric x and y viewport CSS pixel coordinates.')
    }
    return { x, y }
  })
  const button = candidate.button === 'right' || candidate.button === 'middle' ? candidate.button : 'left'
  const rawModifiers = Array.isArray(candidate.modifiers)
    ? candidate.modifiers
    : Array.isArray(candidate.keys)
      ? candidate.keys
      : []
  const modifiers = rawModifiers
    .map(normalizeBrowserRunKeyModifier)
    .filter((modifier): modifier is 'alt' | 'control' | 'meta' | 'shift' => Boolean(modifier))
  return { path, button, modifiers: Array.from(new Set(modifiers)) }
}

export function parseBrowserRunTypeInput(input: string | unknown): BrowserRunTypeInput {
  if (typeof input === 'string') return { text: input }
  const candidate = input && typeof input === 'object' ? input as { text?: unknown } : {}
  if (typeof candidate.text !== 'string') {
    throw new Error('type expects a text string.')
  }
  return { text: candidate.text }
}

function normalizeBrowserRunKeyModifier(value: unknown): 'alt' | 'control' | 'meta' | 'shift' | null {
  if (typeof value !== 'string') return null
  switch (value.toLowerCase()) {
    case 'alt':
    case 'option':
      return 'alt'
    case 'control':
    case 'ctrl':
      return 'control'
    case 'meta':
    case 'cmd':
    case 'command':
      return 'meta'
    case 'shift':
      return 'shift'
    case 'controlormeta':
    case 'commandorcontrol':
    case 'cmdorctrl':
      return process.platform === 'darwin' ? 'meta' : 'control'
    default:
      return null
  }
}

function normalizeSingleBrowserRunKey(raw: string): string {
  const mapped = normalizeKeyName(raw)
  if (mapped) return mapped
  throw new Error(`keypress does not support key ${raw}. Use special keys (Enter, Tab, Escape, Backspace, Delete, arrows, Home/End, PageUp/PageDown), Playwright key names (Space, Period, Comma, Digit1, KeyA, ...), or one printable character.`)
}

/**
 * Splits a combined key string into modifiers + the trailing key, supporting
 * Playwright-style chords like `"Control+A"`, `"Meta+A"`, or `"Shift+Tab"`.
 * Recognized modifier tokens (`Control`/`Ctrl`/`Meta`/`Cmd`/`Command`/`Alt`/
 * `Option`/`Shift`/`ControlOrMeta`) are peeled off; the final segment is
 * normalized as the key. `extraModifiers` (e.g. an explicit `modifiers` option)
 * are merged in and de-duplicated.
 */
export function parseBrowserRunKeyCombo(value: unknown, extraModifiers: unknown[] = []): BrowserRunKeypressInput {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error('keypress expects a non-empty key string.')
  }
  const segments = value.trim().split('+').map((segment) => segment.trim()).filter(Boolean)
  // A "+" key stays typable bare ("+") or after modifiers ("Control++").
  const endsWithPlusKey = /\+\s*\+$/.test(value.trim()) || segments.length === 0
  const keyToken = endsWithPlusKey ? '+' : segments[segments.length - 1]
  const modifierTokens = endsWithPlusKey ? segments : segments.slice(0, -1)
  const modifiers = [...modifierTokens, ...extraModifiers]
    .map(normalizeBrowserRunKeyModifier)
    .filter((modifier): modifier is 'alt' | 'control' | 'meta' | 'shift' => Boolean(modifier))
  return {
    key: normalizeSingleBrowserRunKey(keyToken),
    modifiers: Array.from(new Set(modifiers)),
  }
}

export function normalizeBrowserRunKey(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error('keypress expects a non-empty key string.')
  }
  return parseBrowserRunKeyCombo(value).key
}

export function parseBrowserRunKeypressInput(input: unknown): BrowserRunKeypressInput {
  // Accept the bare-string form (`keypress('Escape')`, `keypress('Control+A')`)
  // that mirrors Playwright's `keyboard.press`, alongside the object form
  // (`{ key, modifiers }`). Previously a bare string fell through to `{}` and
  // threw "keypress expects a non-empty key string" even though a valid key was
  // passed — and it was inconsistent with parseBrowserRunScrollInput, which
  // accepts its positional form.
  if (typeof input === 'string') {
    return parseBrowserRunKeyCombo(input)
  }
  const candidate = input && typeof input === 'object' ? input as Record<string, unknown> : {}
  return parseBrowserRunKeyCombo(
    candidate.key,
    Array.isArray(candidate.modifiers) ? candidate.modifiers : [],
  )
}

export function parseBrowserRunScrollInput(input: unknown, ...rest: unknown[]): BrowserRunScrollInput {
  // Positional form maps to (deltaX, deltaY) to mirror mouse-wheel intent.
  const candidate = typeof input === 'number'
    ? (() => {
        const [second, third] = rest
        const merged: Record<string, unknown> = { deltaX: input }
        if (typeof second === 'number') merged.deltaY = second
        const extra = typeof second === 'object' && second !== null ? second : third
        if (extra && typeof extra === 'object') Object.assign(merged, extra)
        return merged
      })()
    : input && typeof input === 'object' ? input as Record<string, unknown> : {}
  const x = finiteNumber(candidate.x)
  const y = finiteNumber(candidate.y)
  const deltaX = finiteNumber(candidate.deltaX) ?? 0
  const deltaY = finiteNumber(candidate.deltaY) ?? 0
  if (deltaX === 0 && deltaY === 0) {
    throw new Error('scroll expects non-zero deltaX or deltaY.')
  }
  return {
    ...(x === null ? {} : { x }),
    ...(y === null ? {} : { y }),
    deltaX,
    deltaY,
  }
}

export function parseBrowserRunDomNodeInput(input: unknown, method: string): BrowserRunDomNodeInput {
  // `tab.dom_cua.click("css:#save")` — a bare node id string — is what models
  // write; accept it alongside { node_id } / { nodeId }.
  const candidate = input && typeof input === 'object' ? input as Record<string, unknown> : {}
  const nodeId = typeof input === 'string'
    ? input
    : typeof candidate.node_id === 'string'
      ? candidate.node_id
      : typeof candidate.nodeId === 'string'
        ? candidate.nodeId
        : ''
  if (!nodeId.trim()) {
    throw new Error(`${method} expects a node_id from tab.dom_cua.get_visible_dom() (a string such as "css:#save", or { node_id }).`)
  }
  return { nodeId: nodeId.trim() }
}

export function parseBrowserRunDomScrollInput(input: unknown): BrowserRunDomScrollInput {
  const candidate = input && typeof input === 'object' ? input as Record<string, unknown> : {}
  const base = parseBrowserRunScrollInput(input)
  const nodeId = typeof candidate.node_id === 'string'
    ? candidate.node_id
    : typeof candidate.nodeId === 'string'
      ? candidate.nodeId
      : undefined
  return {
    ...base,
    ...(nodeId?.trim() ? { nodeId: nodeId.trim() } : {}),
  }
}

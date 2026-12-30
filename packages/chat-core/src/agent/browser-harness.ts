import type { ToolItem } from './output-types'
import type { BrowserToolInfo, BrowserToolTargetInfo } from './types'
import { truncateLabel } from './truncate-label'

export type { BrowserToolTargetInfo } from './types'

export const BROWSER_HARNESS_ACTIVE_TOOL_NAMES = [
  'browser_observe',
  'browser_navigate',
  'browser_tabs',
  'browser_claim_tab',
  'browser_run',
  'browser_save_skill',
  'computer_use',
  'figma_copy_svg',
] as const

export const BROWSER_HARNESS_LEGACY_TOOL_NAMES = [
  'done',
  'browser_state',
  'browser_screenshot',
  'browser_visible_dom',
  'browser_click',
  'browser_double_click',
  'browser_copy',
  'browser_paste',
  'browser_move',
  'browser_drag',
  'browser_type',
  'browser_keypress',
  'browser_scroll',
  'browser_clipboard_read_text',
  'browser_clipboard_write_text',
  'browser_clipboard_read',
  'browser_clipboard_write',
  'browser_dom_click',
  'browser_dom_double_click',
  'browser_dom_scroll',
  'browser_dom_keypress',
  'browser_dom_type',
  'browser_wait',
] as const

export const BROWSER_HARNESS_TOOL_NAMES = [
  ...BROWSER_HARNESS_ACTIVE_TOOL_NAMES,
  ...BROWSER_HARNESS_LEGACY_TOOL_NAMES,
] as const

export type BrowserHarnessActiveToolName = typeof BROWSER_HARNESS_ACTIVE_TOOL_NAMES[number]
export type BrowserHarnessLegacyToolName = typeof BROWSER_HARNESS_LEGACY_TOOL_NAMES[number]
export type BrowserHarnessToolName = typeof BROWSER_HARNESS_TOOL_NAMES[number]

export type BrowserHarnessToolLayer = 'native' | 'workbench' | 'task' | 'legacy'

export type BrowserHarnessToolMetadata = {
  name: BrowserHarnessToolName
  layer: BrowserHarnessToolLayer
  active: boolean
  noun: string
  runningTitle: string
  completedTitle: string
  failedTitle: string
  displayName: string
}

const TOOL_METADATA: Record<BrowserHarnessToolName, BrowserHarnessToolMetadata> = {
  browser_observe: {
    name: 'browser_observe',
    layer: 'native',
    active: true,
    noun: 'browser observation',
    runningTitle: 'Observing browser',
    completedTitle: 'Observed browser',
    failedTitle: 'Browser observation failed',
    displayName: 'Browser observe',
  },
  browser_navigate: {
    name: 'browser_navigate',
    layer: 'native',
    active: true,
    noun: 'browser navigation',
    runningTitle: 'Navigating browser',
    completedTitle: 'Navigated browser',
    failedTitle: 'Browser navigation failed',
    displayName: 'Browser navigate',
  },
  browser_tabs: {
    name: 'browser_tabs',
    layer: 'native',
    active: true,
    noun: 'browser tabs',
    runningTitle: 'Listing browser tabs',
    completedTitle: 'Listed browser tabs',
    failedTitle: 'Browser tabs failed',
    displayName: 'Browser tabs',
  },
  browser_claim_tab: {
    name: 'browser_claim_tab',
    layer: 'native',
    active: true,
    noun: 'browser tab claim',
    runningTitle: 'Claiming browser tab',
    completedTitle: 'Claimed browser tab',
    failedTitle: 'Browser tab claim failed',
    displayName: 'Browser claim tab',
  },
  browser_run: {
    name: 'browser_run',
    layer: 'workbench',
    active: true,
    noun: 'browser',
    runningTitle: 'Using the browser',
    completedTitle: 'Used the browser',
    failedTitle: 'Browser action failed',
    displayName: 'Browser',
  },
  browser_save_skill: {
    name: 'browser_save_skill',
    layer: 'workbench',
    active: true,
    noun: 'browser skill',
    runningTitle: 'Saving browser skill',
    completedTitle: 'Saved browser skill',
    failedTitle: 'Browser skill save failed',
    displayName: 'Save browser skill',
  },
  computer_use: {
    name: 'computer_use',
    layer: 'workbench',
    active: true,
    noun: 'computer',
    runningTitle: 'Using the computer',
    completedTitle: 'Used the computer',
    failedTitle: 'Computer action failed',
    displayName: 'Computer use',
  },
  figma_copy_svg: {
    name: 'figma_copy_svg',
    layer: 'native',
    active: true,
    noun: 'Figma SVG export',
    runningTitle: 'Exporting Figma SVG',
    completedTitle: 'Exported Figma SVG',
    failedTitle: 'Figma SVG export failed',
    displayName: 'Figma copy SVG',
  },
  done: {
    name: 'done',
    layer: 'task',
    active: false,
    noun: 'browser task',
    runningTitle: 'Completing browser task',
    completedTitle: 'Completed browser task',
    failedTitle: 'Browser task failed',
    displayName: 'Done',
  },
  browser_state: legacy('browser_state', 'browser state', 'Checking browser state'),
  browser_screenshot: legacy('browser_screenshot', 'browser screenshot', 'Taking browser screenshot'),
  browser_visible_dom: legacy('browser_visible_dom', 'visible browser DOM', 'Reading visible browser DOM'),
  browser_click: legacy('browser_click', 'browser click', 'Clicking browser'),
  browser_double_click: legacy('browser_double_click', 'browser double click', 'Double-clicking browser'),
  browser_copy: legacy('browser_copy', 'browser copy', 'Copying from browser'),
  browser_paste: legacy('browser_paste', 'browser paste', 'Pasting into browser'),
  browser_move: legacy('browser_move', 'browser mouse move', 'Moving browser mouse'),
  browser_drag: legacy('browser_drag', 'browser drag', 'Dragging in browser'),
  browser_type: legacy('browser_type', 'browser typing', 'Typing in browser'),
  browser_keypress: legacy('browser_keypress', 'browser keypress', 'Pressing browser key'),
  browser_scroll: legacy('browser_scroll', 'browser scroll', 'Scrolling browser'),
  browser_clipboard_read_text: legacy('browser_clipboard_read_text', 'browser clipboard read', 'Reading browser clipboard'),
  browser_clipboard_write_text: legacy('browser_clipboard_write_text', 'browser clipboard write', 'Writing browser clipboard'),
  browser_clipboard_read: legacy('browser_clipboard_read', 'browser clipboard read', 'Reading browser clipboard'),
  browser_clipboard_write: legacy('browser_clipboard_write', 'browser clipboard write', 'Writing browser clipboard'),
  browser_dom_click: legacy('browser_dom_click', 'browser DOM click', 'Clicking browser DOM node'),
  browser_dom_double_click: legacy('browser_dom_double_click', 'browser DOM double click', 'Double-clicking browser DOM node'),
  browser_dom_scroll: legacy('browser_dom_scroll', 'browser DOM scroll', 'Scrolling browser DOM node'),
  browser_dom_keypress: legacy('browser_dom_keypress', 'browser DOM keypress', 'Pressing browser DOM key'),
  browser_dom_type: legacy('browser_dom_type', 'browser DOM typing', 'Typing in browser DOM'),
  browser_wait: legacy('browser_wait', 'browser wait', 'Waiting for browser'),
}

function legacy(
  name: BrowserHarnessLegacyToolName,
  noun: string,
  runningTitle: string,
): BrowserHarnessToolMetadata {
  return {
    name,
    layer: 'legacy',
    active: false,
    noun,
    runningTitle,
    completedTitle: runningTitle,
    failedTitle: `${noun} failed`,
    displayName: noun.charAt(0).toUpperCase() + noun.slice(1),
  }
}

export function normalizeBrowserHarnessToolName(toolName: string | undefined): string {
  return (toolName || '').toLowerCase()
}

export function isBrowserHarnessActiveToolName(toolName: string | undefined): toolName is BrowserHarnessActiveToolName {
  return (BROWSER_HARNESS_ACTIVE_TOOL_NAMES as readonly string[]).includes(normalizeBrowserHarnessToolName(toolName))
}

export function isBrowserHarnessToolName(toolName: string | undefined): toolName is BrowserHarnessToolName {
  return (BROWSER_HARNESS_TOOL_NAMES as readonly string[]).includes(normalizeBrowserHarnessToolName(toolName))
}

const COMPUTER_USE_MCP_SERVER_IDS = new Set([
  'computer-use',
  'cua_repl',
  'unified-computer-use',
])

export function isComputerUseToolItem(
  tool: Pick<ToolItem, 'toolName' | 'tool'>,
): boolean {
  if (normalizeBrowserHarnessToolName(tool.toolName) === 'computer_use') return true
  const serverId = tool.tool?.mcp?.serverId?.trim().toLowerCase()
  return Boolean(serverId && COMPUTER_USE_MCP_SERVER_IDS.has(serverId))
}

export function getBrowserHarnessPresentationToolName(
  tool: Pick<ToolItem, 'toolName' | 'tool'>,
): BrowserHarnessToolName | undefined {
  const toolName = normalizeBrowserHarnessToolName(tool.toolName)
  if (isBrowserHarnessToolName(toolName)) return toolName
  return isComputerUseToolItem(tool) ? 'computer_use' : undefined
}

export function getBrowserHarnessToolMetadata(toolName: string | undefined): BrowserHarnessToolMetadata | undefined {
  const normalized = normalizeBrowserHarnessToolName(toolName)
  return isBrowserHarnessToolName(normalized) ? TOOL_METADATA[normalized] : undefined
}

export function getBrowserHarnessToolLabel(toolName: string | undefined): string {
  return getBrowserHarnessToolMetadata(toolName)?.runningTitle || toolName || 'Browser harness'
}

// Registration/display name for a browser-harness tool. This is the single
// source of truth for the tool's display label across the app — the main-process
// tool definitions (browser-tools.ts) derive their ToolDefinition.label from it.
export function getBrowserHarnessDisplayName(toolName: string | undefined): string {
  return getBrowserHarnessToolMetadata(toolName)?.displayName || toolName || 'Browser'
}

export function getBrowserHarnessDetailLabel(toolName: string | undefined, fallbackLabel = 'browser harness'): string {
  return getBrowserHarnessToolMetadata(toolName)?.noun || fallbackLabel
}

export function getBrowserHarnessTranscriptTitle(
  toolName: string | undefined,
  status: ToolItem['status'] | undefined,
  payload?: unknown,
): string {
  const metadata = getBrowserHarnessToolMetadata(toolName)
  if (!metadata) return toolName || 'Browser harness'
  const targetLabel = getBrowserHarnessTargetLabel(toolName, payload)
  const normalized = normalizeBrowserHarnessToolName(toolName)
  const active = status === 'started' || status === 'streaming'

  if (normalized === 'browser_run' || normalized === 'computer_use') {
    const modelTitle = browserRunTitleFromPayload(payload)
    if (modelTitle) return modelTitle
  }

  if (targetLabel && (normalized === 'browser_run' || normalized === 'computer_use')) {
    if (active) return `Interacting with ${targetLabel}`
    if (status === 'cancelled') {
      return normalized === 'computer_use'
        ? `Computer action failed in ${targetLabel}`
        : `Browser action failed on ${targetLabel}`
    }
    return `Interacted with ${targetLabel}`
  }

  if (targetLabel && normalized === 'browser_navigate') {
    if (active) return `Navigating to ${targetLabel}`
    if (status === 'cancelled') return `Browser navigation failed to ${targetLabel}`
    return `Navigated to ${targetLabel}`
  }

  if (targetLabel && normalized === 'browser_observe') {
    if (active) return `Observing ${targetLabel}`
    if (status === 'cancelled') return `Browser observation failed on ${targetLabel}`
    return `Observed ${targetLabel}`
  }

  if (targetLabel && normalized === 'browser_claim_tab') {
    if (active) return `Claiming ${targetLabel}`
    if (status === 'cancelled') return `Browser tab claim failed for ${targetLabel}`
    return `Claimed ${targetLabel}`
  }

  if (active) return metadata.runningTitle
  if (status === 'cancelled') return metadata.failedTitle
  return metadata.completedTitle
}

function browserRunTitleFromPayload(payload: unknown): string {
  const record = pickRecord(payload)
  const args = pickRecord(record?.args)
  const title = stringValue(args?.title).replace(/\s+/g, ' ').trim()
  if (!title) return ''
  return truncateLabel(title, 80, '…')
}

export function getBrowserHarnessToolInfo(
  toolName: string | undefined,
  args?: Record<string, unknown>,
  result?: unknown,
): BrowserToolInfo | undefined {
  if (!isBrowserHarnessToolName(toolName)) return undefined
  const action = browserHarnessAction(toolName)
  const target = getBrowserHarnessTarget(toolName, args, result)
  if (!action && !target) return undefined
  return {
    ...(action ? { action } : {}),
    ...(target ? { target } : {}),
  }
}

export function getBrowserHarnessTarget(
  toolName: string | undefined,
  args?: Record<string, unknown>,
  result?: unknown,
): BrowserToolTargetInfo | undefined {
  const resultTarget = targetFromResult(result)
  const argsTarget = targetFromArgs(toolName, args, !resultTarget)
  if (!argsTarget) return resultTarget
  if (!resultTarget) return argsTarget
  return targetFromRecords([
    argsTarget as Record<string, unknown>,
    resultTarget as Record<string, unknown>,
  ])
}

export function getBrowserHarnessTargetFromPayload(
  toolName: string | undefined,
  payload?: unknown,
): BrowserToolTargetInfo | undefined {
  const record = pickRecord(payload)
  const args = pickRecord(record?.args) ?? undefined
  return getBrowserHarnessTarget(toolName, args, record?.result)
}

export function getBrowserHarnessTargetLabel(
  toolName: string | undefined,
  payload?: unknown,
): string {
  const target = getBrowserHarnessTargetFromPayload(toolName, payload)
  return target?.label || target?.host || target?.title || ''
}

function browserHarnessAction(toolName: string | undefined): string | undefined {
  switch (normalizeBrowserHarnessToolName(toolName)) {
    case 'browser_run':
    case 'computer_use':
      return 'interact'
    case 'browser_navigate':
      return 'navigate'
    case 'browser_observe':
    case 'browser_screenshot':
    case 'browser_visible_dom':
      return 'observe'
    case 'browser_tabs':
      return 'list_tabs'
    case 'browser_claim_tab':
      return 'claim_tab'
    case 'browser_save_skill':
      return 'save_skill'
    case 'done':
      return 'complete_task'
    default:
      return undefined
  }
}

function targetFromArgs(
  toolName: string | undefined,
  args?: Record<string, unknown>,
  allowLegacyComputerUseCode = true,
): BrowserToolTargetInfo | undefined {
  if (!args) return undefined
  const explicitTarget = targetFromRecord(pickRecord(args.browserTarget) ?? pickRecord(args.target))
  if (explicitTarget) return explicitTarget

  const normalized = normalizeBrowserHarnessToolName(toolName)
  const url = typeof args.url === 'string' ? args.url : undefined
  if (normalized === 'browser_claim_tab') {
    const target = targetFromRecord({
      tabId: args.tabId,
      browserTabId: args.browserTabId,
      targetId: args.targetId,
      url,
    })
    if (target) return target
  }
  if (normalized === 'browser_navigate' && url) {
    return targetFromUrl(url)
  }
  if (normalized === 'computer_use') {
    return computerUseTargetFromArgs(args, allowLegacyComputerUseCode)
  }
  return undefined
}

function computerUseTargetFromArgs(
  args: Record<string, unknown>,
  allowLegacyCode: boolean,
): BrowserToolTargetInfo | undefined {
  const explicitTarget = applicationTargetFromArgs(args)
  if (explicitTarget) return explicitTarget
  if (!allowLegacyCode) return undefined

  const code = stringValue(args.code)
  const appName = stringArgumentForCuaCall(code, 'getApp')
  if (appName) return targetFromRecord({ applicationName: appName, label: appName })

  const browserName = stringArgumentForCuaCall(code, 'createBrowserTab')
  if (!browserName) return undefined
  switch (browserName.toLowerCase()) {
    case 'chrome':
      return targetFromRecord({ applicationId: 'com.google.Chrome', applicationName: 'Google Chrome', label: 'Google Chrome' })
    case 'edge':
      return targetFromRecord({ applicationId: 'com.microsoft.edgemac', applicationName: 'Microsoft Edge', label: 'Microsoft Edge' })
    case 'iab':
      return targetFromRecord({ applicationId: 'com.inspector.radiusbrowser', applicationName: 'Radius', label: 'Radius' })
    default:
      return targetFromRecord({ applicationName: browserName, label: browserName })
  }
}

const MAX_LEGACY_COMPUTER_USE_CODE_LENGTH = 64 * 1024
const MAX_LEGACY_COMPUTER_USE_STRING_LENGTH = 4 * 1024

function applicationTargetFromArgs(
  args: Record<string, unknown>,
  depth = 0,
): BrowserToolTargetInfo | undefined {
  if (depth > 3) return undefined
  const applicationId = [
    args.applicationId,
    args.appId,
    args.app_id,
    args.bundleId,
    args.bundle_id,
    args.bundleIdentifier,
    args.bundle_identifier,
  ].map(stringValue).find(Boolean) || ''
  const applicationName = [
    args.applicationName,
    args.appName,
    args.app_name,
    args.app,
    args.displayName,
    args.display_name,
    args.targetAppName,
    args.target_app_name,
  ].map(stringValue).find(Boolean) || ''
  if (applicationId || applicationName) {
    return targetFromRecord({
      applicationId,
      applicationName,
      label: applicationName || applicationId,
    })
  }
  for (const key of ['application', 'targetApp', 'target_app']) {
    const nested = pickRecord(args[key])
    const target = nested ? applicationTargetFromArgs(nested, depth + 1) : undefined
    if (target) return target
  }
  return undefined
}

function isJavaScriptIdentifierCharacter(char: string | undefined): boolean {
  if (!char) return false
  const code = char.charCodeAt(0)
  return (code >= 48 && code <= 57)
    || (code >= 65 && code <= 90)
    || (code >= 97 && code <= 122)
    || char === '_'
    || char === '$'
}

function stringArgumentForCuaCall(code: string, method: string): string {
  if (!code || code.length > MAX_LEGACY_COMPUTER_USE_CODE_LENGTH) return ''
  const callee = `cua.${method}`
  let searchFrom = 0
  while (searchFrom < code.length) {
    const start = code.indexOf(callee, searchFrom)
    if (start < 0) return ''
    searchFrom = start + callee.length
    if (isJavaScriptIdentifierCharacter(code[start - 1])) continue

    let index = searchFrom
    while (index < code.length && /\s/.test(code[index])) index += 1
    if (code[index] !== '(') continue
    index += 1
    while (index < code.length && /\s/.test(code[index])) index += 1
    const quote = code[index]
    if (quote !== "'" && quote !== '"' && quote !== '`') continue

    let rawValue = ''
    index += 1
    while (index < code.length && rawValue.length <= MAX_LEGACY_COMPUTER_USE_STRING_LENGTH) {
      const char = code[index]
      if (char === quote) return decodeJavaScriptStringLiteral(rawValue)
      if (char === '\\') {
        if (index + 1 >= code.length) return ''
        rawValue += char + code[index + 1]
        index += 2
        continue
      }
      rawValue += char
      index += 1
    }
    if (rawValue.length > MAX_LEGACY_COMPUTER_USE_STRING_LENGTH) return ''
  }
  return ''
}

function decodeJavaScriptStringLiteral(value: string): string {
  return value.replace(/\\([\\'"`bfnrt])/g, (_match, escaped: string) => {
    switch (escaped) {
      case 'b': return '\b'
      case 'f': return '\f'
      case 'n': return '\n'
      case 'r': return '\r'
      case 't': return '\t'
      default: return escaped
    }
  }).trim()
}

function targetFromResult(result: unknown): BrowserToolTargetInfo | undefined {
  const semanticTarget = targetFromCodexToolSurface(result)
  if (semanticTarget) return semanticTarget
  const details = extractBrowserHarnessDetails(result)
  if (!details) return undefined

  const observation = pickRecord(details.observation)
  const directTarget = targetFromRecords([
    pickRecord(details.claimed),
    pickRecord(details.currentBrowserTab),
    pickRecord(details.tab),
    pickRecord(details.target),
    observation,
    pickRecord(observation?.tab),
    pickRecord(observation?.dom),
    pickRecord(details.dom),
  ])
  if (directTarget) return directTarget

  const opened = Array.isArray(details.opened) ? details.opened : undefined
  const firstOpened = targetFromRecord(pickRecord(opened?.[0]))
  if (firstOpened) return firstOpened

  const targetDelta = pickRecord(details.targetDelta)
  const changed = Array.isArray(targetDelta?.changed) ? targetDelta.changed : undefined
  const firstChanged = targetFromRecord(pickRecord(changed?.[0]))
  if (firstChanged) return firstChanged
  return undefined
}

function targetFromCodexToolSurface(result: unknown): BrowserToolTargetInfo | undefined {
  const record = pickRecord(result)
  const candidates = [record, pickRecord(record?.success)]
  for (const candidate of candidates) {
    const meta = pickRecord(candidate?._meta)
    const surface = pickRecord(meta?.['codex/toolSurface'])
    if (surface?.kind === 'computerUse') {
      const app = pickRecord(surface.app)
      const target = targetFromRecord({
        applicationId: app?.appId,
        applicationName: app?.displayName,
        label: app?.displayName ?? app?.appId,
      })
      if (target) return target
    }
    if (surface?.kind === 'browserUse') {
      const screenshot = pickRecord(surface.screenshot)
      const target = targetFromRecord({ url: screenshot?.pageUrl })
      if (target) return target
    }
    const browserUse = pickRecord(meta?.browser_use)
    const target = targetFromRecord({ url: browserUse?.url })
    if (target) return target
  }
  return undefined
}

const BROWSER_TARGET_RECORD_KEYS = [
  'tabId',
  'id',
  'webContentsId',
  'targetId',
  'browserTabId',
  'applicationId',
  'applicationName',
  'url',
  'title',
  'favicon',
  'host',
  'label',
] as const

function targetFromRecords(
  records: Array<Record<string, unknown> | null>,
): BrowserToolTargetInfo | undefined {
  const merged: Record<string, unknown> = {}
  for (const record of records) {
    if (!record) continue
    for (const key of BROWSER_TARGET_RECORD_KEYS) {
      const value = record[key]
      if (value === undefined || value === '') continue
      merged[key] = value
    }
  }
  return targetFromRecord(merged)
}

function targetFromRecord(record: Record<string, unknown> | null): BrowserToolTargetInfo | undefined {
  if (!record) return undefined
  const tabId = stringValue(record.tabId)
  const id = numberValue(record.id)
  const webContentsId = numberValue(record.webContentsId)
  const targetId = stringValue(record.targetId)
  const browserTabId = browserTabIdValue(record.browserTabId)
  const applicationId = stringValue(record.applicationId)
  const applicationName = stringValue(record.applicationName)
  const url = stringValue(record.url)
  const title = stringValue(record.title)
  const favicon = stringValue(record.favicon)
  const host = stringValue(record.host) || hostFromUrl(url)
  const label = stringValue(record.label) || targetLabelFromUrl(url, title, host)
  if (!tabId && id === undefined && webContentsId === undefined && !targetId && browserTabId === undefined && !applicationId && !applicationName && !url && !title && !host && !label) {
    return undefined
  }
  return {
    ...(tabId ? { tabId } : {}),
    ...(id !== undefined ? { id } : {}),
    ...(webContentsId !== undefined ? { webContentsId } : {}),
    ...(targetId ? { targetId } : {}),
    ...(browserTabId !== undefined ? { browserTabId } : {}),
    ...(applicationId ? { applicationId } : {}),
    ...(applicationName ? { applicationName } : {}),
    ...(url ? { url } : {}),
    ...(title ? { title } : {}),
    ...(favicon ? { favicon } : {}),
    ...(host ? { host } : {}),
    ...(label ? { label } : {}),
  }
}

function targetFromUrl(url: string): BrowserToolTargetInfo | undefined {
  const host = hostFromUrl(url)
  const label = targetLabelFromUrl(url, '', host) || url
  return {
    url,
    ...(host ? { host } : {}),
    label,
  }
}

function targetLabelFromUrl(url: string, title: string, host: string): string {
  if (title && shouldPreferTitleForTargetUrl(url)) return title
  return host || title
}

function shouldPreferTitleForTargetUrl(rawUrl: string): boolean {
  if (!rawUrl) return false
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol !== 'http:' && parsed.protocol !== 'https:'
  } catch {
    return false
  }
}

function hostFromUrl(rawUrl: string): string {
  if (!rawUrl) return ''
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.hostname.replace(/^www\./i, '')
    }
    if (parsed.hostname) return parsed.hostname
    if (parsed.protocol === 'about:') return rawUrl
  } catch {
    return ''
  }
  return ''
}

export function redactBrowserHarnessValue(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(redactBrowserHarnessValue)
  const record = value as Record<string, unknown>
  const output: Record<string, unknown> = {}
  const mimeType = typeof record.mimeType === 'string'
    ? record.mimeType
    : typeof record.mime_type === 'string'
      ? record.mime_type
      : ''
  for (const [key, current] of Object.entries(record)) {
    if (key === 'base64' && typeof current === 'string') {
      output.base64 = '[base64 data omitted]'
      continue
    }
    if (key === 'text' && typeof current === 'string' && mimeType) {
      output.text = `[clipboard text omitted ${current.length} chars]`
      continue
    }
    if (key === 'text' && typeof current === 'string' && typeof record.charCount === 'number' && !('url' in record) && !('title' in record)) {
      output.text = `[clipboard text omitted ${current.length} chars]`
      continue
    }
    if (record.type === 'image' && key === 'data' && typeof current === 'string') {
      output.data = '[image data omitted]'
      continue
    }
    if (key === 'image' && current && typeof current === 'object' && !Array.isArray(current)) {
      const image = current as Record<string, unknown>
      output.image = {
        mimeType: typeof image.mimeType === 'string' ? image.mimeType : 'image',
        data: typeof image.data === 'string' ? '[image data omitted]' : undefined,
      }
      continue
    }
    if (key === 'data' && typeof current === 'string' && current.length > 512) {
      output.data = '[data omitted]'
      continue
    }
    output[key] = redactBrowserHarnessValue(current)
  }
  return output
}

export function redactBrowserHarnessArgs(toolName: string | undefined, args: Record<string, unknown>): Record<string, unknown> {
  const lower = normalizeBrowserHarnessToolName(toolName)
  if (lower === 'browser_clipboard_write') return redactBrowserHarnessValue(args) as Record<string, unknown>
  if (lower !== 'browser_type' && lower !== 'browser_clipboard_write_text' && lower !== 'browser_dom_type') return args
  const text = typeof args.text === 'string' ? args.text : ''
  if (text.startsWith('[redacted')) return args
  return {
    ...args,
    text: text ? `[redacted ${text.length} chars]` : '[redacted]',
  }
}

export function stringifyBrowserHarnessJson(value: unknown, maxStringLength = 20_000, maxTotalLength = 120_000): string {
  const seen = new WeakSet<object>()
  let json: string
  try {
    json = JSON.stringify(value, (_key, current) => {
      if (typeof current === 'bigint') return `${current.toString()}n`
      if (typeof current === 'string' && current.length > maxStringLength) {
        return `${current.slice(0, maxStringLength)}\n... truncated ${current.length - maxStringLength} chars`
      }
      if (current && typeof current === 'object') {
        if (seen.has(current)) return '[Circular]'
        seen.add(current)
      }
      return current
    }, 2)
  } catch {
    json = String(value ?? '')
  }

  if (json.length > maxTotalLength) {
    return `${json.slice(0, maxTotalLength)}\n... truncated ${json.length - maxTotalLength} chars`
  }
  return json
}

export type BrowserHarnessPayloadView = {
  toolName: string
  code?: string
  visibleJson: string
  copyText: string
  hasError: boolean
  summary: string[]
}

export function buildBrowserHarnessPayloadView(item: Pick<ToolItem, 'toolName' | 'status' | 'callId' | 'payload'>): BrowserHarnessPayloadView {
  const payload = isRecord(item.payload) ? item.payload : {}
  const args = isRecord(payload.args) ? payload.args : {}
  const result = payload.result
  const resultRecord = isRecord(result) ? result : {}
  const code = typeof args.code === 'string' ? args.code : undefined
  const redactedArgs = redactBrowserHarnessArgs(item.toolName, args)
  const displayArgs = code
    ? { ...redactedArgs, code: `[shown in JavaScript block: ${code.length} chars]` }
    : redactedArgs
  const visibleResult = redactBrowserHarnessValue(result)
  const visiblePayload = {
    toolName: item.toolName,
    status: item.status,
    callId: item.callId,
    args: displayArgs,
    ...(result !== undefined ? { result: visibleResult } : {}),
    ...(typeof payload.streamingOutput === 'string' ? { streamingOutput: payload.streamingOutput } : {}),
  }
  const copyPayload = {
    toolName: item.toolName,
    status: item.status,
    callId: item.callId,
    args: code ? { ...redactedArgs, code } : redactedArgs,
    ...(result !== undefined ? { result: visibleResult } : {}),
    ...(typeof payload.streamingOutput === 'string' ? { streamingOutput: payload.streamingOutput } : {}),
  }

  return {
    toolName: item.toolName || 'browser_harness',
    code,
    visibleJson: stringifyBrowserHarnessJson(visiblePayload),
    copyText: stringifyBrowserHarnessJson(copyPayload, 100_000, 250_000),
    hasError: 'error' in resultRecord || item.status === 'cancelled',
    summary: summarizeBrowserHarnessResult(result),
  }
}

function summarizeBrowserHarnessResult(result: unknown): string[] {
  const details = extractBrowserHarnessDetails(result)
  if (!details) return []

  const lines: string[] = []
  const tab = pickRecord(details.tab) || pickRecord(details.target) || pickRecord(details.claimed)
  const title = stringValue(tab?.title)
  const url = stringValue(tab?.url)
  if (title || url) lines.push([title, url].filter(Boolean).join(' - '))

  const observation = pickRecord(details.observation)
  const dom = pickRecord(observation?.dom) || pickRecord(details.dom)
  const observationTitle = stringValue(dom?.title)
  const observationUrl = stringValue(dom?.url)
  if (!lines.length && (observationTitle || observationUrl)) {
    lines.push([observationTitle, observationUrl].filter(Boolean).join(' - '))
  }

  const controls = Array.isArray(observation?.controls) ? observation.controls.length : undefined
  const dialogs = Array.isArray(observation?.dialogs) ? observation.dialogs.length : undefined
  const popovers = Array.isArray(observation?.popovers) ? observation.popovers.length : undefined
  const observationParts = [
    typeof controls === 'number' ? `${controls} controls` : null,
    typeof dialogs === 'number' && dialogs > 0 ? `${dialogs} dialogs` : null,
    typeof popovers === 'number' && popovers > 0 ? `${popovers} popovers` : null,
  ].filter(Boolean)
  if (observationParts.length) lines.push(observationParts.join(', '))

  const targetDelta = pickRecord(details.targetDelta)
  const opened = Array.isArray(targetDelta?.opened) ? targetDelta.opened.length : 0
  const closed = Array.isArray(targetDelta?.closed) ? targetDelta.closed.length : 0
  const changed = Array.isArray(targetDelta?.changed) ? targetDelta.changed.length : 0
  const deltaParts = [
    opened ? `${opened} opened` : null,
    closed ? `${closed} closed` : null,
    changed ? `${changed} changed` : null,
  ].filter(Boolean)
  if (deltaParts.length) lines.push(`Targets: ${deltaParts.join(', ')}`)

  const screenshot = pickRecord(details.screenshot)
  const width = numberValue(screenshot?.width ?? details.width)
  const height = numberValue(screenshot?.height ?? details.height)
  const bytes = numberValue(screenshot?.dataBytes ?? details.dataBytes)
  const mimeType = stringValue(screenshot?.mimeType ?? details.mimeType)
  if (width && height) {
    lines.push(`Screenshot: ${width}x${height}${mimeType ? ` ${mimeType}` : ''}${bytes ? `, ${bytes} bytes` : ''}`)
  }

  const visibleDom = pickRecord(details.visibleDom) || pickRecord(details)
  const nodes = Array.isArray(visibleDom?.nodes) ? visibleDom.nodes.length : undefined
  if (typeof nodes === 'number') lines.push(`Visible DOM: ${nodes} nodes`)

  return lines.slice(0, 5)
}

function extractBrowserHarnessDetails(result: unknown): Record<string, unknown> | null {
  const record = pickRecord(result)
  if (!record) return null
  const success = pickRecord(record.success)
  const details = pickRecord(success?.details)
  if (details) return details
  return pickRecord(record.details) || success || record
}

function pickRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function browserTabIdValue(value: unknown): string | null | undefined {
  if (value === null) return null
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  const id = stringValue(value)
  return id || undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

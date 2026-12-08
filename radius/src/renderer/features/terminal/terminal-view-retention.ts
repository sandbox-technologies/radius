import { FitAddon, Terminal, type IDisposable } from '@inspector/ghostty-terminal'
import { requireTerminalEngine } from './terminal-engine'
import { attachTerminalExperience, terminalFontSize } from './terminal-experience'
import { createTerminalRuntimeId } from './terminal-runtime-id'
import { subscribeTerminalTheme } from './terminal-theme'

import type { BrowserShellTerminalSnapshot } from '@shared/terminal/contracts'

import { createTerminalPresentationOptions, getGhosttyTheme, type TerminalDocumentTheme } from './terminal-presentation'
export type { TerminalDocumentTheme } from './terminal-presentation'
import type { TerminalSize } from './terminal-types'

/**
 * Module-level registry of live Ghostty views, keyed by
 * `<sessionKey>::<retentionScope>`. The browser shell renders only the
 * active tab's React tree, so terminal surfaces unmount on every tab
 * switch — retaining the Ghostty instance and its DOM host here (VS Code
 * style: detach, don't dispose) preserves scrollback, scroll position,
 * and selection across remounts, and keeps streaming pty data into the
 * buffer while the surface is hidden.
 *
 * Explicit terminal-tab or owning browser-tab closure releases this view.
 * Main's shared lease count decides whether the PTY also ends (see
 * `terminal-session-lifecycle`).
 */
export interface RetainedTerminalView {
  ownerId: string
  retainKey: string
  acceptResponses: boolean
  /** User input arriving during asynchronous PTY startup; never protocol replies. */
  pendingInput: string
  inputReady: boolean
  terminal: Terminal
  fitAddon: FitAddon
  /** Detachable DOM node Ghostty renders into; reparented on each mount. */
  host: HTMLDivElement
  screen: HTMLDivElement
  disposeExperience: (() => void) | null
  disposeTheme: (() => void) | null
  requestLayout: (() => void) | null
  /** Whether `terminal.open(host)` ran (deferred to the first connected mount). */
  opened: boolean
  inputDisposable: IDisposable
  responseDisposable: IDisposable
  pressureDisposable: IDisposable
  /** Observer of the currently mounted container; null while detached. */
  resizeObserver: ResizeObserver | null
  resizeFrame: number | null
  offData: (() => void) | null
  offState: (() => void) | null
  startedSessionKey: string | null
  startToken: symbol | null
  /** A pristine newly opened emulator does not need a reset before its first PTY. */
  hasStarted: boolean
  snapshot: BrowserShellTerminalSnapshot | null
  lastSize: TerminalSize | null
  /** Set by the currently mounted surface; cleared on detach. */
  onSnapshotChanged: ((snapshot: BrowserShellTerminalSnapshot | null) => void) | null
}

const retainedViews = new Map<string, RetainedTerminalView>()

export function setRetainedTerminalTheme(documentTheme: TerminalDocumentTheme): void {
  const theme = getGhosttyTheme(documentTheme)
  for (const view of retainedViews.values()) {
    view.terminal.options.theme = theme
  }
}

export function buildTerminalViewRetainKey(
  sessionKey: string,
  retentionScope: string,
): string {
  return `${sessionKey}::${retentionScope}`
}

function createGhosttyTerminal(documentTheme: TerminalDocumentTheme): Terminal {
  return new Terminal({
    ghostty: requireTerminalEngine().ghostty,
    ...createTerminalPresentationOptions(documentTheme, terminalFontSize()),
  })
}

export function writeToRetainedTerminalSession(
  view: RetainedTerminalView,
  data: string,
  response = false,
): void {
  const terminalId = view.snapshot?.id
  if (response && !view.acceptResponses) return
  if (!terminalId || !view.inputReady) {
    if (!response && view.startToken) {
      if (view.pendingInput.length + data.length > 1_048_576) {
        view.terminal.writeln('\r\nTerminal input could not be queued: shell startup buffer is full.')
      } else {
        view.pendingInput += data
      }
    }
    return
  }
  void window.browserShell.terminal.write({ terminalId, data, ownerId: view.ownerId, response }).then((result) => {
    if (!result.success && isRetainedTerminalSession(view, terminalId)) view.terminal.writeln(`\r\n${result.error}`)
  }).catch((err) => {
    console.warn('[terminal] write failed', err)
  })
}

export function flushRetainedTerminalInput(view: RetainedTerminalView): void {
  const pending = view.pendingInput
  view.pendingInput = ''
  view.inputReady = true
  if (pending) writeToRetainedTerminalSession(view, pending)
}

export function getRetainedTerminalView(retainKey: string): RetainedTerminalView | null {
  return retainedViews.get(retainKey) ?? null
}

/** A retained emulator may outlive its PTY; replies must match both lifetimes. */
export function isRetainedTerminalSession(view: RetainedTerminalView, terminalId: string): boolean {
  return getRetainedTerminalView(view.retainKey) === view && view.snapshot?.id === terminalId
}

/**
 * Record the latest session snapshot on the view and notify the
 * currently mounted surface (if any). Detached views keep absorbing
 * snapshot updates so a remount resumes from current state.
 */
export function applyRetainedViewSnapshot(
  view: RetainedTerminalView,
  next: BrowserShellTerminalSnapshot | null,
): void {
  view.snapshot = next
  // A PTY has one grid even when several views are visible. Reflow every
  // emulator to that authoritative grid; a smaller non-controlling host clips
  // it until focused, rather than interpreting cursor-addressed output at a
  // different width. lastSize still records this view's desired fitted size.
  // cols/rows describe the parsed grid, not a resize still queued behind output.
  // Always enqueue the authoritative target; Terminal deduplicates at execution.
  if (next && view.opened) {
    view.terminal.resize(next.cols, next.rows)
  }
  view.host.dataset.terminalColumns = String(view.terminal.cols)
  view.host.dataset.terminalRows = String(view.terminal.rows)
  view.host.dataset.terminalSessionState = next?.state ?? 'starting'
  if (next?.id) view.host.dataset.terminalSessionId = next.id
  else delete view.host.dataset.terminalSessionId
  view.onSnapshotChanged?.(next)
}

export function acquireRetainedTerminalView(
  retainKey: string,
  documentTheme: TerminalDocumentTheme = 'light',
): RetainedTerminalView {
  const existing = retainedViews.get(retainKey)
  if (existing) return existing

  const terminal = createGhosttyTerminal(documentTheme)
  const fitAddon = new FitAddon()
  terminal.loadAddon(fitAddon)
  const host = document.createElement('div')
  host.className = 'terminal-view-host'
  const { evidence } = requireTerminalEngine()
  host.dataset.terminalEngine = evidence.engine
  host.dataset.terminalEngineRevision = evidence.ghosttyRevision
  host.dataset.terminalEngineSha256 = evidence.sha256
  host.dataset.terminalEngineSelfTest = String(evidence.selfTestPassed)
  host.dataset.terminalRenderer = evidence.renderer
  host.style.width = '100%'
  host.style.height = '100%'
  host.style.display = 'flex'
  host.style.flexDirection = 'column'
  terminal.onResize(({ cols, rows }) => {
    host.dataset.terminalColumns = String(cols)
    host.dataset.terminalRows = String(rows)
  })
  const screen = document.createElement('div')
  screen.className = 'terminal-screen'
  screen.style.cssText = 'position:relative;flex:1;min-height:0;overflow:hidden'
  host.append(screen)

  const view: RetainedTerminalView = {
    ownerId: createTerminalRuntimeId(),
    retainKey,
    acceptResponses: false,
    pendingInput: '',
    inputReady: false,
    terminal,
    fitAddon,
    host,
    screen,
    disposeExperience: null,
    disposeTheme: null,
    requestLayout: null,
    opened: false,
    inputDisposable: terminal.onData((data) => {
      writeToRetainedTerminalSession(view, data)
    }),
    responseDisposable: terminal.onResponse(data => writeToRetainedTerminalSession(view, data, true)),
    pressureDisposable: terminal.onOutputPressure(paused => {
      if (!view.snapshot) return
      void window.browserShell.terminal.setOutputPaused({terminalId:view.snapshot.id,ownerId:view.ownerId,paused})
        .then(result => { if (!result.success) throw new Error(result.error) })
        .catch(error => console.error('[terminal] output flow control failed',error))
    }),
    resizeObserver: null,
    resizeFrame: null,
    offData: null,
    offState: null,
    startedSessionKey: null,
    startToken: null,
    hasStarted: false,
    snapshot: null,
    lastSize: null,
    onSnapshotChanged: null,
  }
  terminal.attachCustomKeyEventHandler((event) => {
    if (event.type !== 'keydown') return true
    if (!event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return true
    if (event.key !== 'Backspace') return true
    event.preventDefault()
    writeToRetainedTerminalSession(view, '\u0015')
    return false
  })
  retainedViews.set(retainKey, view)
  return view
}

export function openRetainedTerminalView(view: RetainedTerminalView, onLayout: () => void): void {
  view.disposeTheme?.()
  view.disposeTheme = subscribeTerminalTheme(view.terminal, view.host)
  if (!view.opened) { view.terminal.open(view.screen); view.opened = true }
  view.requestLayout = onLayout
  view.disposeExperience ??= attachTerminalExperience(view.terminal, view.host, () => view.requestLayout?.())
}

export function disposeRetainedTerminalView(retainKey: string): void {
  const view = retainedViews.get(retainKey)
  if (!view) return
  retainedViews.delete(retainKey)
  view.resizeObserver?.disconnect()
  if (view.resizeFrame !== null) cancelAnimationFrame(view.resizeFrame)
  view.onSnapshotChanged = null
  view.inputDisposable.dispose()
  view.responseDisposable.dispose()
  view.offData?.()
  view.offState?.()
  view.disposeExperience?.()
  view.disposeTheme?.()
  view.terminal.dispose()
  view.pressureDisposable.dispose()
  view.host.remove()
}

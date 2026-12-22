import test from 'node:test'
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

import {
  BROWSER_HARNESS_CURSOR_ACK_CHANNEL,
  BROWSER_HARNESS_CURSOR_HIDE_EVENT,
  BROWSER_HARNESS_CURSOR_MOVE_EVENT,
  BROWSER_HARNESS_CURSOR_NATIVE_HIDE_CHANNEL,
  BROWSER_HARNESS_CURSOR_NATIVE_MOVE_CHANNEL,
} from '../../src/shared/browser-harness/cursor-contracts.ts'

const repoRoot = join(import.meta.dirname, '../../..')

async function source(path: string): Promise<string> {
  return readFile(join(repoRoot, path), 'utf8')
}

/**
 * Reads every .ts file in the user-runtime tree and concatenates them. Used
 * by structural assertions that previously scanned a single 900-line file;
 * after the Phase 4 split the same code lives across multiple modules.
 */
async function sourceUserRuntimeAggregate(): Promise<string> {
  const root = join(repoRoot, 'radius/src/main/features/browser-harness/user-runtime')
  const walk = async (dir: string): Promise<string[]> => {
    const out: string[] = []
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) out.push(...(await walk(full)))
      else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(full)
    }
    return out
  }
  const files = await walk(root)
  const sources = await Promise.all(files.map((file) => readFile(file, 'utf8')))
  return sources.join('\n')
}

async function sourceOperationsAggregate(): Promise<string> {
  const root = join(repoRoot, 'radius/src/main/features/browser-harness/operations')
  const files = await readdir(root, { withFileTypes: true })
  const sources = await Promise.all(
    files
      .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
      .map((entry) => readFile(join(root, entry.name), 'utf8')),
  )
  return sources.join('\n')
}

test('browser harness cursor contracts use the expected IPC channels', () => {
  assert.equal(BROWSER_HARNESS_CURSOR_MOVE_EVENT, 'browser-shell:browser-harness-cursor:move')
  assert.equal(BROWSER_HARNESS_CURSOR_HIDE_EVENT, 'browser-shell:browser-harness-cursor:hide')
  assert.equal(BROWSER_HARNESS_CURSOR_ACK_CHANNEL, 'browser-shell:browser-harness-cursor:ack')
  assert.equal(BROWSER_HARNESS_CURSOR_NATIVE_MOVE_CHANNEL, 'browser-shell:browser-harness-cursor:native-move')
  assert.equal(BROWSER_HARNESS_CURSOR_NATIVE_HIDE_CHANNEL, 'browser-shell:browser-harness-cursor:native-hide')
})

test('browser harness cursor coordinator scopes moves by explicit target id and strict ack identity', async () => {
  const coordinator = await source('radius/src/main/features/browser-harness/cursor/browser-harness-cursor.ts')
  const chatTurnService = await source('radius/src/main/lib/chat/chat-turn-service.ts')

  assert.match(coordinator, /const CURSOR_ACK_TIMEOUT_MS = 800/)
  assert.match(coordinator, /targetWebContentsId\?: number/)
  assert.match(coordinator, /requestedTargetWebContentsId = Number\(input\.targetWebContentsId\)/)
  assert.match(coordinator, /requestId: turn\.requestId/)
  assert.match(coordinator, /turnId: turn\.turnId/)
  assert.match(coordinator, /targetWebContentsId/)
  assert.match(coordinator, /rendererWebContentsId: turn\.webContents\.id/)
  assert.match(coordinator, /pending\.requestId !== ack\.requestId/)
  assert.match(coordinator, /pending\.turnId !== ack\.turnId/)
  assert.match(coordinator, /pending\.targetWebContentsId !== ack\.targetWebContentsId/)
  assert.match(coordinator, /pending\.rendererWebContentsId !== event\.sender\.id/)
  assert.match(coordinator, /makeInvisibleAck\(move, 'ack-timeout'\)/)
  assert.match(coordinator, /bridge\.moveCursor\(promptId, sourceWindow\.getNativeWindowHandle\(\)/)
  // cleanupWindow must skip turns whose webContents was already destroyed (e.g. on app
  // quit) before calling BrowserWindow.fromWebContents, which otherwise throws
  // "Object has been destroyed" as an uncaught exception on shutdown.
  assert.match(
    coordinator,
    /const cleanupWindow = [\s\S]*?if \(turn\.webContents\.isDestroyed\(\)\) continue[\s\S]*?BrowserWindow\.fromWebContents\(turn\.webContents\)/,
  )

  const desktop = await source('radius/src/main/lib/chat/chat-turn-runtime.ts')
  assert.match(chatTurnService, /emitHostEffect\(\{ type: 'started'[\s\S]*browserHarnessContextForTurn\(active\.request, active\.controlLease\)/)
  assert.match(desktop, /adoptBrowserHarnessControlLease\(lease, effect\.provider[,)]/)
  assert.match(desktop, /registerBrowserHarnessCursorTurn\(lease, origin\.sender\)/)
  assert.match(desktop, /unregisterBrowserHarnessCursorTurn\(lease\)/)
  assert.match(coordinator, /function unregisterBrowserHarnessCursorTurn[\s\S]*hideBrowserHarnessCursorForLease\(lease\)/)
})

test('renderer cursor registry only moves the cursor for the mounted contentview matching the target tab', async () => {
  const registry = await source('radius/src/renderer/features/browser-harness/browser-harness-cursor-registry.ts')
  const cellContent = await source('radius/src/renderer/features/shell/components/browser-cell-content.tsx')

  assert.match(registry, /targetsByWebContentsId = new Map<number, CursorTarget>/)
  assert.match(registry, /activeCursorByTargetId = new Map<number, ActiveCursor>/)
  assert.match(registry, /browser-harness-cursor:\$\{turnId\}:\$\{targetWebContentsId\}/)
  assert.match(registry, /discoverMountedTarget\(event\.targetWebContentsId\)/)
  assert.match(registry, /document\.querySelectorAll<ContentViewElement>\('contentview'\)/)
  assert.match(registry, /element\.getWebContentsId\?\.\(\)/)
  assert.match(registry, /boundWebContentsId\(target\.element\) !== expectedId/)
  assert.match(registry, /window\.screenX \+ rect\.left \+ point\.x/)
  assert.match(registry, /window\.screenY \+ rect\.top \+ point\.y/)
  assert.match(registry, /window\.browserShell\.browserHarnessCursor\.moveNative/)
  assert.match(registry, /sendAck\(event, false, false, unavailableReason/)
  assert.match(registry, /targetWebContentsId !== targetWebContentsId/)

  assert.match(cellContent, /registerBrowserHarnessCursorTarget\(webContents\.id, element\)/)
  assert.match(cellContent, /cursorTargetCleanupRef\.current\?\.\(\)/)
})

test('native cursor bridge resolves the Electron handle to a parent NSWindow', async () => {
  const bridge = await source('radius/native/macos-browser-harness-cursor/src/cursor_bridge.mm') + await source('radius/native/macos-browser-harness-cursor/src/cursor_overlay.inc.mm')

  assert.match(bridge, /id NativeObjectFromHandleBuffer/)
  assert.match(bridge, /NSWindow\* ParentWindowForNativeObject\(id object\)/)
  assert.match(bridge, /\[object isKindOfClass:\[NSWindow class\]\]/)
  assert.match(bridge, /\[object isKindOfClass:\[NSView class\]\]/)
  assert.match(bridge, /return \[\(NSView\*\)object window\]/)
  assert.match(bridge, /movePromptId:\(NSString\*\)promptId\s+parentWindow:\(NSWindow\*\)parentWindow/)
})

test('native Cua cursor and tag use the same supplied window accent above native content', async () => {
  const bridge = await source('radius/native/macos-browser-harness-cursor/src/cursor_overlay.inc.mm')
  assert.match(bridge, /CuaCursorPath/)
  assert.match(bridge, /self.accent = CursorAccent/)
  assert.match(bridge, /\[self.accent setFill\];\s+\[cursor fill\]/)
  assert.match(bridge, /\[self.accent setFill\];[\s\S]*bezierPathWithRoundedRect:tag/)
  assert.match(bridge, /hitTest:\(NSPoint\)point \{\s+return nil;\s+\}/)
  assert.match(bridge, /electronShouldRemainAboveContentViewGuests/)
  assert.match(bridge, /accessibilityDisplayShouldReduceMotion/)
  assert.doesNotMatch(bridge, /NSPanel|addChildWindow|#5ec0e8|#4f46e5/)
})

test('top-level browser harness and browser_run CUA helpers show the scoped cursor before coordinate input', async () => {
  const service = await sourceOperationsAggregate()
  const cursorInput = await source('radius/src/main/features/browser-harness/cursor/browser-harness-cursor-input.ts')
  const runtime = await sourceUserRuntimeAggregate()
  const runtimeInput = await source('radius/src/main/features/browser-harness/user-runtime/inputs.ts')
  const runtimeNativeInput = await source('radius/src/main/features/browser-harness/user-runtime/native-input.ts')

  for (const action of [
    'click',
    'double_click',
    'move',
    'drag',
    'scroll',
    'dom_click',
    'dom_double_click',
    'dom_scroll',
  ]) {
    assert.match(service, new RegExp(`action: '${action}'`))
  }
  assert.match(cursorInput, /moveBrowserHarnessCursor\(context\?\.controlLease, wc, \{/)
  assert.match(cursorInput, /targetWebContentsId: wc\.id/)
  assert.doesNotMatch(service, /getVisibleCursorTargetWebContentsId/)
  assert.match(service, /cursor:\s*\{[\s\S]*move: \(cursorInput\) => showCursorBeforeInput\(context, wc, cursorInput\)/)
  assert.doesNotMatch(service, /browser_type[\s\S]{0,240}showCursorBeforeInput/)
  assert.doesNotMatch(service, /browser_keypress[\s\S]{0,240}showCursorBeforeInput/)
  assert.doesNotMatch(service, /browser_clipboard_read_text[\s\S]{0,240}showCursorBeforeInput/)

  assert.match(runtime, /cursor\?:\s*\{[\s\S]*move: BrowserRunCursorMove/)
  assert.match(runtime, /showBrowserRunCursor\(options\.cursor\?\.move, \{ action: 'move'/)
  assert.match(runtime, /sendClickToWebContents\(wc, parsed, options\.cursor\?\.move/)
  assert.match(runtime, /sendDoubleClickToWebContents\(wc, parsed, options\.cursor\?\.move/)
  assert.match(runtimeInput, /function parseBrowserRunDragInput\(input: unknown\): BrowserRunDragInput/)
  assert.match(runtimeNativeInput, /async function sendDragToWebContents\(/)
  assert.match(runtimeNativeInput, /showBrowserRunCursor\(cursorMove,\s*\{\s*action: 'drag'[\s\S]*path: input\.path/)
  assert.match(runtime, /drag: async \(input: unknown\)/)
  assert.match(runtime, /sendScrollToWebContents\(wc, parsed, options\.cursor\?\.move, 'scroll'\)/)
  assert.match(runtime, /sendClickToWebContents\([\s\S]*options\.cursor\?\.move,[\s\S]*'dom_type'/)
})

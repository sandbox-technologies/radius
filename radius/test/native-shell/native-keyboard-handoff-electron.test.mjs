import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { setTimeout, clearTimeout } from 'node:timers'
import test from 'node:test'
import ts from 'typescript'

test('native pages receive keyboard input after runtime navigation and already-projected tab switches', {
  skip: process.platform !== 'darwin' || !process.env.RADIUS_ELECTRON_EXEC_PATH || !process.env.CODEX_VIRTUAL_DISPLAY_ID,
  timeout: 45_000,
}, async () => {
  const radius = resolve(import.meta.dirname, '../..')
  const runDir = process.env.RADIUS_KEYBOARD_FOCUS_RUN_DIR
    ? resolve(process.env.RADIUS_KEYBOARD_FOCUS_RUN_DIR)
    : await mkdtemp(join(tmpdir(), 'radius-keyboard-handoff-'))
  await mkdir(runDir, { recursive: true })
  const source = await readFile(join(radius, 'src/renderer/features/tabs/hooks/use-contentview-runtime.ts'), 'utf8')
  const callbacks = [
    ['tryFocusActiveContentView', '\n  const scheduleActiveContentViewFocus'],
    ['scheduleActiveContentViewFocus', '\n  React.useEffect('],
    ['switchTab', '\n  const commitTabSlotActivation'],
    ['commitTabSlotActivation', '\n  const switchToAdjacentTabSlot'],
    ['switchToAdjacentTabSlot', '\n  const restoreRecentlyClosedEntry'],
    ['resumeActiveContentViewFocusAfterViewportReady', '\n  // AppKit-owned viewports'],
    ['focusAcceptedOmniboxNavigation', '\n  foldCommittedNativeSnapshotRef.current ='],
  ].map(([name, marker]) => {
    const start = source.indexOf(`  const ${name} = React.useCallback(`)
    const end = source.indexOf(marker, start)
    assert(start >= 0 && end > start, name)
    return source.slice(start, end)
  })
  const focusSource = ts.createSourceFile('focus.ts', await readFile(join(radius,
    'src/renderer/features/tabs/lib/terminal-contentview-focus.ts'), 'utf8'), ts.ScriptTarget.Latest, true)
  const nativeFocus = focusSource.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'focusNativeContentView')
  assert(nativeFocus)
  const code = ts.transpileModule(nativeFocus.getText(focusSource).replace(/^export /, '') + '\n' + callbacks.join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText
  await writeFile(join(runDir, 'runtime.js'), code)
  const observeStart = source.indexOf('  React.useEffect(() => {\n    const activeWebContents = getActiveWebContents()')
  const observeEnd = source.indexOf('\n  const loadAddress', observeStart)
  assert(observeStart >= 0 && observeEnd > observeStart)
  await writeFile(join(runDir, 'observe.js'), ts.transpileModule(source.slice(observeStart, observeEnd), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText)
  const pageFocus = await readFile(join(radius, 'src/renderer/internal-pages/shared/page-input-focus.ts'), 'utf8')
  await writeFile(join(runDir, 'page-focus.js'), ts.transpileModule(pageFocus.replace('export class', 'class'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText)
  const nodeHeaders = process.env.RADIUS_ELECTRON_NODE_HEADERS
  assert(nodeHeaders, 'Pass headers from the exact selected Electron checkout')
  const compiled = spawnSync('xcrun', ['clang++', '-std=c++20', '-fobjc-arc', '-shared',
    '-undefined', 'dynamic_lookup', '-framework', 'AppKit', '-DNAPI_VERSION=8', '-I', nodeHeaders,
    join(import.meta.dirname, 'fixtures/native-keyboard-window-probe.mm'), '-o', join(runDir, 'window-probe.node')], { encoding: 'utf8' })
  assert.equal(compiled.status, 0, compiled.stderr)
  const env = { ...process.env, RADIUS_KEYBOARD_FOCUS_RUN_DIR: runDir }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(resolve(env.RADIUS_ELECTRON_EXEC_PATH), [
    join(import.meta.dirname, 'fixtures/native-keyboard-handoff-electron.cjs'), '--use-mock-keychain',
  ], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  child.stdout.on('data', chunk => { output += chunk })
  child.stderr.on('data', chunk => { output += chunk })
  const timer = setTimeout(() => child.kill('SIGTERM'), 35_000)
  let status
  try { status = await new Promise((resolveExit, reject) => {
    child.once('error', reject); child.once('exit', resolveExit)
  }) } finally { clearTimeout(timer) }
  await writeFile(join(runDir, 'electron.log'), output)
  // The fixture records its failure in result.json; Electron's own output is
  // usually empty.
  const report = JSON.parse(await readFile(join(runDir, 'result.json'), 'utf8').catch(() => '{}'))
  assert.equal(status, 0, `${runDir}\n${JSON.stringify(report)}\n${output.slice(-2000)}`)
  assert.equal(report.passed, true, JSON.stringify(report))
  assert.equal(report.stages.length, 8)
  assert(report.stages.every(stage => stage.focused && stage.keyReceived && stage.shortcutReceived))
  assert.equal(report.inputRestores.length, 9)
  assert(report.inputRestores.every(stage => stage.keyboardInsertedAtSavedCaret))
  assert.equal(report.nativeSubmissions.length, 4)
  assert(report.nativeSubmissions.every(stage => stage.focused && stage.keyReceived && stage.shortcutReceived))
  assert.equal(report.numberedInputRestores.length, 18)
  assert(report.numberedInputRestores.every(stage => stage.keyboardInsertedAtSavedCaret))
  assert.equal(report.numberedSplitRestores.length, 2)
  assert(report.numberedSplitRestores.every(stage => stage.keyboardInsertedAtSavedCaret))
  assert.equal(report.newerChromeFocusPreserved, true)
})

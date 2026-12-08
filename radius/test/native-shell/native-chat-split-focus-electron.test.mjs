import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import process from 'node:process'
import { setTimeout, clearTimeout } from 'node:timers'
import { log } from 'node:console'
import test from 'node:test'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const { build } = createRequire(require.resolve('vite/package.json'))('esbuild')

test('creating a chat split hands real native keyboard input to its Tiptap composer', {
  skip: process.platform !== 'darwin' || !process.env.RADIUS_ELECTRON_EXEC_PATH,
  timeout: 90_000,
}, async () => {
  const radius = resolve(import.meta.dirname, '../..')
  const runDir = await mkdtemp(join(tmpdir(), 'radius-chat-split-focus-'))
  const source = await readFile(join(radius, 'src/renderer/features/tabs/hooks/use-contentview-runtime.ts'), 'utf8')
  const callbacks = [
    ['tryFocusActiveContentView', '\n  const scheduleActiveContentViewFocus'],
    ['scheduleActiveContentViewFocus', '\n  React.useEffect('],
    ['loadAddress', '\n  const replaceAddressInPlace'],
  ].map(([name, marker]) => {
    const start = source.indexOf(`  const ${name} = React.useCallback(`)
    const end = source.indexOf(marker, start)
    assert(start >= 0 && end > start, name)
    return source.slice(start, end)
  })
  const start = source.indexOf('        onCommitted: (commit) => {', source.indexOf('      splitLifecycle: {'))
  const end = source.indexOf('\n        onFocusCommitted:', start)
  assert(start >= 0 && end > start)
  callbacks.push(source.slice(start, end).replace('onCommitted:', 'const onCommitted =').replace(/,\s*$/, ';'))
  await writeFile(join(runDir, 'runtime.js'), ts.transpileModule(callbacks.join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText)
  const helpers = await build({ absWorkingDir: radius, bundle: true, write: false,
    platform: 'browser', format: 'iife', globalName: 'focusHelpers', tsconfig: 'tsconfig.web.json',
    // Keep provider libraries in browser mode; this harness never reads API
    // keys from disk even though native probes use a Node-integrated host.
    define: { 'import.meta.env': '{}', 'process.versions.node': 'undefined' },
    stdin: { resolveDir: radius, contents: `
      export * from './src/renderer/features/tabs/lib/terminal-contentview-focus';
      export * from './src/renderer/features/tabs/lib/terminal-activation-focus';
      export * from './src/renderer/features/tabs/lib/active-guest-focus';
      export { isMainOwnedWindow } from './src/renderer/browser-runtime/window-session';
      export * from './src/renderer/features/tabs/lib/tab-slots';
      export * from './src/renderer/features/navigation/lib/browser-focus-intent';
      export * from './src/renderer/features/navigation/services/renderer-omnibox-default-actions';
      export * from './src/renderer/features/tabs/internal-pages/newtab-host-bridge-helpers';
      export * from './src/renderer/features/tabs/runtime/renderer-tab-split-service';
      export * from './src/renderer/features/tabs/runtime/renderer-tab-metadata-sync-service';
      export * from './src/renderer/features/tabs/workspace/tab-workspace-model';
      export * from './src/renderer/features/chat/open-page-chat-split';
      export * from './src/renderer/features/tabs/groups/tab-groups';
      export * from './src/renderer/features/tabs/state/tab-extras-store';
      export * from './src/renderer/features/chat/host/renderer-chat-conversation-service';
      export * from './src/renderer/features/chat/host/browser-shell-chat-host-state';
      export * from './src/renderer/features/tabs/runtime/renderer-newtab-snapshot-service';
    ` },
  })
  await writeFile(join(runDir, 'helpers.js'), helpers.outputFiles[0].text)
  const page = await build({ absWorkingDir: radius, bundle: true, write: false,
    platform: 'browser', format: 'iife', jsx: 'automatic', tsconfig: 'tsconfig.web.json',
    entryPoints: [join(import.meta.dirname, 'fixtures/chat-split-focus-page.ts')] })
  const bridge = await readFile(join(radius, 'src/shared/radius-core-surfaces/bridge/contentview-bridge.js'), 'utf8')
  await writeFile(join(runDir, 'page.html'), `<div id="root"></div><script>${bridge}</script><script>${page.outputFiles[0].text.replaceAll('</script', '<\\/script')}</script>`)
  const headers = process.env.RADIUS_ELECTRON_NODE_HEADERS
  assert(headers, 'Pass headers from the exact selected Electron checkout')
  const compiled = spawnSync('xcrun', ['clang++', '-std=c++20', '-fobjc-arc', '-shared', '-undefined', 'dynamic_lookup',
    '-framework', 'AppKit', '-DNAPI_VERSION=8', '-I', headers,
    join(import.meta.dirname, 'fixtures/native-keyboard-window-probe.mm'), '-o', join(runDir, 'window-probe.node')], { encoding: 'utf8' })
  assert.equal(compiled.status, 0, compiled.stderr)
  const env = { ...process.env, RADIUS_CHAT_SPLIT_FOCUS_RUN_DIR: runDir,
    ELECTRON_EARLY_REGISTER_SCHEMES: JSON.stringify([
      { scheme: 'radius', privileges: { standard: true, secure: true } },
    ]),
  }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(resolve(env.RADIUS_ELECTRON_EXEC_PATH), [join(import.meta.dirname,
    'fixtures/native-chat-split-focus-electron.cjs'), '--use-mock-keychain'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  child.stdout.on('data', chunk => { output += chunk })
  child.stderr.on('data', chunk => { output += chunk })
  const timer = setTimeout(() => child.kill('SIGKILL'), 60_000)
  let status
  try { status = await new Promise((resolveExit, reject) => {
    child.once('error', reject); child.once('exit', resolveExit)
  }) } finally { clearTimeout(timer) }
  await writeFile(join(runDir, 'electron.log'), output)
  const report = JSON.parse(await readFile(join(runDir, 'result.json'), 'utf8'))
  assert.equal(status, 0, `${runDir}\n${JSON.stringify(report)}\n${output.slice(-4000)}`)
  assert.equal(report.passed, true, JSON.stringify(report))
  assert.equal(report.cases.length, 16)
  assert(report.cases.every(entry => entry.text === 'k' && entry.focusOwner === 'chat-composer'))
  assert.equal(report.cases.filter(entry => entry.pageContextVerified).length, 4)
  assert.equal(report.cases.filter(entry => entry.workspaceVerified).length, 14)
  log(`Chat split focus evidence: ${runDir}`)
})

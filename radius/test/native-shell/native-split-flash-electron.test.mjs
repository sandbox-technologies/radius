import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { setTimeout, clearTimeout } from 'node:timers'
import test from 'node:test'

test('split creation, resize and loaded returns preserve Chromium content', {
  skip: !process.env.RADIUS_ELECTRON_EXEC_PATH || !process.env.CODEX_VIRTUAL_DISPLAY_ID,
  timeout: 120_000,
}, async () => {
  const radius = resolve(import.meta.dirname, '../..')
  const dir = process.env.RADIUS_SPLIT_FLASH_RUN_DIR || await mkdtemp(join(tmpdir(), 'radius-split-flash-'))
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'shell.html'), '<body style="background:#e100e1">UNDERLAY</body>')
  const require = createRequire(import.meta.url)
  const esbuild = createRequire(require.resolve('vite/package.json'))('esbuild')
  await esbuild.build({ entryPoints: [join(radius, 'src/shared/native-shell/viewport-geometry-controller.ts')],
    bundle: true, platform: 'node', format: 'cjs', outfile: join(dir, 'geometry.cjs') })
  await esbuild.build({ absWorkingDir: radius, bundle: true, platform: 'browser', format: 'iife',
    globalName: 'splitHelpers', tsconfig: 'tsconfig.web.json', outfile: join(dir, 'split-runtime.js'),
    define: { 'import.meta.env': '{}', 'process.versions.node': 'undefined' },
    stdin: { resolveDir: radius, contents: `
      export { RendererTabSplitService } from './src/renderer/features/tabs/runtime/renderer-tab-split-service';
      export { TabWorkspaceModel } from './src/renderer/features/tabs/workspace/tab-workspace-model';
    ` } })
  execFileSync('/usr/bin/swiftc', ['-parse-as-library', '-O',
    join(import.meta.dirname, 'fixtures/split-frame-capture.swift'), '-o', join(dir, 'capture')])
  const nativeConfig = await readFile(join(radius, 'native/macos-native-browser-shell/build/config.gypi'), 'utf8')
  const headersRoot = nativeConfig.match(/"nodedir":\s*"([^"]+)"/)?.[1]
  const headers = process.env.RADIUS_ELECTRON_NODE_HEADERS || (headersRoot && join(headersRoot, 'include/node'))
  assert(headers, 'Build the native shell addon or supply RADIUS_ELECTRON_NODE_HEADERS')
  execFileSync('/usr/bin/clang++', ['-std=c++17', '-shared', '-fPIC', '-undefined', 'dynamic_lookup', '-fobjc-arc',
    '-framework', 'AppKit', '-framework', 'QuartzCore', '-I', headers,
    join(import.meta.dirname, 'fixtures/split-frame-clock.mm'), '-o', join(dir, 'clock.node')])
  const env = { ...process.env, RADIUS_SPLIT_FLASH_RUN_DIR: dir,
    BROWSER_SHELL_SUPPRESS_WINDOW_ACTIVATION: process.env.RADIUS_SPLIT_FLASH_ACTIVATE === '1' ? '0' : '1',
    ELECTRON_EARLY_REGISTER_SCHEMES: JSON.stringify([{ scheme: 'radius', privileges: { standard: true, secure: true } }]) }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(resolve(env.RADIUS_ELECTRON_EXEC_PATH), [
    join(import.meta.dirname, 'fixtures/native-split-flash-electron.cjs'),
    '--use-mock-keychain', '--disable-background-networking',
    ...(env.RADIUS_SPLIT_FLASH_FRAME_DIAGNOSTICS === '1'
      ? ['--enable-logging=stderr', '--vmodule=electron_api_browser_window=1'] : []),
  ], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  child.stdout.on('data', chunk => { output += chunk })
  child.stderr.on('data', chunk => { output += chunk })
  const timer = setTimeout(() => child.kill('SIGTERM'), 100_000)
  let code
  try { code = await new Promise((done, fail) => { child.once('error', fail); child.once('exit', done) }) }
  finally { clearTimeout(timer) }
  await writeFile(join(dir, 'electron.log'), output)
  assert.equal(code, 0, `Evidence: ${dir}\n${output.slice(-5000)}`)
  const result = JSON.parse(await readFile(join(dir, 'result.json'), 'utf8'))
  assert.equal(result.passed, true, JSON.stringify(result))
})

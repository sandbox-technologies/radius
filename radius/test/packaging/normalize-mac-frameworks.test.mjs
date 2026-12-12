import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { default: normalizeMacFrameworks } = require('../../release/normalize-mac-frameworks.cjs')

test('macOS afterPack hook removes quarantined executable hazards before signing', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'radius-normalize-mac-frameworks-'))
  const appOutDir = path.join(root, 'dist', 'mac-arm64')
  const appPath = path.join(appOutDir, 'Radius.app')
  const unpacked = path.join(appPath, 'Contents', 'Resources', 'app.asar.unpacked')

  createFramework(appPath, 'Electron Framework')
  writeExecutable(unpacked, 'node_modules/@anthropic-ai/sdk/bin/cli', '#!/usr/bin/env node\n')
  writeExecutable(unpacked, 'node_modules/@earendil-works/pi-coding-agent/dist/cli.js', '#!/usr/bin/env node\n')
  writeExecutable(unpacked, 'node_modules/koffi/lib/native/base/crc_gen.py', '#!/usr/bin/env python3\n')
  writeExecutable(unpacked, 'node_modules/@earendil-works/pi-coding-agent/node_modules/.bin/jiti', '#!/usr/bin/env node\n')
  writeMachO(unpacked, 'node_modules/node-pty/prebuilds/darwin-arm64/pty.node')
  writeMachO(unpacked, 'node_modules/node-pty/prebuilds/darwin-x64/pty.node')
  writeMachO(unpacked, 'node_modules/node-pty/prebuilds/win32-x64/conpty.node')
  writeMachO(unpacked, 'node_modules/node-pty/build/Release/spawn-helper')
  writeMachO(unpacked, 'node_modules/onnxruntime-node/bin/napi-v6/darwin/arm64/onnxruntime_binding.node')
  writeMachO(unpacked, 'node_modules/onnxruntime-node/bin/napi-v6/darwin/x64/onnxruntime_binding.node')
  writeMachO(unpacked, 'node_modules/onnxruntime-node/bin/napi-v6/linux/x64/onnxruntime_binding.node')
  writeFixture(unpacked, 'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm', 'wasm', 0o644)
  writeFixture(unpacked, 'node_modules/onnxruntime-common/dist/cjs/index.js', 'common', 0o644)
  writeMachO(unpacked, 'node_modules/koffi/build/koffi/darwin_arm64/koffi.node')
  writeMachO(unpacked, 'node_modules/koffi/build/koffi/darwin_x64/koffi.node')
  writeMachO(unpacked, 'node_modules/koffi/build/koffi/linux_x64/koffi.node')
  writeMachO(unpacked, 'node_modules/@img/sharp-darwin-arm64/lib/sharp-darwin-arm64.node')
  writeMachO(unpacked, 'node_modules/@img/sharp-darwin-x64/lib/sharp-darwin-x64.node')
  writeMachO(unpacked, 'node_modules/@img/sharp-libvips-darwin-arm64/lib/libvips.dylib')
  writeMachO(unpacked, 'node_modules/@img/sharp-libvips-darwin-x64/lib/libvips.dylib')

  await normalizeMacFrameworks({
    electronPlatformName: 'darwin',
    appOutDir,
    arch: 'arm64',
    packager: { appInfo: { productFilename: 'Radius' } },
  })

  assert.equal(existsSync(path.join(unpacked, 'node_modules/onnxruntime-node/bin/napi-v6/darwin/arm64/onnxruntime_binding.node')), true)
  assert.equal(existsSync(path.join(unpacked, 'node_modules/onnxruntime-node/bin/napi-v6/darwin/x64')), false)
  assert.equal(existsSync(path.join(unpacked, 'node_modules/onnxruntime-node/bin/napi-v6/linux')), false)
  assert.equal(existsSync(path.join(unpacked, 'node_modules/onnxruntime-web')), false)
  assert.equal(existsSync(path.join(unpacked, 'node_modules/onnxruntime-common/dist/cjs/index.js')), true)
  assert.equal(existsSync(path.join(unpacked, 'node_modules/node-pty/prebuilds/darwin-arm64/pty.node')), true)
  assert.equal(existsSync(path.join(unpacked, 'node_modules/node-pty/prebuilds/darwin-x64')), false)
  assert.equal(existsSync(path.join(unpacked, 'node_modules/node-pty/prebuilds/win32-x64')), false)
  assert.equal(existsSync(path.join(unpacked, 'node_modules/koffi/build/koffi/darwin_arm64/koffi.node')), true)
  assert.equal(existsSync(path.join(unpacked, 'node_modules/koffi/build/koffi/darwin_x64')), false)
  assert.equal(existsSync(path.join(unpacked, 'node_modules/koffi/build/koffi/linux_x64')), false)
  assert.equal(existsSync(path.join(unpacked, 'node_modules/@img/sharp-darwin-arm64')), true)
  assert.equal(existsSync(path.join(unpacked, 'node_modules/@img/sharp-darwin-x64')), false)
  assert.equal(existsSync(path.join(unpacked, 'node_modules/@img/sharp-libvips-darwin-arm64')), true)
  assert.equal(existsSync(path.join(unpacked, 'node_modules/@img/sharp-libvips-darwin-x64')), false)
  assert.equal(existsSync(path.join(unpacked, 'node_modules/@earendil-works/pi-coding-agent/node_modules/.bin')), false)

  assert.equal(isExecutable(path.join(unpacked, 'node_modules/@anthropic-ai/sdk/bin/cli')), false)
  assert.equal(isExecutable(path.join(unpacked, 'node_modules/@earendil-works/pi-coding-agent/dist/cli.js')), false)
  assert.equal(isExecutable(path.join(unpacked, 'node_modules/koffi/lib/native/base/crc_gen.py')), false)
  assert.equal(isExecutable(path.join(unpacked, 'node_modules/node-pty/build/Release/spawn-helper')), true)

  assert.equal(existsSync(path.join(appPath, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Versions')), false)
  assert.equal(existsSync(path.join(appPath, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Electron Framework')), true)
  assert.equal(existsSync(path.join(appPath, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Resources', 'Info.plist')), true)
})

test('macOS afterPack hook keeps the WASM ONNX runtime that Intel builds load', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'radius-normalize-mac-frameworks-'))
  const appOutDir = path.join(root, 'dist', 'mac')
  const appPath = path.join(appOutDir, 'Radius.app')
  const unpacked = path.join(appPath, 'Contents', 'Resources', 'app.asar.unpacked')

  createFramework(appPath, 'Electron Framework')
  writeFixture(unpacked, 'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm', 'wasm', 0o644)
  writeMachO(unpacked, 'node_modules/onnxruntime-node/bin/napi-v6/darwin/arm64/onnxruntime_binding.node')

  await normalizeMacFrameworks({
    electronPlatformName: 'darwin',
    appOutDir,
    arch: 'x64',
    packager: { appInfo: { productFilename: 'Radius' } },
  })

  assert.equal(existsSync(path.join(unpacked, 'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm')), true)
  assert.equal(existsSync(path.join(unpacked, 'node_modules/onnxruntime-node/bin/napi-v6/darwin/arm64')), false)
})

function writeFixture(root, relative, content, mode) {
  const filePath = path.join(root, ...relative.split('/'))
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, { mode })
  return filePath
}

function writeExecutable(root, relative, content) {
  return writeFixture(root, relative, content, 0o755)
}

function writeMachO(root, relative) {
  return writeFixture(root, relative, Buffer.from('feedfacf00000000', 'hex'), 0o755)
}

function isExecutable(filePath) {
  return (statSync(filePath).mode & 0o111) !== 0
}

function createFramework(appPath, name) {
  const frameworkRoot = path.join(appPath, 'Contents', 'Frameworks', `${name}.framework`)
  const versionRoot = path.join(frameworkRoot, 'Versions', 'A')
  writeFixture(versionRoot, name, 'framework-binary', 0o755)
  writeFixture(versionRoot, 'Resources/Info.plist', '<plist />', 0o644)
}

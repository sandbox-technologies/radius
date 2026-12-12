#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { listPackage, extractFile } from '@electron/asar'
import YAML from 'yaml'
import { projectRoot, pinnedRadiusCliVersion, sharpRuntimeByArch, assertFile, resolveAppPath } from '../app-bundle.mjs'
import { inspectMachO } from './macho.mjs'

const packagingSizeBudgets = {
  app: 1050 * 1024 * 1024,
  asar: 500 * 1024 * 1024,
  unpacked: 130 * 1024 * 1024,
  // ORT 1.30's ARM CPU provider adds 42.8 MiB to the shared runtime payload.
  // Budget it separately so its headroom cannot hide growth elsewhere. x64
  // uses WASM and must not ship any of these native binaries.
  nativeOnnxArm64: 45 * 1024 * 1024,
}

function fail(message) {
  console.error(`Packaged runtime verification failed: ${message}`)
  process.exit(1)
}

function assertDirectory(directoryPath, label) {
  if (!existsSync(directoryPath)) {
    fail(`${label} is missing at ${directoryPath}`)
  }

  const stat = statSync(directoryPath)
  if (!stat.isDirectory()) {
    fail(`${label} is not a directory at ${directoryPath}`)
  }

  return stat
}

function assertMissing(targetPath, label) {
  if (existsSync(targetPath)) {
    fail(`${label} must not be packaged at ${targetPath}`)
  }
}

function logicalSize(targetPath) {
  const stat = statSync(targetPath)
  if (stat.isSymbolicLink()) return 0
  if (stat.isFile()) return stat.size
  if (!stat.isDirectory()) return 0
  return readdirSync(targetPath).reduce(
    (total, entry) => total + logicalSize(path.join(targetPath, entry)),
    0,
  )
}

function assertSizeAtMost(targetPath, label, maxBytes, excludedBytes = 0) {
  const bytes = logicalSize(targetPath) - excludedBytes
  if (bytes > maxBytes) {
    fail(
      `${label} exceeds package budget: ${(bytes / 1024 / 1024).toFixed(1)} MiB > ` +
        `${(maxBytes / 1024 / 1024).toFixed(1)} MiB`,
    )
  }
  return bytes
}

function executablePathForApp(appPath) {
  const macosPath = path.join(appPath, 'Contents', 'MacOS')
  if (!existsSync(macosPath)) {
    fail(`MacOS executable directory is missing at ${macosPath}`)
  }

  const executables = readdirSync(macosPath)
    .map((entry) => path.join(macosPath, entry))
    .filter((candidate) => statSync(candidate).isFile())

  if (executables.length === 0) {
    fail(`no executable found in ${macosPath}`)
  }

  const namedRadius = executables.find((candidate) => path.basename(candidate) === 'Radius')
  return namedRadius ?? executables[0]
}

function normalizeArch(value) {
  if (value === 'x64' || value === 'arm64') return value
  if (value === 'x86_64' || value === 'amd64') return 'x64'
  if (value === 'aarch64') return 'arm64'
  return ''
}

function walkFiles(rootDir) {
  if (!existsSync(rootDir)) return []
  const files = []
  const stack = [rootDir]
  while (stack.length > 0) {
    const dir = stack.pop()
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        stack.push(full)
      } else if (entry.isFile()) {
        files.push(full)
      }
    }
  }
  return files.sort()
}

function assertPackagedNativeAddons(resourcesPath, arch) {
  const nativeRoot = path.join(resourcesPath, 'native')
  const requiredFiles = [
    ['macos-dock/build/Release/dock_bridge.node', 'macOS Dock repair native binding'],
    ['macos-native-browser-shell/build/Release/native_browser_shell_bridge.node', 'macOS native browser shell binding'],
    ['macos-native-browser-shell/build/Release/libRadiusNativeTabs.dylib', 'macOS native browser shell Swift library'],
    ['macos-settings/build/Release/macos_settings_bridge.node', 'macOS Settings native binding'],
    ['macos-settings/build/Release/libradius-nux-preview.dylib', 'macOS NUX preview Swift library'],
  ]
  for (const [relativePath, label] of requiredFiles) {
    assertFile(path.join(nativeRoot, relativePath), label, 32)
  }

  // macos-settings loads libradius-nux-preview.dylib via dlopen/dlsym, so only
  // macos-native-browser-shell links its Swift dylib at build time.
  const requiredDylibLinks = new Map([
    ['macos-native-browser-shell/build/Release/native_browser_shell_bridge.node', '@rpath/libRadiusNativeTabs.dylib'],
  ])

  const binaries = walkFiles(nativeRoot).filter((filePath) => (
    filePath.endsWith('.node') || filePath.endsWith('.dylib')
  ))
  for (const binaryPath of binaries) {
    const relativePath = path.relative(nativeRoot, binaryPath).split(path.sep).join('/')
    const info = inspectMachO(binaryPath)
    if (!info) {
      fail(`packaged native binary is not a valid 64-bit Mach-O file: native/${relativePath}`)
    }
    if (!info.arches.has(arch)) {
      fail(
        `packaged native binary native/${relativePath} has architecture(s) [${[...info.arches].join(', ')}], ` +
          `expected ${arch}`,
      )
    }
    const expectedDylib = requiredDylibLinks.get(relativePath)
    if (expectedDylib) {
      const dylibs = info.dylibsByArch.get(arch) ?? []
      if (!dylibs.includes(expectedDylib)) {
        fail(
          `packaged native addon native/${relativePath} (${arch}) does not link ${expectedDylib} ` +
            `(found: ${dylibs.join(', ') || 'none'})`,
        )
      }
    }
  }
}

function detectExecutableArch(executablePath) {
  if (process.platform !== 'darwin') return ''

  try {
    const output = execFileSync('/usr/bin/lipo', ['-archs', executablePath], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const arches = output.trim().split(/\s+/).map(normalizeArch).filter(Boolean)
    if (arches.length === 1) return arches[0]
  } catch {
    return ''
  }

  return ''
}

function expectedArch({ requestedArch, executablePath }) {
  return normalizeArch(requestedArch)
    || normalizeArch(process.env.RELEASE_KIT_ARCH || '')
    || normalizeArch(process.env.npm_config_arch || '')
    || detectExecutableArch(executablePath)
    || normalizeArch(process.arch)
}

function assertPackagedSharpRuntime(resourcesPath, arch) {
  const runtime = sharpRuntimeByArch[arch]
  if (!runtime) {
    fail(`unsupported macOS architecture "${arch}". Expected one of: ${Object.keys(sharpRuntimeByArch).join(', ')}`)
  }

  const asarPath = path.join(resourcesPath, 'app.asar')
  const unpackedPath = path.join(resourcesPath, 'app.asar.unpacked')
  assertFile(asarPath, 'app.asar', 1024)

  if (!existsSync(unpackedPath) || !statSync(unpackedPath).isDirectory()) {
    fail(`app.asar.unpacked is missing at ${unpackedPath}`)
  }

  assertFile(
    path.join(unpackedPath, runtime.bindingPath),
    `${runtime.bindingPackage} native binding`,
    1024,
  )
  assertFile(
    path.join(unpackedPath, runtime.libvipsPath),
    `${runtime.libvipsPackage} libvips dylib`,
    1024,
  )

  const otherArch = arch === 'arm64' ? 'x64' : 'arm64'
  const otherRuntime = sharpRuntimeByArch[otherArch]
  assertMissing(
    path.join(unpackedPath, otherRuntime.bindingPath),
    `${otherArch} Sharp binding in ${arch} package`,
  )
  assertMissing(
    path.join(unpackedPath, otherRuntime.libvipsPath),
    `${otherArch} libvips runtime in ${arch} package`,
  )
}

function assertPackagedRadiusCoreExtension(resourcesPath) {
  const extensionPath = path.join(resourcesPath, 'app.asar.unpacked', 'out', 'radius-core-extension')
  assertDirectory(extensionPath, 'Radius Core extension')

  for (const [relativePath, label] of [
    ['manifest.json', 'Radius Core extension manifest'],
    ['radius.json', 'Radius Core surface manifest'],
    ['radius-core-contentview-bridge.js', 'Radius Core contentview bridge'],
    ['radius-core-contentview-preload.js', 'Radius Core contentview preload bridge'],
    ['radius-core-surface-redirect.js', 'Radius Core legacy surface redirect'],
    [path.join('pages', 'chat', 'index.html'), 'Radius Core chat page'],
    [path.join('pages', 'terminal', 'index.html'), 'Radius Core terminal page'],
    [path.join('pages', 'diffs', 'index.html'), 'Radius Core diffs page'],
    [path.join('pages', 'files', 'index.html'), 'Radius Core files page'],
  ]) {
    assertFile(path.join(extensionPath, relativePath), label)
  }

  const extensionBytes = logicalSize(extensionPath)
  if (extensionBytes > 2 * 1024 * 1024) {
    fail(
      `Radius Core compatibility extension contains duplicated page bundles: ` +
        `${(extensionBytes / 1024 / 1024).toFixed(1)} MiB > 2.0 MiB`,
    )
  }

  for (const page of ['chat', 'newtab', 'terminal', 'diffs', 'files', 'project-settings']) {
    const html = readFileSync(path.join(extensionPath, 'pages', page, 'index.html'), 'utf8')
    if (!html.includes('radius-core-surface-redirect.js')) {
      fail(`Radius Core ${page} compatibility page does not load the shared radius:// redirect`)
    }
    if (/\bassets\//u.test(html)) {
      fail(`Radius Core ${page} compatibility page still references a duplicated implementation bundle`)
    }
  }
}

function assertPackagedHtmlAssetReferences(pageDirectory, label) {
  const indexPath = path.join(pageDirectory, 'index.html')
  const html = readFileSync(indexPath, 'utf8')
  const references = [...html.matchAll(/\b(?:src|href)=["']([^"']+)["']/giu)]
    .map((match) => match[1]?.trim() || '')
    .filter((reference) => (
      reference &&
      !reference.startsWith('#') &&
      !reference.startsWith('data:') &&
      !/^[a-z][a-z\d+.-]*:/iu.test(reference)
    ))

  for (const reference of references) {
    const withoutQuery = reference.split(/[?#]/u, 1)[0]
    const relativePath = decodeURIComponent(withoutQuery).replace(/^\.\//u, '')
    const assetPath = path.resolve(pageDirectory, relativePath)
    const pagePrefix = `${path.resolve(pageDirectory)}${path.sep}`
    if (assetPath !== indexPath && !assetPath.startsWith(pagePrefix)) {
      fail(`${label} references an asset outside its page directory: ${reference}`)
    }
    assertFile(assetPath, `${label} referenced asset ${reference}`)
  }
}

function assertPackagedRadiusWebUiResources(resourcesPath) {
  const resourcesRoot = path.join(resourcesPath, 'app.asar.unpacked', 'out', 'radius-webui-resources')
  assertDirectory(resourcesRoot, 'Radius WebUI resources')

  for (const [relativePath, label] of [
    ['manifest.json', 'Radius WebUI resource manifest'],
    [path.join('pages', 'chat', 'index.html'), 'Radius WebUI chat page'],
    [path.join('pages', 'terminal', 'index.html'), 'Radius WebUI terminal page'],
    [path.join('pages', 'diffs', 'index.html'), 'Radius WebUI diffs page'],
  ]) {
    assertFile(path.join(resourcesRoot, relativePath), label)
  }

  for (const page of ['chat', 'terminal', 'diffs']) {
    assertPackagedHtmlAssetReferences(
      path.join(resourcesRoot, 'pages', page),
      `Radius WebUI ${page} page`,
    )
  }
}

function assertPackagedAgentRuntimeManifest(resourcesPath, arch) {
  const manifestPath = path.join(resourcesPath, 'agent-runtimes', 'manifest.yaml')
  assertFile(manifestPath, 'agent runtime manifest', 100)
  const manifest = YAML.parse(readFileSync(manifestPath, 'utf8'))
  const expectedTeams = {
    codex: '2DC432GLL2',
    'claude-code': 'Q6L2SF6YDW',
    antigravity: 'EQHXZ8M8AV',
  }
  for (const [agentId, expectedTeam] of Object.entries(expectedTeams)) {
    const agent = manifest?.agents?.[agentId]
    const download = agent?.platforms?.[`darwin-${arch}`]?.download
    if (!agent?.version || !download) fail(`agent runtime manifest is missing ${agentId} darwin-${arch}`)
    const trustedUrl = agentId === 'antigravity'
      ? /^https:\/\/storage\.googleapis\.com\/antigravity-public\/antigravity-cli\//u
      : /^https:\/\/registry\.npmjs\.org\//u
    if (!trustedUrl.test(download.url ?? '')) {
      fail(`agent runtime manifest has an untrusted ${agentId} download URL`)
    }
    if (!/^sha512-[A-Za-z0-9+/]+={0,2}$/u.test(download.integrity ?? '')) {
      fail(`agent runtime manifest is missing pinned ${agentId} SHA-512 integrity`)
    }
    const fileIntegrities = download.fileIntegrities
    if (!fileIntegrities || typeof fileIntegrities !== 'object' || Array.isArray(fileIntegrities)) {
      fail(`agent runtime manifest is missing pinned ${agentId} executable file integrities`)
    }
    if (!/^sha512-[A-Za-z0-9+/]+={0,2}$/u.test(fileIntegrities[download.executablePath] ?? '')) {
      fail(`agent runtime manifest is missing pinned ${agentId} executable SHA-512 integrity`)
    }
    for (const [filePath, integrity] of Object.entries(fileIntegrities)) {
      if (path.isAbsolute(filePath) || filePath.split(/[\\/]/u).includes('..')) {
        fail(`agent runtime manifest has an unsafe ${agentId} executable file path`)
      }
      if (!/^sha512-[A-Za-z0-9+/]+={0,2}$/u.test(integrity ?? '')) {
        fail(`agent runtime manifest has an invalid ${agentId} executable file integrity`)
      }
    }
    if (download.teamIdentifier !== expectedTeam) {
      fail(`agent runtime manifest has an unexpected ${agentId} Team Identifier`)
    }
  }
  assertMissing(path.join(resourcesPath, 'codex'), 'bundled Codex runtime')
  assertMissing(path.join(resourcesPath, 'claude-code'), 'bundled Claude Code runtime')
  assertMissing(path.join(resourcesPath, 'antigravity'), 'bundled Antigravity runtime')
}

function assertPackagedRadiusCli(resourcesPath) {
  const cliRoot = path.join(resourcesPath, 'cli')
  const launcher = path.join(cliRoot, 'radius')
  const runtime = path.join(cliRoot, 'radius-node')
  const metadataPath = path.join(cliRoot, 'metadata.json')
  for (const [candidate, label] of [[launcher, 'launcher'], [runtime, 'runtime']]) {
    const stat = assertFile(candidate, `bundled Radius CLI ${label}`, 100)
    if ((stat.mode & 0o111) === 0) fail(`bundled Radius CLI ${label} is not executable at ${candidate}`)
  }
  const metadata = JSON.parse(readFileSync(metadataPath, 'utf8'))
  const expectedVersion = pinnedRadiusCliVersion()
  if (metadata.package !== '@sandbox-technologies/radius-cli' || metadata.version !== expectedVersion) {
    fail(`bundled Radius CLI metadata does not match pinned version ${expectedVersion}`)
  }
  return { expectedVersion, launcher }
}

function assertPackagingHygiene(resourcesPath, arch, entries) {
  const asarPath = path.join(resourcesPath, 'app.asar')
  for (const [relativePath, label] of [
    ['node_modules/app-builder-bin', 'build-only app-builder-bin package'],
    ['node_modules/@inspector/brand', 'raw @inspector/brand workspace package'],
    ['out/internal-pages', 'staging-only internal page output'],
  ]) {
    if (entries.includes(relativePath)) {
      fail(`${label} must not be present in app.asar (${relativePath})`)
    }
    assertMissing(path.join(`${asarPath}.unpacked`, relativePath), label)
  }

  // tesseract.js loads the plain .wasm engines in Node; the .wasm.js twins are
  // browser builds of the same binaries.
  const browserOcrBuilds = entries.filter((name) => name.startsWith('node_modules/tesseract.js-core/'))
    .filter((relativePath) => relativePath.endsWith('.wasm.js'))
  if (browserOcrBuilds.length > 0) {
    fail(`browser-only tesseract.js-core builds must not be present in app.asar (${browserOcrBuilds.join(', ')})`)
  }

  // Apple Silicon runs Rampart on the native ONNX runtime. Only Intel loads the WASM one.
  if (arch === 'arm64') {
    assertMissing(
      path.join(`${asarPath}.unpacked`, 'node_modules', 'onnxruntime-web'),
      'WASM ONNX runtime (Intel-only fallback)',
    )
  }
}

function assertPackagingSizeBudgets(appPath, resourcesPath, arch) {
  const appBytes = assertSizeAtMost(appPath, 'Radius.app', packagingSizeBudgets.app)
  const asarBytes = assertSizeAtMost(
    path.join(resourcesPath, 'app.asar'),
    'app.asar',
    packagingSizeBudgets.asar,
  )
  const unpackedPath = path.join(resourcesPath, 'app.asar.unpacked')
  const nativeOnnxPath = path.join(unpackedPath, 'node_modules', 'onnxruntime-node', 'bin')
  const nativeOnnxBytes = existsSync(nativeOnnxPath)
    ? assertSizeAtMost(
      nativeOnnxPath,
      'native ONNX runtime',
      arch === 'arm64' ? packagingSizeBudgets.nativeOnnxArm64 : 0,
    )
    : 0
  const sharedUnpackedBytes = assertSizeAtMost(
    unpackedPath,
    'app.asar.unpacked',
    packagingSizeBudgets.unpacked,
    nativeOnnxBytes,
  )
  const unpackedBytes = sharedUnpackedBytes + nativeOnnxBytes
  console.log(
    `Verified package size budgets: app=${(appBytes / 1024 / 1024).toFixed(1)} MiB ` +
      `asar=${(asarBytes / 1024 / 1024).toFixed(1)} MiB ` +
      `unpacked=${(unpackedBytes / 1024 / 1024).toFixed(1)} MiB ` +
      `(shared=${(sharedUnpackedBytes / 1024 / 1024).toFixed(1)} MiB, ` +
      `native-onnx=${(nativeOnnxBytes / 1024 / 1024).toFixed(1)} MiB)`,
  )
}

function assertPackagedRadiusAuthConfig(resourcesPath, entries) {
  const asarPath = path.join(resourcesPath, 'app.asar')
  const mainSource = entries.filter((name) => name.startsWith('out/main/'))
    .filter((relativePath) => relativePath.endsWith('.js'))
    .map((relativePath) => extractFile(asarPath, relativePath).toString())
    .join('\n')

  // radius.computer is the canonical backend. radiusbrowser.com is still
  // accepted while the ReleaseKit build value moves over; installed builds
  // keep calling it and the backend keeps serving /api there.
  if (!/"MAIN_VITE_INSPECTOR_API_BASE_URL"\s*:\s*"https:\/\/(?:radius\.computer|radiusbrowser\.com)\/?"/.test(mainSource)) {
    fail('MAIN_VITE_INSPECTOR_API_BASE_URL must be baked as https://radius.computer')
  }

  if (!mainSource.includes('radius-workos-auth')) {
    fail('radius-workos-auth callback protocol is not baked into the packaged Electron main bundle')
  }

  if (mainSource.includes('sol-workos-auth')) {
    fail('legacy sol-workos-auth callback protocol is baked into the packaged Electron main bundle')
  }
}

function runSharpRequireSmoke({ appPath, executablePath, arch, skipExecute }) {
  if (skipExecute) {
    console.log('Skipped packaged sharp require smoke (--skip-execute).')
    return
  }

  if (process.platform !== 'darwin') {
    console.log('Skipped packaged sharp require smoke (not running on macOS).')
    return
  }

  if (normalizeArch(process.arch) !== arch) {
    console.log(`Skipped packaged sharp require smoke (runner is ${process.arch}, app is ${arch}).`)
    return
  }

  const resourcesPath = path.join(appPath, 'Contents', 'Resources')
  const code = [
    "const path = require('node:path')",
    `const resourcesPath = ${JSON.stringify(resourcesPath)}`,
    "const sharp = require(path.join(resourcesPath, 'app.asar', 'node_modules', 'sharp'))",
    "if (!sharp.versions?.sharp || !sharp.versions?.vips) throw new Error('sharp loaded without version metadata')",
    "console.log(`sharp=${sharp.versions.sharp} vips=${sharp.versions.vips}`)",
  ].join(';')

  try {
    const output = execFileSync(executablePath, ['-e', code], {
      encoding: 'utf8',
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
    console.log(`Verified packaged sharp require smoke: ${output}`)
  } catch (error) {
    const stderr = error?.stderr ? String(error.stderr).trim() : ''
    const stdout = error?.stdout ? String(error.stdout).trim() : ''
    fail(`packaged Electron could not require sharp${stdout ? `\nstdout:\n${stdout}` : ''}${stderr ? `\nstderr:\n${stderr}` : ''}`)
  }
}

function runRadiusCliVersionSmoke({ expectedVersion, launcher, skipExecute }) {
  if (skipExecute) {
    console.log('Skipped packaged Radius CLI version smoke (--skip-execute).')
    return
  }
  if (process.platform !== 'darwin') {
    console.log('Skipped packaged Radius CLI version smoke (not running on macOS).')
    return
  }
  const temporaryRoot = mkdtempSync(path.join(tmpdir(), 'radius-cli-packaged-smoke-'))
  const linkedLauncher = path.join(temporaryRoot, 'radius')
  try {
    symlinkSync(launcher, linkedLauncher)
    const output = execFileSync(linkedLauncher, ['--version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
    if (output !== expectedVersion) {
      fail(`bundled Radius CLI reported version ${JSON.stringify(output)}, expected ${expectedVersion}`)
    }
    console.log(`Verified packaged Radius CLI: ${output}`)
  } catch (error) {
    const stderr = error?.stderr ? String(error.stderr).trim() : ''
    fail(`bundled Radius CLI could not execute through a symlink${stderr ? `\nstderr:\n${stderr}` : ''}`)
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true })
  }
}

function verifyPackagedRuntime({ appPathOrDirectory, arch: requestedArch, skipExecute }) {
  if (!appPathOrDirectory) {
    fail('usage: node release/verify/runtime.mjs <path-to-Radius.app-or-output-dir> [--arch arm64|x64] [--skip-execute]')
  }

  const appPath = resolveAppPath(appPathOrDirectory)
  const executablePath = executablePathForApp(appPath)
  const arch = expectedArch({ requestedArch, executablePath })
  const resourcesPath = path.join(appPath, 'Contents', 'Resources')

  assertPackagedNativeAddons(resourcesPath, arch)
  const radiusCli = assertPackagedRadiusCli(resourcesPath)
  assertPackagedSharpRuntime(resourcesPath, arch)
  assertPackagedRadiusCoreExtension(resourcesPath)
  assertPackagedRadiusWebUiResources(resourcesPath)
  assertPackagedAgentRuntimeManifest(resourcesPath, arch)
  const entries = listPackage(path.join(resourcesPath, 'app.asar'))
    .map((entry) => entry.split(path.sep).slice(1).join('/'))
  assertPackagingHygiene(resourcesPath, arch, entries)
  assertPackagingSizeBudgets(appPath, resourcesPath, arch)
  assertPackagedRadiusAuthConfig(resourcesPath, entries)
  runRadiusCliVersionSmoke({ ...radiusCli, skipExecute })
  runSharpRequireSmoke({ appPath, executablePath, arch, skipExecute })
  console.log(`Verified packaged Radius native runtime: ${path.relative(projectRoot, appPath)} (${arch})`)
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { arch: { type: 'string' }, 'skip-execute': { type: 'boolean' } },
})
if (positionals.length > 1) fail('Expected a single app bundle or output directory')
verifyPackagedRuntime({
  appPathOrDirectory: positionals[0],
  arch: values.arch,
  skipExecute: values['skip-execute'],
})

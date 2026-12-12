import { Buffer } from 'node:buffer'
import { createPackage } from '@electron/asar'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { projectRoot, pinnedRadiusCliVersion, sharpRuntimeByArch } from '../../../release/app-bundle.mjs'

const MACHO_MAGIC_64_LE = 0xfeedfacf
const CPU_TYPE_X86_64 = 0x01000007
const CPU_TYPE_ARM64 = 0x0100000c

async function writeFixtureAsar(root, destination, files) {
  const source = path.join(root, 'source')
  for (const [name, contents] of Object.entries(files)) {
    const file = path.join(source, name)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, contents)
  }
  await createPackage(source, destination)
}

function createFixtureMachO(arch, dylibs = []) {
  const cpuType = arch === 'x64' ? CPU_TYPE_X86_64 : CPU_TYPE_ARM64
  const commands = dylibs.map((installName) => {
    const nameBytes = Buffer.from(`${installName}\0`, 'utf8')
    const unaligned = 24 + nameBytes.length
    const cmdsize = (unaligned + 7) & ~7
    const cmd = Buffer.alloc(cmdsize)
    cmd.writeUInt32LE(0x0c, 0) // LC_LOAD_DYLIB
    cmd.writeUInt32LE(cmdsize, 4)
    cmd.writeUInt32LE(24, 8) // dylib.name.offset
    nameBytes.copy(cmd, 24)
    return cmd
  })
  const commandsBuffer = Buffer.concat(commands)
  const header = Buffer.alloc(32)
  header.writeUInt32LE(MACHO_MAGIC_64_LE, 0)
  header.writeUInt32LE(cpuType, 4)
  header.writeUInt32LE(commands.length, 16)
  header.writeUInt32LE(commandsBuffer.length, 20)
  return Buffer.concat([header, commandsBuffer])
}

export async function createFixture(context, arch, extraAsarFiles = []) {
  const root = mkdtempSync(path.join(tmpdir(), 'radius-packaged-runtime-'))
  context.after(() => rmSync(root, { recursive: true, force: true }))
  const runtime = sharpRuntimeByArch[arch]
  if (!runtime) throw new Error(`unsupported fixture architecture: ${arch}`)

  const appPath = path.resolve(root, 'Radius.app')
  const resourcesPath = path.join(appPath, 'Contents', 'Resources')
  const executablePath = path.join(appPath, 'Contents', 'MacOS', 'Radius')

  mkdirSync(path.dirname(executablePath), { recursive: true })
  mkdirSync(resourcesPath, { recursive: true })
  writeFileSync(executablePath, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  await writeFixtureAsar(root, path.join(resourcesPath, 'app.asar'), {
    'out/main/main.js': 'const __vite_import_meta_env__ = { "MAIN_VITE_INSPECTOR_API_BASE_URL": "https://radius.computer", "MAIN_VITE_WORKOS_CLIENT_ID": "client_radius_fixture" };\n'
      + 'const WORKOS_AUTH_REDIRECT_URI = "radius-workos-auth://callback";\n'
      + 'console.log("fixture");\n'.repeat(80),
    ...Object.fromEntries(extraAsarFiles.map((relativePath) => [relativePath, 'fixture packaged file'])),
  })
  writeFileSync(path.join(resourcesPath, 'Info.plist'), '<plist></plist>')

  for (const [relativePath, dylibs] of [
    ['macos-dock/build/Release/dock_bridge.node', []],
    ['macos-native-browser-shell/build/Release/native_browser_shell_bridge.node', ['@rpath/libRadiusNativeTabs.dylib']],
    ['macos-native-browser-shell/build/Release/libRadiusNativeTabs.dylib', []],
    ['macos-settings/build/Release/macos_settings_bridge.node', []],
    ['macos-settings/build/Release/libradius-nux-preview.dylib', []],
  ]) {
    const filePath = path.join(resourcesPath, 'native', relativePath)
    mkdirSync(path.dirname(filePath), { recursive: true })
    writeFileSync(filePath, createFixtureMachO(arch, dylibs))
  }

  for (const relativePath of [runtime.bindingPath, runtime.libvipsPath]) {
    const filePath = path.join(resourcesPath, 'app.asar.unpacked', relativePath)
    mkdirSync(path.dirname(filePath), { recursive: true })
    writeFileSync(filePath, 'fake native runtime'.repeat(200))
  }

  for (const relativePath of [
    path.join('out', 'radius-core-extension', 'manifest.json'),
    path.join('out', 'radius-core-extension', 'radius.json'),
    path.join('out', 'radius-core-extension', 'radius-core-contentview-bridge.js'),
    path.join('out', 'radius-core-extension', 'radius-core-contentview-preload.js'),
    path.join('out', 'radius-core-extension', 'radius-core-surface-redirect.js'),
    path.join('out', 'radius-core-extension', 'pages', 'chat', 'index.html'),
    path.join('out', 'radius-core-extension', 'pages', 'terminal', 'index.html'),
    path.join('out', 'radius-core-extension', 'pages', 'diffs', 'index.html'),
    path.join('out', 'radius-core-extension', 'pages', 'files', 'index.html'),
    path.join('out', 'radius-webui-resources', 'manifest.json'),
    path.join('out', 'radius-webui-resources', 'pages', 'chat', 'index.html'),
    path.join('out', 'radius-webui-resources', 'pages', 'terminal', 'index.html'),
    path.join('out', 'radius-webui-resources', 'pages', 'diffs', 'index.html'),
  ]) {
    const filePath = path.join(resourcesPath, 'app.asar.unpacked', relativePath)
    mkdirSync(path.dirname(filePath), { recursive: true })
    writeFileSync(filePath, 'fake Radius Core extension file')
  }


  const extensionRoot = path.join(resourcesPath, 'app.asar.unpacked', 'out', 'radius-core-extension')
  for (const page of ['chat', 'newtab', 'terminal', 'diffs', 'files', 'project-settings']) {
    const pageDirectory = path.join(extensionRoot, 'pages', page)
    mkdirSync(pageDirectory, { recursive: true })
    writeFileSync(
      path.join(pageDirectory, 'index.html'),
      '<!doctype html><script src="../../radius-core-surface-redirect.js"></script>',
    )
  }

  for (const resourceRoot of ['radius-webui-resources']) {
    for (const page of ['chat', 'terminal', 'diffs']) {
      const pageDirectory = path.join(
        resourcesPath,
        'app.asar.unpacked',
        'out',
        resourceRoot,
        'pages',
        page,
      )
      const assetsDirectory = path.join(pageDirectory, 'assets')
      mkdirSync(assetsDirectory, { recursive: true })
      writeFileSync(
        path.join(pageDirectory, 'index.html'),
        '<!doctype html><link rel="stylesheet" href="./assets/index.css"><script type="module" src="./assets/index.js"></script>',
      )
      writeFileSync(path.join(assetsDirectory, 'index.css'), 'body { color: black; }')
      writeFileSync(path.join(assetsDirectory, 'index.js'), 'document.body.dataset.fixture = "ready";')
    }
  }

  const runtimeManifestPath = path.join(resourcesPath, 'agent-runtimes', 'manifest.yaml')
  mkdirSync(path.dirname(runtimeManifestPath), { recursive: true })
  writeFileSync(
    runtimeManifestPath,
    readFileSync(path.join(projectRoot, 'resources', 'agent-binaries.yaml'), 'utf8'),
  )

  const cliRoot = path.join(resourcesPath, 'cli')
  mkdirSync(cliRoot, { recursive: true })
  writeFileSync(path.join(cliRoot, 'radius'), '#!/bin/sh\n'.repeat(20), { mode: 0o755 })
  writeFileSync(path.join(cliRoot, 'radius-node'), '#!/bin/sh\n'.repeat(200), { mode: 0o755 })
  writeFileSync(path.join(cliRoot, 'metadata.json'), `${JSON.stringify({
    package: '@sandbox-technologies/radius-cli',
    version: pinnedRadiusCliVersion(),
    source: 'fixture',
  })}\n`)

  return appPath
}

#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import path from 'node:path'
import ts from 'typescript'
import YAML from 'yaml'
import { projectRoot as defaultProjectRoot } from './app-bundle.mjs'

const electronProvidedPackages = new Set(['electron'])
const internalAliasPrefixes = ['@main/', '@preload/', '@renderer/', '@shared/']
const runtimeExportConditions = new Set([
  'default',
  'development',
  'electron',
  'import',
  'node',
  'node-addons',
  'production',
  'require',
])

const requiredAsarUnpackPackages = new Map([
  ['@earendil-works/pi-coding-agent', 'ships agent runtime files that must be readable outside app.asar'],
  ['@earendil-works/pi-agent-core', 'ships agent runtime files that must be readable outside app.asar'],
  ['@earendil-works/pi-ai', 'ships agent runtime files that must be readable outside app.asar'],
  ['@earendil-works/pi-tui', 'ships terminal runtime files that must be readable outside app.asar'],
  ['@silvia-odwyer/photon-node', 'loads native runtime assets from disk'],
  ['@mariozechner/clipboard', 'loads native runtime assets from disk'],
  ['koffi', 'loads native runtime assets from disk'],
  ['node-pty', 'loads a native .node binding at runtime'],
])

const sharpDarwinRuntimePackages = new Map([
  ['@img/sharp-darwin-arm64', 'provides the sharp native binding for Apple Silicon macOS builds'],
  ['@img/sharp-darwin-x64', 'provides the sharp native binding for Intel macOS builds'],
  ['@img/sharp-libvips-darwin-arm64', 'provides sharp libvips runtime libraries for Apple Silicon macOS builds'],
  ['@img/sharp-libvips-darwin-x64', 'provides sharp libvips runtime libraries for Intel macOS builds'],
])

const buildOnlyPackages = new Map([
  ['@inspector/brand', 'is bundled at build time and ships only filtered assets through extraResources'],
  ['@sandbox-technologies/release-kit', 'must be bundled from its desktop SDK sources instead of shipping the ReleaseKit CLI'],
])

export function validateReleasePackaging(projectRoot = defaultProjectRoot) {
  const errors = []
  const warnings = []

  const packageJsonPath = path.join(projectRoot, 'package.json')
  const builderConfigPath = path.join(projectRoot, 'electron-builder.yml')

  const packageJson = readJson(packageJsonPath)
  const builderConfig = YAML.parse(readText(builderConfigPath)) ?? {}
  const dependencies = packageJson.dependencies ?? {}
  const optionalDependencies = packageJson.optionalDependencies ?? {}
  const devDependencies = packageJson.devDependencies ?? {}

  const files = builderConfig.files ?? []
  const asarUnpack = builderConfig.asarUnpack ?? []
  const runtimeScan = collectRuntimeImports(projectRoot)

  if (!runtimeScan.usedBuildOutput) {
    warnings.push('Build output was not found, so runtime import checks were skipped. Run `pnpm build` before packaging.')
  }

  validateAppIcons({ projectRoot, builderConfig, errors })
  validatePackagingScope({ dependencies, files, errors })
  validateDmgBackground({ projectRoot, builderConfig, errors })
  validateRuntimeDependencies({ runtimePackages: runtimeScan.packages, dependencies, devDependencies, errors })
  validateRuntimeExcludes({ runtimePackages: runtimeScan.packages, files, errors })
  validateRuntimePackageEntrypoints({ projectRoot, runtimePackages: runtimeScan.packages, errors })
  validateAsarUnpack({ projectRoot, runtimePackages: runtimeScan.packages, dependencies, asarUnpack, errors })
  validateSharpRuntimePackaging({ dependencies, optionalDependencies, asarUnpack, errors })

  return {
    errors,
    warnings,
    runtimePackages: [...runtimeScan.packages].sort(),
    usedBuildOutput: runtimeScan.usedBuildOutput,
  }
}

function validatePackagingScope({ dependencies, files, errors }) {
  const normalizedFiles = files.map(normalizePackagePattern)
  const broadNodeModulesPattern = normalizedFiles.find((pattern) => (
    !pattern.startsWith('!') && /^(?:\*\*\/)?node_modules\/\*\*\/?\*?$/u.test(pattern)
  ))
  if (broadNodeModulesPattern) {
    errors.push(
      `electron-builder files must not copy the entire dependency tree: ${broadNodeModulesPattern}. ` +
        'Let electron-builder collect production runtime dependencies instead.',
    )
  }

  const includesAllOut = normalizedFiles.some((pattern) => !pattern.startsWith('!') && pattern === 'out/**')
  const excludesInternalPages = normalizedFiles.some((pattern) => (
    pattern.startsWith('!') && pattern.slice(1).startsWith('out/internal-pages/')
  ))
  if (includesAllOut && !excludesInternalPages) {
    errors.push('electron-builder files must exclude staging-only out/internal-pages/** output.')
  }

  for (const [packageName, reason] of buildOnlyPackages) {
    if (dependencies[packageName]) {
      errors.push(`Build-only package ${packageName} must be in devDependencies because it ${reason}.`)
    }
  }
}

function readJson(filePath) {
  return JSON.parse(readText(filePath))
}

function readText(filePath) {
  return readFileSync(filePath, 'utf8')
}

function validateAppIcons({ projectRoot, builderConfig, errors }) {
  const iconFields = [
    ['mac.icon', builderConfig.mac?.icon],
    ['dmg.icon', builderConfig.dmg?.icon],
  ]

  for (const [fieldName, iconPath] of iconFields) {
    if (!iconPath) {
      errors.push(`${fieldName} must point at the production app icon.`)
      continue
    }

    if (/\bdev\b|radius-dev/i.test(iconPath)) {
      errors.push(`${fieldName} must not use the development icon: ${iconPath}`)
    }

    if (!existsSync(path.resolve(projectRoot, iconPath))) {
      errors.push(`${fieldName} points at a missing file: ${iconPath}`)
    }
  }
}

function validateDmgBackground({ projectRoot, builderConfig, errors }) {
  const backgroundPath = builderConfig.dmg?.background
  if (!backgroundPath) {
    return
  }

  const absoluteBackgroundPath = path.resolve(projectRoot, backgroundPath)
  if (!existsSync(absoluteBackgroundPath)) {
    errors.push(`dmg.background points at a missing file: ${backgroundPath}`)
    return
  }

  const metadata = readPngMetadata(absoluteBackgroundPath)
  if (!metadata) {
    errors.push(`dmg.background must be a readable PNG file: ${backgroundPath}`)
    return
  }

  const windowWidth = Number(builderConfig.dmg.window?.width)
  const windowHeight = Number(builderConfig.dmg.window?.height)
  if (Number.isFinite(windowWidth) && Number.isFinite(windowHeight) &&
      (metadata.width !== windowWidth || metadata.height !== windowHeight)) {
    errors.push(
      `dmg.background is ${metadata.width}x${metadata.height}, but dmg.window is ${windowWidth}x${windowHeight}. ` +
        'Electron Builder sizes a background-backed DMG from the PNG pixel dimensions, so the values must match at 1x scale.',
    )
  }

  if (metadata.dpi && (metadata.dpi.x > 96 || metadata.dpi.y > 96)) {
    errors.push(
      `dmg.background is tagged at ${Math.round(metadata.dpi.x)}x${Math.round(metadata.dpi.y)} DPI. ` +
        'Use a 1x PNG at 72 DPI so Finder and Electron Builder agree on the installer window size.',
    )
  }
}

function readPngMetadata(filePath) {
  const source = readFileSync(filePath)
  const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  if (source.length < 24 ||
      !source.subarray(0, pngSignature.length).equals(pngSignature) ||
      source.readUInt32BE(8) !== 13 ||
      source.toString('ascii', 12, 16) !== 'IHDR') {
    return null
  }

  const width = source.readUInt32BE(16)
  const height = source.readUInt32BE(20)
  let dpi = null

  for (let offset = 8; offset + 12 <= source.length;) {
    const chunkLength = source.readUInt32BE(offset)
    const chunkType = source.toString('ascii', offset + 4, offset + 8)
    const dataOffset = offset + 8
    const nextOffset = dataOffset + chunkLength + 4
    if (nextOffset > source.length) {
      return null
    }

    if (chunkType === 'pHYs' && chunkLength === 9 && source[dataOffset + 8] === 1) {
      const pixelsPerMeterX = source.readUInt32BE(dataOffset)
      const pixelsPerMeterY = source.readUInt32BE(dataOffset + 4)
      dpi = {
        x: pixelsPerMeterX * 0.0254,
        y: pixelsPerMeterY * 0.0254,
      }
    }

    if (chunkType === 'IEND') {
      break
    }
    offset = nextOffset
  }

  return { width, height, dpi }
}

function validateRuntimeDependencies({ runtimePackages, dependencies, devDependencies, errors }) {
  for (const packageName of runtimePackages) {
    if (electronProvidedPackages.has(packageName)) {
      continue
    }

    if (dependencies[packageName]) {
      continue
    }

    if (devDependencies[packageName]) {
      errors.push(`Runtime import ${packageName} is in devDependencies. Move it to dependencies so it is packaged.`)
      continue
    }

    errors.push(`Runtime import ${packageName} is not declared in dependencies.`)
  }
}

function validateRuntimeExcludes({ runtimePackages, files, errors }) {
  for (const packageName of runtimePackages) {
    const excludingPattern = files.find((pattern) => isPackageExcluded(pattern, packageName))
    if (excludingPattern) {
      errors.push(`Runtime import ${packageName} is excluded by electron-builder files pattern: ${excludingPattern}`)
    }
  }
}

function validateRuntimePackageEntrypoints({ projectRoot, runtimePackages, errors }) {
  for (const packageName of runtimePackages) {
    const packageJsonPath = packageJsonPathForPackage(projectRoot, packageName)
    if (!existsSync(packageJsonPath)) {
      continue
    }

    const packageJson = readJson(packageJsonPath)
    const rawTypeScriptEntrypoints = collectRuntimeEntrypointRefs(packageJson)
      .filter((entrypoint) => /\.[cm]?tsx?$/.test(entrypoint) && !/\.d\.[cm]?ts$/.test(entrypoint))

    if (rawTypeScriptEntrypoints.length > 0) {
      errors.push(
        `Runtime import ${packageName} resolves to raw TypeScript entrypoint(s): ${rawTypeScriptEntrypoints.join(', ')}. ` +
          'Bundle it in electron.vite.config.ts or publish JavaScript entrypoints so packaged Electron does not load .ts from node_modules.',
      )
    }
  }
}

function validateAsarUnpack({ projectRoot, runtimePackages, dependencies, asarUnpack, errors }) {
  for (const [packageName, reason] of requiredAsarUnpackPackages.entries()) {
    if (!shouldRequireAsarUnpack(projectRoot, packageName, runtimePackages, dependencies)) {
      continue
    }

    if (!hasPackagePattern(asarUnpack, packageName)) {
      errors.push(`electron-builder asarUnpack must include node_modules/${packageName}/** because it ${reason}.`)
    }
  }
}

function validateSharpRuntimePackaging({ dependencies, optionalDependencies, asarUnpack, errors }) {
  if (!dependencies.sharp && !optionalDependencies.sharp) {
    return
  }

  for (const [packageName, reason] of sharpDarwinRuntimePackages.entries()) {
    if (!dependencies[packageName] && !optionalDependencies[packageName]) {
      errors.push(`sharp runtime support must declare optionalDependency ${packageName} because it ${reason}.`)
    }

    if (!hasPackagePattern(asarUnpack, packageName)) {
      errors.push(`electron-builder asarUnpack must include node_modules/${packageName}/** because it ${reason}.`)
    }
  }
}

function shouldRequireAsarUnpack(projectRoot, packageName, runtimePackages, dependencies) {
  return runtimePackages.has(packageName) || Boolean(dependencies[packageName]) || existsSync(packageJsonPathForPackage(projectRoot, packageName))
}

function packageJsonPathForPackage(projectRoot, packageName) {
  return path.join(projectRoot, 'node_modules', ...packageName.split('/'), 'package.json')
}

function collectRuntimeEntrypointRefs(packageJson) {
  const refs = new Set()

  if (typeof packageJson.main === 'string') {
    refs.add(packageJson.main)
  }

  collectExportRefs(packageJson.exports, refs)
  return [...refs]
}

function collectExportRefs(value, refs, keyName = '') {
  if (!value) {
    return
  }

  if (typeof value === 'string') {
    if (isRuntimeExportRefKey(keyName)) {
      refs.add(value)
    }
    return
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      collectExportRefs(item, refs, keyName)
    }
    return
  }

  if (typeof value === 'object') {
    for (const [childKey, childValue] of Object.entries(value)) {
      collectExportRefs(childValue, refs, childKey)
    }
  }
}

function isRuntimeExportRefKey(keyName) {
  return (
    keyName === '' ||
    keyName === '.' ||
    keyName.startsWith('./') ||
    runtimeExportConditions.has(keyName)
  )
}

function collectRuntimeImports(projectRoot) {
  const outputDirs = [
    path.join(projectRoot, 'out/main'),
    path.join(projectRoot, 'out/preload'),
  ].filter((dirPath) => existsSync(dirPath))

  const packages = new Set()
  for (const dir of outputDirs) {
    for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.[cm]?js$/.test(entry.name)) continue
      const source = readText(path.join(entry.parentPath, entry.name))
      // Scan JS imports, re-exports and require() without building a type graph.
      const { importedFiles } = ts.preProcessFile(source, true, true)
      for (const { fileName } of importedFiles) {
        const name = toRuntimePackageName(fileName)
        if (name) packages.add(name)
      }
    }
  }
  return { packages, usedBuildOutput: outputDirs.length > 0 }
}

function toRuntimePackageName(specifier) {
  if (!specifier || specifier.startsWith('.') || specifier.startsWith('/') || specifier.includes('\0')) {
    return null
  }

  if (/^(data|file|https?):/.test(specifier)) {
    return null
  }

  if (internalAliasPrefixes.some((prefix) => specifier.startsWith(prefix))) {
    return null
  }

  if (isBuiltin(specifier)) return null

  if (specifier.startsWith('@')) {
    const [scope, packageName] = specifier.split('/')
    return packageName ? `${scope}/${packageName}` : specifier
  }

  return specifier.split('/')[0]
}

function isPackageExcluded(pattern, packageName) {
  const normalizedPattern = normalizePackagePattern(pattern)
  if (!normalizedPattern.startsWith('!')) return false
  const excluded = normalizedPattern.slice(1).replace(/^\*\*\//, '')
  const packagePath = `node_modules/${packageName}`
  // Excluding docs, source maps, or unused execution providers does not remove
  // the runtime package. Its remaining load path is checked by runtime smoke tests.
  return ['', '/', '/*', '/**', '/**/*'].some(suffix => excluded === packagePath + suffix)
}

function hasPackagePattern(patterns, packageName) {
  const packagePath = `node_modules/${packageName}/`
  return patterns.some((pattern) => normalizePackagePattern(pattern).includes(packagePath))
}

function normalizePackagePattern(pattern) {
  return pattern.replace(/\\/g, '/').replace(/^['"]|['"]$/g, '')
}

function printResult(result) {
  for (const warning of result.warnings) {
    console.warn(`Warning: ${warning}`)
  }

  if (result.errors.length > 0) {
    console.error('Release packaging lint failed:')
    for (const error of result.errors) {
      console.error(`  - ${error}`)
    }
    process.exitCode = 1
    return
  }

  console.log(`Release packaging lint passed (${result.runtimePackages.length} runtime packages checked).`)
}

if (import.meta.main ?? (process.argv[1] === import.meta.filename)) {
  printResult(validateReleasePackaging(defaultProjectRoot))
}

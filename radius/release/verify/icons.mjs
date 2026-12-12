#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { projectRoot, assertFile, resolveAppPath } from '../app-bundle.mjs'

const workspaceRoot = path.resolve(projectRoot, '..')
const prodIconPath = path.join(projectRoot, 'resources', 'build', 'icons', 'radius-prod.icns')
const prodIconPngPath = path.join(projectRoot, 'resources', 'build', 'icons', 'radius-prod.png')
const devIconPath = path.join(projectRoot, 'resources', 'build', 'icons', 'radius-dev.icns')
const devIconPngPath = path.join(projectRoot, 'resources', 'build', 'icons', 'radius-dev.png')
const cobaltIconPngPath = path.join(projectRoot, 'assets', 'app-icons', 'cobalt.png')
const defaultIconPngPath = path.join(projectRoot, 'assets', 'app-icons', 'default.png')
const brandIconPngPath = path.join(workspaceRoot, 'packages', 'brand', 'src', 'assets', 'icons', 'app-icon.png')

function fail(message) {
  console.error(`Icon verification failed: ${message}`)
  process.exit(1)
}

// The bundle ICNS is checked separately against the source production icon.
// Check the *packaged* runtime PNGs too: source files can agree even when a
// prepackaged app contains an older Dock icon or updater image.
function verifyPackagedIconAssets(resourcesPath, expectedPng) {
  for (const relativePath of [
    'icons/radius-prod.png',
    'assets/app-icons/cobalt.png',
    'assets/app-icons/default.png',
  ]) {
    const filePath = path.join(resourcesPath, relativePath)
    if (!readFileSync(filePath).equals(expectedPng)) {
      throw new Error(`Packaged icon ${relativePath} does not match the production app icon`)
    }
  }
}

function readBundleIconName(infoPlistPath) {
  try {
    return execFileSync('/usr/bin/plutil', [
      '-extract',
      'CFBundleIconFile',
      'raw',
      '-o',
      '-',
      infoPlistPath,
    ], { encoding: 'utf8' }).trim()
  } catch {
    const plist = readFileSync(infoPlistPath, 'utf8')
    const match = plist.match(/<key>CFBundleIconFile<\/key>\s*<string>([^<]+)<\/string>/)
    return match?.[1]?.trim() ?? ''
  }
}

async function assertProductionIconSource() {
  assertFile(prodIconPath, 'production source icon', 1024)
  assertFile(prodIconPngPath, 'production source PNG icon', 1024)
  assertFile(devIconPath, 'development source icon', 1024)
  assertFile(devIconPngPath, 'development source PNG icon', 1024)
  assertFile(brandIconPngPath, 'brand app icon source', 1024)

  assertFile(cobaltIconPngPath, 'Cobalt Enamel runtime icon', 1024)
  assertFile(defaultIconPngPath, 'legacy default runtime icon', 1024)
  const expected = readFileSync(cobaltIconPngPath)
  const websiteIconPath = path.join(workspaceRoot, 'website/src/app/(marketing)/icon.png')
  const iconCopies = [
    brandIconPngPath,
    defaultIconPngPath,
    path.join(projectRoot, 'src/renderer/assets/brand/app-icon.png'),
    ...(existsSync(websiteIconPath) ? [websiteIconPath] : []),
  ]
  for (const copy of iconCopies) {
    if (!readFileSync(copy).equals(expected)) fail(`${copy} does not match Cobalt Enamel`)
  }
  const actual = readFileSync(prodIconPngPath)
  if (!actual.equals(expected)) {
    fail(`${prodIconPngPath} does not match the Cobalt Enamel runtime icon at ${cobaltIconPngPath}`)
  }

  if (!readFileSync(devIconPngPath).equals(actual)) {
    fail(`${devIconPngPath} does not match the production PNG at ${prodIconPngPath}`)
  }

  if (!readFileSync(devIconPath).equals(readFileSync(prodIconPath))) {
    fail(`${devIconPath} does not match the production ICNS at ${prodIconPath}`)
  }

  const metadata = await sharp(prodIconPngPath).metadata()
  if (metadata.width !== 1024 || metadata.height !== 1024) {
    fail(`production PNG must be 1024x1024, got ${metadata.width}x${metadata.height}`)
  }

  // Verify the embedded 1024px rendition, not just matching prod/dev files:
  // otherwise both ICNS files could retain the old artwork while PNGs change.
  const icns = readFileSync(prodIconPath)
  if (icns.toString('ascii', 0, 4) !== 'icns' || icns.readUInt32BE(4) !== icns.length) fail('invalid production ICNS header')
  let master
  for (let offset = 8; offset + 8 <= icns.length;) {
    const size = icns.readUInt32BE(offset + 4)
    if (size < 8 || offset + size > icns.length) fail('invalid production ICNS rendition')
    if (icns.toString('ascii', offset, offset + 4) === 'ic10') master = icns.subarray(offset + 8, offset + size)
    offset += size
  }
  if (!master) fail('production ICNS has no 1024px rendition')
  const expectedPixels = await sharp(expected).ensureAlpha().raw().toBuffer()
  const { data: actualPixels, info } = await sharp(master).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  if (info.width !== 1024 || info.height !== 1024 || !actualPixels.equals(expectedPixels)) {
    fail('production ICNS does not match the Cobalt Enamel runtime artwork')
  }
}

async function verifyMacAppIcon(appPath) {
  const infoPlistPath = path.join(appPath, 'Contents', 'Info.plist')
  const resourcesPath = path.join(appPath, 'Contents', 'Resources')

  await assertProductionIconSource()
  assertFile(infoPlistPath, 'Info.plist')

  if (!existsSync(resourcesPath) || !statSync(resourcesPath).isDirectory()) {
    fail(`Resources directory is missing at ${resourcesPath}`)
  }

  const iconName = readBundleIconName(infoPlistPath)
  if (!iconName) {
    fail('CFBundleIconFile is missing from Info.plist')
  }

  const iconCandidates = [
    path.join(resourcesPath, iconName),
    path.extname(iconName) ? null : path.join(resourcesPath, `${iconName}.icns`),
  ].filter(Boolean)

  const packagedIconPath = iconCandidates.find((candidate) => existsSync(candidate))
  if (!packagedIconPath) {
    fail(`CFBundleIconFile points to ${iconName}, but no matching icon was found in ${resourcesPath}`)
  }

  assertFile(packagedIconPath, 'packaged macOS app icon', 1024)

  const expected = readFileSync(prodIconPath)
  const actual = readFileSync(packagedIconPath)
  if (!actual.equals(expected)) {
    fail(`${packagedIconPath} does not match ${prodIconPath}`)
  }

  verifyPackagedIconAssets(resourcesPath, readFileSync(prodIconPngPath))

  console.log(`Verified packaged Radius app icon: ${path.relative(projectRoot, packagedIconPath)} (${iconName})`)
}

const args = process.argv.slice(2)
if (args.includes('--resources-only')) {
  await assertProductionIconSource()
  console.log('Verified Radius production source icon.')
  process.exit(0)
}

const appPathOrDirectory = args[0]
if (!appPathOrDirectory) {
  fail('usage: node release/verify/icons.mjs <path-to-Radius.app-or-output-dir> or --resources-only')
}

await verifyMacAppIcon(resolveAppPath(appPathOrDirectory))

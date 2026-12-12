#!/usr/bin/env node
import { parseArgs } from 'node:util'

import { createHash } from 'node:crypto'
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { spawnSync } from 'node:child_process'
import { compact, normalizeArch, readElectronPackageMetadata, debugArchiveName } from './electron.mjs'

const DOWNLOAD_ATTEMPTS = 3
const DOWNLOAD_TIMEOUT_MS = 120_000
const FRAMEWORK_DSYM_DWARF = 'Electron Framework.dSYM/Contents/Resources/DWARF/Electron Framework'

function usage() {
  return [
    'Usage: node release/symbols/download-electron.mjs <output-dir> --arch <arm64|x64> [options]',
    '',
    'Options:',
    '  --archive <path>           Extract a local archive instead of downloading it.',
    '  --electron-version <value> Override the installed Electron package version.',
    '  --mirror <url>             Override the installed Electron package mirror.',
    '  --dry-run                  Print the resolved artifact without downloading it.',
  ].join('\n')
}

function ensureTrailingSlash(value) {
  return value.endsWith('/') ? value : `${value}/`
}

function resolveArtifact({ arch, versionOverride, mirrorOverride }) {
  let metadata = {}
  if (!versionOverride || !mirrorOverride) metadata = readElectronPackageMetadata()

  const version = compact(versionOverride) || compact(metadata.version)
  const mirror = compact(mirrorOverride) || compact(metadata.releaseKitElectronMirror)
  if (!version) throw new Error('The installed Electron package does not declare a version.')
  if (!mirror) throw new Error('The installed Electron package does not declare a releaseKitElectronMirror.')

  const artifactName = debugArchiveName(version, arch)
  const releaseBaseUrl = new URL(`v${version}/`, ensureTrailingSlash(mirror))
  return {
    artifactName,
    artifactUrl: new URL(artifactName, releaseBaseUrl).href,
    checksumUrl: new URL('SHASUMS256.txt', releaseBaseUrl).href,
    mirror: ensureTrailingSlash(mirror),
    version,
  }
}

async function fetchWithRetry(url, description) {
  let lastError
  for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt += 1) {
    try {
      const response = await globalThis.fetch(url, {
        redirect: 'follow',
        signal: globalThis.AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      })
      if (!response.ok) throw new Error(`${description} returned HTTP ${response.status}.`)
      return response
    } catch (error) {
      lastError = error
      if (attempt < DOWNLOAD_ATTEMPTS) await delay(1_000 * attempt)
    }
  }
  throw lastError
}

async function expectedChecksum(checksumUrl, artifactName) {
  const response = await fetchWithRetry(checksumUrl, 'Electron checksum manifest')
  const contents = await response.text()
  for (const line of contents.split(/\r?\n/)) {
    const match = /^([a-fA-F0-9]{64})\s+\*?(.+)$/.exec(line.trim())
    if (match?.[2] === artifactName) return match[1].toLowerCase()
  }
  throw new Error(`Electron checksum manifest does not contain ${artifactName}.`)
}

async function downloadArchive(url, destination) {
  let lastError
  for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt += 1) {
    rmSync(destination, { force: true })
    try {
      const response = await fetchWithRetry(url, 'Electron dSYM archive')
      if (!response.body) throw new Error('Electron dSYM archive response did not include a body.')
      await pipeline(Readable.fromWeb(response.body), createWriteStream(destination, { flags: 'wx' }))
      return
    } catch (error) {
      lastError = error
      if (attempt < DOWNLOAD_ATTEMPTS) await delay(1_000 * attempt)
    }
  }
  rmSync(destination, { force: true })
  throw lastError
}

async function sha256(filePath) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath)) hash.update(chunk)
  return hash.digest('hex')
}

function listArchiveEntries(archivePath) {
  const tar = compact(process.env.TAR_BIN) || 'tar'
  const result = spawnSync(tar, ['-tJf', archivePath], { encoding: 'utf8' })
  if (result.status !== 0) {
    throw new Error(`Unable to inspect Electron dSYM archive: ${result.stderr.trim() || `exit ${result.status}`}`)
  }
  return result.stdout.split(/\r?\n/).map((entry) => entry.trim()).filter(Boolean)
}

function normalizedArchiveEntry(entry) {
  return path.posix.normalize(entry.replace(/^\.\//, '').replace(/\/$/, ''))
}

function validateArchiveEntries(entries) {
  for (const entry of entries) {
    const normalized = normalizedArchiveEntry(entry)
    if (path.isAbsolute(normalized) || normalized === '..' || normalized.startsWith('../')) {
      throw new Error(`Electron dSYM archive contains an unsafe path: ${entry}`)
    }
  }
  if (!entries.some((entry) => normalizedArchiveEntry(entry) === FRAMEWORK_DSYM_DWARF)) {
    throw new Error(`Electron dSYM archive is missing ${FRAMEWORK_DSYM_DWARF}.`)
  }
}

function extractArchive(archivePath, outputDir) {
  const tar = compact(process.env.TAR_BIN) || 'tar'
  const result = spawnSync(tar, ['-xJf', archivePath, '-C', outputDir], { encoding: 'utf8' })
  if (result.status !== 0) {
    throw new Error(`Unable to extract Electron dSYM archive: ${result.stderr.trim() || `exit ${result.status}`}`)
  }
}

async function main() {
  const { values, positionals: argv } = parseArgs({
    allowPositionals: true,
    options: {
      'archive': { type: 'string' },
      'electron-version': { type: 'string' },
      'mirror': { type: 'string' },
      'arch': { type: 'string' },
      'dry-run': { type: 'boolean' },
      'help': { type: 'boolean', short: 'h' },
    },
  })
  const dryRun = values['dry-run']
  const localArchive = values['archive']
  const versionOverride = values['electron-version']
  const mirrorOverride = values['mirror']
  const archOption = values['arch']

  if (values.help) {
    console.log(usage())
    return
  }

  const arch = normalizeArch(archOption)

  const outputArg = argv[0]
  if (!outputArg) throw new Error(usage())
  if (argv.length > 1) throw new Error(`Unexpected argument: ${argv[1]}`)

  const outputDir = path.resolve(outputArg)
  const artifact = resolveArtifact({ arch, versionOverride, mirrorOverride })
  const archivePath = localArchive
    ? path.resolve(localArchive)
    : path.join(outputDir, `.${artifact.artifactName}.download`)

  if (dryRun) {
    console.log(`[radius:electron-debug-files] dry run arch=${arch} version=${artifact.version} artifact=${localArchive ? archivePath : artifact.artifactUrl}`)
    return
  }

  mkdirSync(outputDir, { recursive: true })
  const expectedFrameworkDwarf = path.join(outputDir, ...FRAMEWORK_DSYM_DWARF.split('/'))
  if (existsSync(expectedFrameworkDwarf)) {
    throw new Error(`Electron debug-file output already contains ${FRAMEWORK_DSYM_DWARF}.`)
  }

  let expected
  if (localArchive) {
    if (!existsSync(archivePath)) throw new Error(`Electron dSYM archive not found: ${archivePath}`)
  } else {
    const downloadResults = await Promise.all([
      expectedChecksum(artifact.checksumUrl, artifact.artifactName),
      downloadArchive(artifact.artifactUrl, archivePath),
    ])
    expected = downloadResults[0]
  }

  const actual = await sha256(archivePath)
  if (expected && actual !== expected) {
    throw new Error(`Electron dSYM archive checksum mismatch: expected ${expected}, received ${actual}.`)
  }

  const entries = listArchiveEntries(archivePath)
  validateArchiveEntries(entries)
  extractArchive(archivePath, outputDir)
  if (!existsSync(expectedFrameworkDwarf)) {
    throw new Error(`Extracted Electron debug files are missing ${FRAMEWORK_DSYM_DWARF}.`)
  }

  writeFileSync(path.join(outputDir, 'electron-debug-files.json'), `${JSON.stringify({
    schemaVersion: 1,
    version: artifact.version,
    arch,
    artifactName: artifact.artifactName,
    sha256: actual,
    source: localArchive ? archivePath : artifact.artifactUrl,
  }, null, 2)}\n`)

  if (!localArchive) rmSync(archivePath, { force: true })
  console.log(`[radius:electron-debug-files] ready arch=${arch} version=${artifact.version} output=${outputDir}`)
}

main().catch((error) => {
  console.error(`[radius:electron-debug-files] ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})

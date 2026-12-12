import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

export function compact(value) {
  const trimmed = String(value ?? '').trim()
  return trimmed || undefined
}

export function normalizeArch(value) {
  const arch = compact(value)?.toLowerCase()
  if (arch === 'arm64' || arch === 'arm64e' || arch === 'aarch64') return 'arm64'
  if (arch === 'x64' || arch === 'x86_64' || arch === 'amd64') return 'x64'
  throw new Error(`Unsupported native debug-file architecture: ${value ?? '(missing)'}.`)
}

export function readElectronPackageMetadata() {
  return require('@sandbox-technologies/electron/package.json')
}

export function debugArchiveName(version, arch) {
  return `electron-v${version}-darwin-${arch}-dsym.tar.xz`
}

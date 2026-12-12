import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'

export const projectRoot = path.resolve(import.meta.dirname, '..')

export const sharpRuntimeByArch = {
  arm64: {
    bindingPackage: '@img/sharp-darwin-arm64',
    bindingPath: path.join('node_modules', '@img', 'sharp-darwin-arm64', 'lib', 'sharp-darwin-arm64.node'),
    libvipsPackage: '@img/sharp-libvips-darwin-arm64',
    libvipsPath: path.join('node_modules', '@img', 'sharp-libvips-darwin-arm64', 'lib', 'libvips-cpp.8.17.3.dylib'),
  },
  x64: {
    bindingPackage: '@img/sharp-darwin-x64',
    bindingPath: path.join('node_modules', '@img', 'sharp-darwin-x64', 'lib', 'sharp-darwin-x64.node'),
    libvipsPackage: '@img/sharp-libvips-darwin-x64',
    libvipsPath: path.join('node_modules', '@img', 'sharp-libvips-darwin-x64', 'lib', 'libvips-cpp.8.17.3.dylib'),
  },
}

export function assertFile(filePath, label, minBytes = 1) {
  if (!existsSync(filePath)) {
    throw new Error(`${label} is missing at ${filePath}`)
  }

  const stat = statSync(filePath)
  if (!stat.isFile()) {
    throw new Error(`${label} is not a file at ${filePath}`)
  }

  if (stat.size < minBytes) {
    throw new Error(`${label} is unexpectedly small (${stat.size} bytes) at ${filePath}`)
  }

  return stat
}

function findAppBundles(root, depth = 2) {
  if (depth < 0 || !existsSync(root)) return []

  const stat = statSync(root)
  if (stat.isDirectory() && root.endsWith('.app')) {
    return [root]
  }

  if (!stat.isDirectory()) return []

  const bundles = []
  for (const entry of readdirSync(root)) {
    const child = path.join(root, entry)
    if (entry.endsWith('.app') && statSync(child).isDirectory()) {
      bundles.push(child)
      continue
    }
    if (depth > 0) {
      bundles.push(...findAppBundles(child, depth - 1))
    }
  }
  return bundles
}

export function resolveAppPath(inputPath) {
  const resolved = path.resolve(projectRoot, inputPath)
  if (!existsSync(resolved)) {
    throw new Error(`app path does not exist: ${resolved}`)
  }

  if (resolved.endsWith('.app') && statSync(resolved).isDirectory()) {
    return resolved
  }

  const bundles = findAppBundles(resolved)
  if (bundles.length === 0) {
    throw new Error(`no .app bundle found under ${resolved}`)
  }
  if (bundles.length > 1) {
    throw new Error(`multiple .app bundles found under ${resolved}: ${bundles.join(', ')}`)
  }
  return bundles[0]
}

export function pinnedRadiusCliVersion() {
  const manifest = JSON.parse(readFileSync(path.join(projectRoot, 'package.json'), 'utf8'))
  const raw = manifest.dependencies?.['@sandbox-technologies/radius-cli']
    ?? manifest.devDependencies?.['@sandbox-technologies/radius-cli']
  const version = typeof raw === 'string' ? raw.replace(/^workspace:/u, '') : ''
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(version)) {
    throw new Error('Radius package.json must pin an exact @sandbox-technologies/radius-cli version')
  }
  return version
}

import { runtimeHost } from '../../lib/runtime-host'
import { join, resolve } from 'node:path'
import { prependExecutableDirectory } from './radius-cli-path-utils.ts'

export function resolveBundledRadiusCliDirectory(): string {
  const { root, packaged, resources: resourcesPath } = runtimeHost()
  if (packaged) {
    if (!resourcesPath) throw new Error('Electron resourcesPath is unavailable.')
    return join(resourcesPath, 'cli')
  }
  return resolve(root, '..', 'packages', 'radius-cli', 'dist')
}

export function resolveBundledRadiusCliLauncherPath(): string {
  return join(resolveBundledRadiusCliDirectory(), 'radius')
}

export function resolveBundledRadiusCliMetadataPath(): string {
  return runtimeHost().packaged
    ? join(resolveBundledRadiusCliDirectory(), 'metadata.json')
    : resolve(resolveBundledRadiusCliDirectory(), '..', 'package.json')
}

export function radiusCliEnvironment(basePath = process.env.PATH ?? ''): Record<string, string> {
  return {
    PATH: prependExecutableDirectory(resolveBundledRadiusCliDirectory(), basePath),
    RADIUS_CLI_DISTRIBUTION: 'app',
  }
}

export function radiusCliTerminalEnvironment(): Record<string, string> {
  return radiusCliEnvironment()
}

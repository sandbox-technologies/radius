import * as electron from 'electron'
import { join, resolve } from 'node:path'
import { prependExecutableDirectory } from './radius-cli-path-utils.ts'

// A detached worker uses the installation it was launched from.
export function runtimeInstallation() {
  if (process.env.RADIUSD_APP_PATH) return {
    root: process.env.RADIUSD_APP_PATH,
    packaged: process.env.RADIUSD_PACKAGED === '1',
    resources: process.env.RADIUSD_RESOURCES,
  }
  const app = Reflect.get(electron, 'app') as Electron.App
  return { root: app.getAppPath(), packaged: app.isPackaged, resources: process.resourcesPath }
}

export function resolveBundledRadiusCliDirectory(): string {
  const { root, packaged, resources: resourcesPath } = runtimeInstallation()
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
  return runtimeInstallation().packaged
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

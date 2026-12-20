import { homedir } from 'node:os'
import { join } from 'node:path'

export interface RuntimeHostConfig {
  root: string
  packaged: boolean
  resources?: string
  userDataPath: string
  nodeExecutable: string
  databasePath?: string
}

// Only process entry points select installation and profile paths. A worker
// launched by a packaged app must keep using that installation after UI exit.
let host: Readonly<RuntimeHostConfig> | undefined

export function initializeRuntimeHost(config: RuntimeHostConfig) {
  if (host) throw Error('Runtime host already initialized')
  host = Object.freeze(config)
}

export function runtimeHost(): Readonly<RuntimeHostConfig> {
  return host ?? {
    root: process.cwd(),
    packaged: false,
    nodeExecutable: process.execPath,
    userDataPath: process.env.RADIUS_USER_DATA_PATH || join(homedir(), '.browser-shell'),
  }
}

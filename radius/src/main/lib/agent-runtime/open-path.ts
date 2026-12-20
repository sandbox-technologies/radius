import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { isAbsolute } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

export async function openFileInRadiusTab(
  targetPath: string,
  openUrl: (url: string) => Promise<void> | void,
): Promise<void> {
  if (typeof targetPath !== 'string' || !isAbsolute(targetPath)) {
    throw new Error('Radius file tabs require an absolute file path.')
  }
  await openUrl(pathToFileURL(targetPath).href)
}

type ElectronShell = {
  openPath(targetPath: string): Promise<string>
  openExternal?(targetUrl: string): Promise<void>
}

type OpenPathSpawn = (
  command: string,
  args: string[],
  options: SpawnOptions,
) => ChildProcess

type OpenPathOptions = {
  platform?: NodeJS.Platform
  loadElectronShell?: () => Promise<ElectronShell | null>
  spawn?: OpenPathSpawn
}

export function systemOpenCommandForPath(
  targetPath: string,
  platform: NodeJS.Platform = process.platform,
): { command: string; args: string[] } {
  if (platform === 'darwin') {
    return { command: 'open', args: [targetPath] }
  }
  if (platform === 'win32') {
    return { command: 'cmd', args: ['/c', 'start', '', targetPath] }
  }
  return { command: 'xdg-open', args: [targetPath] }
}

let desktopShell: ElectronShell | undefined

export function setDesktopShell(shell: ElectronShell) {
  desktopShell = shell
}

function openPathWithSystemCommand(targetPath: string, options: OpenPathOptions): Promise<void> {
  const { command, args } = systemOpenCommandForPath(targetPath, options.platform)
  const spawnProcess = options.spawn ?? spawn

  return new Promise((resolve, reject) => {
    const child = spawnProcess(command, args, {
      stdio: 'ignore',
      windowsHide: true,
    })
    let settled = false
    const settle = (callback: () => void): void => {
      if (settled) return
      settled = true
      callback()
    }

    child.once('error', (error) => {
      settle(() => {
        reject(new Error(`Unable to open ${targetPath}: ${error.message}`))
      })
    })
    child.once('close', (code, signal) => {
      settle(() => {
        if (code === 0) {
          resolve()
          return
        }
        const suffix = signal ? `signal ${signal}` : `exit code ${code ?? 'unknown'}`
        reject(new Error(`Unable to open ${targetPath}: ${command} finished with ${suffix}.`))
      })
    })
  })
}

export async function openPathInDefaultApp(
  targetPath: string,
  options: OpenPathOptions = {},
): Promise<void> {
  const electronShell = options.loadElectronShell ? await options.loadElectronShell() : desktopShell
  if (electronShell) {
    const openError = await electronShell.openPath(targetPath)
    if (openError) {
      throw new Error(openError)
    }
    return
  }

  await openPathWithSystemCommand(targetPath, options)
}

export async function openUrlInDefaultBrowser(
  targetUrl: string,
  options: OpenPathOptions = {},
): Promise<void> {
  const electronShell = options.loadElectronShell ? await options.loadElectronShell() : desktopShell
  if (electronShell?.openExternal) {
    await electronShell.openExternal(targetUrl)
    return
  }

  await openPathWithSystemCommand(targetUrl, options)
}

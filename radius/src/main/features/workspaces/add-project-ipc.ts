import { BrowserWindow, dialog, ipcMain, nativeTheme, shell, type WebContents } from 'electron'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { addRemoteMachine, listRemoteMachines, listSshHosts, savedTargetFor, type RemoteMachine } from '@sandbox-technologies/radius-cli/machines'

import { resolveBundledRadiusCliLauncherPath } from '@main/features/cli/radius-cli-paths'
import { getNativeBrowserShellIdForWebContents } from '@main/features/native-shell/native-browser-shell'
import { getNativeBrowserShellBridge } from '@main/features/native-shell/native-browser-shell-bridge'
import { profileSpaceHost } from '@main/features/profiles/window-manager/profile-space-presentation'
import { createFolderForNewProject } from '@main/lib/chat/chat-folder-name.ts'
import { isRadiusManagedProjectFolder } from '@main/lib/chat/project-folder'
import { duringNativeModal } from '@main/lib/observability/native-modal-interval'
import { forgetRecentWorkspace } from './recent-workspaces-service'
import { readComputerKind } from '@main/lib/remote-macs/computer-kind.ts'
import { listFoldersOnHost } from '@main/lib/remote-macs/destination.ts'
import { FolderBrowser } from '@main/lib/remote-macs/folder-browser.ts'
import { cloudVmController } from '@main/features/cloud-agents/cloud-vm-controller'
import { findRemoteHost, isCloudVmTarget, shellQuote } from '@main/lib/remote-macs/host.ts'
import { ensureRemoteProjectFolder, remoteProjectLabel, remoteProjectPath } from '@main/lib/remote-macs/remote-project.ts'
import type { BrowserShellPickProjectDirectoryResponse } from '@shared/chat/contracts'
import {
  ADD_PROJECT_CHOOSE_CHANNEL,
  WORKSPACE_CLOSE_PROJECT_CHANNEL,
  parseAddProjectDialogEvent,
  type AddProjectDialogComputerKind,
  type BrowserShellChooseProjectResponse,
  type BrowserShellCloseProjectRequest,
  type BrowserShellCloseProjectResponse,
} from '@shared/workspaces/add-project'
import { normalizeProjectRootPath } from '@shared/workspaces/project-record'

import { runAddProjectDialog, type AddProjectChoice, type AddProjectDialogDependencies } from './add-project-dialog'

/** The macOS folder picker, as a sheet on the window that asked. */
export async function pickProjectDirectory(sender: WebContents): Promise<BrowserShellPickProjectDirectoryResponse> {
  const sourceWindow = BrowserWindow.fromWebContents(sender) ?? BrowserWindow.getFocusedWindow()
  // Sheets belong to the visible host, not the retained Space runtime.
  const window = sourceWindow ? profileSpaceHost(sourceWindow) : null
  const options = {
    title: 'Choose Project for Chat',
    buttonLabel: 'Open',
    properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'>,
  }
  const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
  if (result.canceled || result.filePaths.length === 0) return { success: false, path: null }
  return { success: true, path: result.filePaths[0] }
}

/**
 * `radius` as a person can type it in a terminal: the bare word where it is on
 * their PATH (Radius links it there), else the copy inside this app.
 */
function radiusCommandForTerminal(): string {
  const linked = ['/usr/local/bin/radius', join(homedir(), '.local', 'bin', 'radius')].some((path) => existsSync(path))
  return linked ? 'radius' : shellQuote(resolveBundledRadiusCliLauncherPath())
}

/** What each Mac has said it is, kept while Radius runs: a Mac does not change kind. This Mac is under ''. */
const computerKinds = new Map<string, AddProjectDialogComputerKind>()
const computerKindsAsked = new Set<string>()

/** Lists both manually paired SSH Macs and active Radius Cloud Macs for the Add Project dialog. */
function listDialogMachines(): RemoteMachine[] {
  const sshMachines = listRemoteMachines()
  if (!cloudVmController.isAccountEnabled()) return sshMachines
  const cloudHosts = cloudVmController.getCachedCloudHosts()
  const cloudMachines: RemoteMachine[] = cloudHosts.map((host) => ({
    name: host.displayName ?? host.name,
    target: host.target,
    machineId: host.cloudVmId ?? host.target,
    hostname: 'Radius Cloud Mac',
    user: '',
    arch: 'arm64',
    osVersion: '',
    cliVersion: '',
    appVersion: null,
    addedAt: '',
    lastSeenAt: '',
  }))
  return [...cloudMachines, ...sshMachines]
}

/** Asks this Mac and each added one what kind of Mac it is, once, and says when one has answered. */
function learnComputerKinds(machines: RemoteMachine[], onLearned: () => void): void {
  const ask = (key: string, place: Parameters<typeof readComputerKind>[0]): void => {
    if (computerKindsAsked.has(key)) return
    computerKindsAsked.add(key)
    void readComputerKind(place).then((kind) => {
      if (!kind) {
        // It could not be asked this time: asked again the next time the card opens.
        computerKindsAsked.delete(key)
        return
      }
      computerKinds.set(key, kind)
      onLearned()
    }).catch(() => { computerKindsAsked.delete(key) })
  }
  ask('', null)
  if (cloudVmController.isEnabled()) {
    void cloudVmController.listVms().then(() => { onLearned() }).catch(() => {})
  }
  for (const machine of machines) {
    if (isCloudVmTarget(machine.target)) continue
    const host = findRemoteHost(machine.name)
    if (host) ask(machine.machineId, host)
  }
}

/**
 * What one showing of the card needs. `close` ends the connections it kept
 * open to the person's other Macs.
 */
function addProjectDialogDependencies(sender: WebContents): { dependencies: AddProjectDialogDependencies; close: () => void } {
  // One connection to each Mac whose folders are looked at, kept while the card is up:
  // walking folders is then a few milliseconds a step, where a new ssh connection each time is a wait each time.
  const browsers = new Map<string, FolderBrowser>()
  let closed = false
  const foldersOn = async (machine: string, path: string): ReturnType<AddProjectDialogDependencies['listFolders']> => {
    if (closed) return { ok: false, message: 'Cancelled.' }
    const host = findRemoteHost(machine)
    if (!host) return { ok: false, message: `"${machine}" is no longer available.` }
    if (host.cloudVmId && host.cloudVmState === 'stopped') {
      try {
        await cloudVmController.wakeVm(host.cloudVmId)
      } catch (error) {
        return {
          ok: false,
          message: `Could not wake ${host.name}: ${error instanceof Error ? error.message : String(error)}`,
        }
      }
    }
    if (closed) return { ok: false, message: 'Cancelled.' }
    // Keyed by the Mac that was added, so a name that comes to mean another Mac gets a connection of its own.
    const key = `${host.name}\0${host.target}\0${host.machineId ?? host.cloudVmId ?? ''}`
    let browser = browsers.get(key)
    if (!browser) {
      browser = new FolderBrowser(host, host.cloudVmId ? { timeoutMs: 45_000 } : undefined)
      browsers.set(key, browser)
    }
    const kept = browser
    return listFoldersOnHost(host, path, { foldersIn: (_place, folder) => kept.list(folder) })
  }
  const dependencies: AddProjectDialogDependencies = {
    thisMacKind: () => computerKinds.get('') ?? null,
    machineKind: (machine) => (isCloudVmTarget(machine.target) ? 'cloud' : (computerKinds.get(machine.machineId) ?? null)),
    learnComputerKinds,
    // A sheet on the window the card is in: the card stays behind it.
    pickLocalFolder: async () => (sender.isDestroyed() ? null : (await pickProjectDirectory(sender)).path),
    listFolders: foldersOn,
    listMachines: listDialogMachines,
    listSshHosts,
    addMachine: addRemoteMachine,
    savedTargetFor,
    // A folder that can be read can be used. It is answered as it is really named there, so a path
    // through a link or with ".." in it is filed under the folder it leads to.
    resolveFolder: async (machine, folder) => {
      const listed = await foldersOn(machine, folder)
      if (!listed.ok) return listed
      const resolvedHost = findRemoteHost(machine)
      const stableHostKey = resolvedHost?.cloudVmId ?? machine
      try {
        // Whatever keeps the project from being filed here is said on the card, while it can still be put right.
        remoteProjectPath({ host: stableHostKey, cwd: listed.path })
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) }
      }
      return { ok: true, cwd: listed.path }
    },
    radiusCommand: radiusCommandForTerminal,
    dark: () => nativeTheme.shouldUseDarkColors,
    // For driving the app in tests: the card's own menu cannot be opened in a window that is not on screen.
    initialSource: () => (process.env.RADIUS_ADD_PROJECT_SOURCE === 'other-mac' ? 'other-mac' : 'this-mac'),
  }
  return {
    dependencies,
    close: () => {
      closed = true
      for (const browser of browsers.values()) browser.close()
      browsers.clear()
    },
  }
}

/** Asks where the project is with the card in the window's sidebar shell; without one, it is a folder on this Mac. */
async function chooseProjectPlace(sender: WebContents): Promise<AddProjectChoice> {
  const bridge = getNativeBrowserShellBridge()
  const shellId = getNativeBrowserShellIdForWebContents(sender)
  if (!shellId || !bridge.isAddProjectDialogAvailable() || process.env.RADIUS_ADD_PROJECT_DIALOG === '0') return { kind: 'local' }
  const promptId = `add-project-${Date.now()}-${Math.random().toString(36).slice(2)}`
  const gone = new AbortController()
  const onGone = (): void => gone.abort()
  sender.once('destroyed', onGone)
  const card = addProjectDialogDependencies(sender)
  try {
    return await runAddProjectDialog({
      show: (request, onEvent) => bridge.showAddProjectDialog(shellId, promptId, request, (json) => onEvent(parseAddProjectDialogEvent(json))),
      update: (request) => bridge.updateAddProjectDialog(shellId, promptId, request),
      hide: () => { bridge.hideAddProjectDialog(shellId, promptId) },
    }, card.dependencies, gone.signal)
  } finally {
    card.close()
    if (!sender.isDestroyed()) sender.removeListener('destroyed', onGone)
  }
}

export async function chooseProject(sender: WebContents): Promise<BrowserShellChooseProjectResponse> {
  const choice = await chooseProjectPlace(sender)
  if (choice.kind === 'cancel' || sender.isDestroyed()) return { success: false, path: null }
  const named = 'name' in choice && choice.name ? choice.name : null
  if (choice.kind === 'new') return { success: true, path: createFolderForNewProject(choice.name), label: choice.name }
  if (choice.kind === 'local') {
    // Chosen on the card; where the card could not be shown, the picker is all there is.
    if (!choice.path) return await pickProjectDirectory(sender)
    return { success: true, path: choice.path, ...(named ? { label: named } : {}) }
  }
  const resolvedHost = findRemoteHost(choice.host)
  // File Cloud Mac stand-in folders under their immutable VM ID so adding/renaming
  // sibling Cloud Macs never breaks saved project references, while displaying the clean name.
  const storedProject = { host: resolvedHost?.cloudVmId ?? choice.host, cwd: choice.cwd }
  const displayHost = resolvedHost?.displayName ?? resolvedHost?.name ?? choice.host
  // A project on another Mac says so beside whatever it is called.
  return {
    success: true,
    path: ensureRemoteProjectFolder(storedProject),
    label: named ? `${named} (${displayHost})` : remoteProjectLabel({ host: displayHost, cwd: choice.cwd }),
  }
}

export async function closeProject(
  sender: WebContents,
  request: BrowserShellCloseProjectRequest,
): Promise<BrowserShellCloseProjectResponse> {
  const rootPath = normalizeProjectRootPath(request?.rootPath ?? '')
  if (!rootPath || !isRadiusManagedProjectFolder(rootPath)) {
    return { decision: 'keep' }
  }
  if (!existsSync(rootPath)) {
    forgetRecentWorkspace({ path: rootPath })
    return { decision: 'keep', trashed: false }
  }

  const sourceWindow = BrowserWindow.fromWebContents(sender) ?? BrowserWindow.getFocusedWindow()
  const parent = sourceWindow && !sourceWindow.isDestroyed() ? profileSpaceHost(sourceWindow) : null
  const label = request.label?.trim() || basename(rootPath)
  const options: Electron.MessageBoxOptions = {
    type: 'warning',
    title: 'Close Project',
    message: `Close "${label}"?`,
    detail: `Radius created the folder "${rootPath}" for this project. Do you want to keep the folder or move it to the Trash?`,
    buttons: ['Cancel', 'Keep Folder', 'Move Folder to Trash'],
    defaultId: 1,
    cancelId: 0,
    noLink: true,
  }
  const { response } = await duringNativeModal(() =>
    parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options))
  if (response === 0) return { decision: 'cancelled' }
  if (response !== 2) return { decision: 'keep' }

  try {
    await shell.trashItem(rootPath)
    forgetRecentWorkspace({ path: rootPath })
    return { decision: 'trash', trashed: true }
  } catch (error) {
    return {
      decision: 'cancelled',
      trashed: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export function registerAddProjectHandlers(): void {
  ipcMain.handle(ADD_PROJECT_CHOOSE_CHANNEL, event => chooseProject(event.sender))
  ipcMain.handle(
    WORKSPACE_CLOSE_PROJECT_CHANNEL,
    (event, request: BrowserShellCloseProjectRequest) => closeProject(event.sender, request),
  )
}

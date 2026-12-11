import { app, BrowserWindow, dialog, type MessageBoxOptions, type MessageBoxReturnValue } from 'electron'
import { execFile } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir, userInfo } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'

import {
  resolveBundledRadiusCliLauncherPath,
  resolveBundledRadiusCliMetadataPath,
} from './radius-cli-paths.ts'
import {
  pathContainsDirectory,
  radiusShellProfile,
  upsertRadiusManagedPathBlock,
  type RadiusShellProfile,
} from './command-line-tool-shell.ts'
import {
  classifyRadiusCommandInstall,
  isRadiusOwnedCommandTarget,
  probeRadiusCommandVersion,
  RADIUS_COMMAND_PROBE_TIMEOUT_MS,
  type RadiusCommandEntry,
  type RadiusCommandInstallStatus,
  type RadiusCommandProbe,
} from './command-line-tool-state.ts'

export const RADIUS_COMMAND_BIN_DIRECTORY = join(homedir(), '.local', 'bin')
export const RADIUS_COMMAND_INSTALL_PATH = join(RADIUS_COMMAND_BIN_DIRECTORY, 'radius')

export type RadiusCommandOperationResult =
  | { ok: true; version: string }
  | { ok: false; kind: 'failed'; message: string }

type InstallableRadiusCommandStatus = Extract<
  RadiusCommandInstallStatus,
  { kind: 'not-installed' | 'repairable' | 'not-on-path' | 'shadowed' | 'damaged' }
>

type ShellProfileSnapshot = {
  existed: boolean
  mode: number
  path: string
  contents: string
}

let ensureRadiusCommandInFlight: Promise<RadiusCommandOperationResult> | null = null

function inspectInstallEntry(installPath: string): RadiusCommandEntry {
  try {
    const stat = lstatSync(installPath)
    if (!stat.isSymbolicLink()) return { kind: 'other' }
    const rawTarget = readlinkSync(installPath)
    return {
      kind: 'symlink',
      target: isAbsolute(rawTarget) ? resolve(rawTarget) : resolve(dirname(installPath), rawTarget),
      linkTarget: rawTarget,
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return { kind: 'missing' }
    throw error
  }
}

function configuredLoginShell(): string {
  try {
    const configuredShell = userInfo().shell?.trim()
    if (configuredShell) return configuredShell
  } catch {
    // Fall through to the process environment for unusual account setups.
  }
  return process.env.SHELL?.trim() || '/bin/zsh'
}

type CommandOutputError = Error & { stderr?: string; stdout?: string }

// Probes run in child processes without blocking the main-process event loop:
// a login shell or a launcher can take seconds, and every probe has a timeout.
function commandOutput(
  file: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv; captureStderr: boolean },
): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const child = execFile(file, args, {
      encoding: 'utf8',
      env: options.env,
      timeout: RADIUS_COMMAND_PROBE_TIMEOUT_MS,
    }, (error, stdout, stderr) => {
      if (!error) {
        resolvePromise(stdout)
        return
      }
      const failure = error as CommandOutputError
      failure.stdout = stdout
      if (options.captureStderr) failure.stderr = stderr
      reject(failure)
    })
    child.stdin?.end()
  })
}

function loginShellOutput(command: string, shellPath = configuredLoginShell()): Promise<string> {
  return commandOutput(shellPath, ['-lic', command], { captureStderr: false })
}

async function commandFromLoginShell(): Promise<string | undefined> {
  try {
    const output = await loginShellOutput('command -v radius')
    return output
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter(Boolean)
      .at(-1) || undefined
  } catch {
    return undefined
  }
}

async function loginShellPathValue(): Promise<string | undefined> {
  try {
    return (await loginShellOutput('/usr/bin/printenv PATH')).trim() || undefined
  } catch {
    return undefined
  }
}

function commandTargetIsRadiusOwned(target: string): boolean {
  return isRadiusOwnedCommandTarget(target)
    || (!app.isPackaged && /(?:^|\/)packages\/radius-cli\/dist\/radius$/u.test(target))
}

function expectedBundledRadiusCliVersion(): string {
  const metadataPath = resolveBundledRadiusCliMetadataPath()
  const metadata = JSON.parse(readFileSync(metadataPath, 'utf8')) as { version?: unknown }
  if (typeof metadata.version !== 'string' || !metadata.version.trim()) {
    throw new Error('The bundled Radius CLI metadata does not contain a version.')
  }
  return metadata.version.trim()
}

function commandFailureDetail(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  const processError = error as Error & { stderr?: string | Buffer; stdout?: string | Buffer }
  const stderr = processError.stderr ? String(processError.stderr).trim() : ''
  const stdout = processError.stdout ? String(processError.stdout).trim() : ''
  return stderr || stdout || error.message
}

async function probeRadiusCommand(commandPath: string): Promise<RadiusCommandProbe> {
  let expectedVersion: string
  try {
    expectedVersion = expectedBundledRadiusCliVersion()
  } catch (error) {
    return { kind: 'failed', message: commandFailureDetail(error) }
  }
  let output: string
  try {
    output = await commandOutput(commandPath, ['--version'], {
      env: { ...process.env, RADIUS_CLI_DISTRIBUTION: 'app' },
      captureStderr: true,
    })
  } catch (error) {
    return { kind: 'failed', message: commandFailureDetail(error) }
  }
  return probeRadiusCommandVersion(expectedVersion, () => output)
}

async function preflightBundledRadiusCliLauncher(): Promise<RadiusCommandProbe> {
  const temporaryRoot = mkdtempSync(join(tmpdir(), 'radius-cli-preflight-'))
  const temporaryLauncher = join(temporaryRoot, 'radius')
  try {
    symlinkSync(resolveBundledRadiusCliLauncherPath(), temporaryLauncher)
    return await probeRadiusCommand(temporaryLauncher)
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true })
  }
}

export async function inspectRadiusCommandInstall(): Promise<RadiusCommandInstallStatus> {
  if (process.platform !== 'darwin') return { kind: 'unsupported' }
  const target = resolve(resolveBundledRadiusCliLauncherPath())
  const entry = inspectInstallEntry(RADIUS_COMMAND_INSTALL_PATH)
  const probe = entry.kind === 'symlink' && entry.target === target
    ? await probeRadiusCommand(RADIUS_COMMAND_INSTALL_PATH)
    : undefined
  const resolvedCommand = await commandFromLoginShell()
  return classifyRadiusCommandInstall({
    entry,
    entryTargetIsRadiusOwned: entry.kind === 'symlink' && commandTargetIsRadiusOwned(entry.target),
    installPath: RADIUS_COMMAND_INSTALL_PATH,
    probe,
    resolvedCommand,
    target,
  })
}

function snapshotShellProfile(profile: RadiusShellProfile): ShellProfileSnapshot {
  if (!existsSync(profile.path)) {
    return { existed: false, mode: 0o644, path: profile.path, contents: '' }
  }
  return {
    existed: true,
    mode: statSync(profile.path).mode & 0o777,
    path: profile.path,
    contents: readFileSync(profile.path, 'utf8'),
  }
}

function writeShellProfile(snapshot: ShellProfileSnapshot, contents: string): void {
  mkdirSync(dirname(snapshot.path), { recursive: true, mode: 0o755 })
  writeFileSync(snapshot.path, contents, { encoding: 'utf8', mode: snapshot.mode })
}

function restoreShellProfile(snapshot: ShellProfileSnapshot): void {
  if (snapshot.existed) {
    writeShellProfile(snapshot, snapshot.contents)
    return
  }
  try {
    unlinkSync(snapshot.path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

async function configureRadiusCommandPath(forceManagedBlock: boolean): Promise<ShellProfileSnapshot | undefined> {
  const currentPath = await loginShellPathValue()
  if (!forceManagedBlock && currentPath && pathContainsDirectory(currentPath, RADIUS_COMMAND_BIN_DIRECTORY)) {
    return undefined
  }

  const shellPath = configuredLoginShell()
  const profile = radiusShellProfile(shellPath, homedir(), existsSync)
  if (!profile) {
    throw new Error(
      `Radius could not configure PATH for ${shellPath}. Add ${RADIUS_COMMAND_BIN_DIRECTORY} to your shell PATH manually, then try again.`,
    )
  }

  const snapshot = snapshotShellProfile(profile)
  const nextContents = upsertRadiusManagedPathBlock(snapshot.contents, profile.kind)
  if (nextContents === snapshot.contents) return undefined
  writeShellProfile(snapshot, nextContents)
  return snapshot
}

function prepareRadiusCommandLink(status: InstallableRadiusCommandStatus, target: string): RadiusCommandEntry {
  const installPath = status.installPath
  const previousEntry = inspectInstallEntry(installPath)
  if (status.kind === 'not-on-path' || status.kind === 'shadowed') {
    if (previousEntry.kind !== 'symlink' || previousEntry.target !== target) {
      throw new Error('The Radius command changed before its PATH could be repaired.')
    }
    return previousEntry
  }
  if (status.kind === 'not-installed' && previousEntry.kind === 'symlink' && previousEntry.target === target) {
    return previousEntry
  }

  mkdirSync(dirname(installPath), { recursive: true, mode: 0o755 })
  if (status.kind === 'repairable' || status.kind === 'damaged') {
    const expectedLinkTarget = status.kind === 'repairable' ? status.existingLinkTarget : status.linkTarget
    if (previousEntry.kind !== 'symlink' || previousEntry.linkTarget !== expectedLinkTarget) {
      throw new Error('The existing Radius command changed before it could be repaired.')
    }
    unlinkSync(installPath)
  } else if (previousEntry.kind !== 'missing') {
    throw new Error(`Another command appeared at ${installPath} before Radius could install.`)
  }
  symlinkSync(target, installPath)
  return previousEntry
}

function rollbackRadiusCommandLink(
  installPath: string,
  target: string,
  previousEntry: RadiusCommandEntry,
): void {
  const currentEntry = inspectInstallEntry(installPath)
  if (currentEntry.kind === 'symlink' && currentEntry.target === target) unlinkSync(installPath)
  if (previousEntry.kind === 'symlink') symlinkSync(previousEntry.linkTarget, installPath)
}

async function repairRadiusCommand(status: InstallableRadiusCommandStatus): Promise<string> {
  const target = resolve(status.target)
  if (!commandTargetIsRadiusOwned(target)) throw new Error('Refusing to install an invalid Radius command target.')

  const preflight = await preflightBundledRadiusCliLauncher()
  if (preflight.kind === 'failed') {
    throw new Error(`The command bundled with Radius could not run through a launcher: ${preflight.message}`)
  }

  const activeCommandBeforeInstall = await commandFromLoginShell()
  const forceManagedBlock = status.kind === 'not-on-path'
    || status.kind === 'shadowed'
    || Boolean(activeCommandBeforeInstall && resolve(activeCommandBeforeInstall) !== resolve(status.installPath))
  let previousEntry: RadiusCommandEntry | undefined
  let profileSnapshot: ShellProfileSnapshot | undefined
  try {
    previousEntry = prepareRadiusCommandLink(status, target)
    profileSnapshot = await configureRadiusCommandPath(forceManagedBlock)
    const installedStatus = await inspectRadiusCommandInstall()
    if (installedStatus.kind === 'installed') return installedStatus.version
    throw new Error(describeRadiusCommandInstallStatus(installedStatus))
  } catch (error) {
    if (profileSnapshot) restoreShellProfile(profileSnapshot)
    if (
      previousEntry
      && (status.kind === 'not-installed' || status.kind === 'repairable' || status.kind === 'damaged')
    ) {
      rollbackRadiusCommandLink(status.installPath, target, previousEntry)
    }
    throw error
  }
}

export function describeRadiusCommandInstallStatus(status: RadiusCommandInstallStatus): string {
  switch (status.kind) {
    case 'unsupported':
      return 'Radius terminal command setup is available only on macOS.'
    case 'conflict':
      return `Another radius command is already installed at ${status.existingCommand}. Radius left it unchanged.`
    case 'damaged':
      return `The installed Radius command could not run: ${status.message}`
    case 'not-on-path':
      return `${status.installPath} works, but ${RADIUS_COMMAND_BIN_DIRECTORY} is not available in your login-shell PATH.`
    case 'shadowed':
      return `${status.installPath} works, but ${status.existingCommand} takes precedence in your login-shell PATH.`
    case 'repairable':
    case 'not-installed':
      return 'The Radius command is not installed.'
    case 'installed':
      return ''
  }
}

async function runRadiusCommandEnsure(): Promise<RadiusCommandOperationResult> {
  try {
    const initialStatus = await inspectRadiusCommandInstall()
    if (initialStatus.kind === 'installed') {
      return { ok: true, version: initialStatus.version }
    }
    if (
      initialStatus.kind !== 'not-installed'
      && initialStatus.kind !== 'repairable'
      && initialStatus.kind !== 'not-on-path'
      && initialStatus.kind !== 'shadowed'
      && initialStatus.kind !== 'damaged'
    ) {
      return { ok: false, kind: 'failed', message: describeRadiusCommandInstallStatus(initialStatus) }
    }

    const version = await repairRadiusCommand(initialStatus)
    return { ok: true, version }
  } catch (error) {
    return { ok: false, kind: 'failed', message: commandFailureDetail(error) }
  }
}

export function ensureRadiusCommandForCurrentApp(): Promise<RadiusCommandOperationResult> {
  if (ensureRadiusCommandInFlight) return ensureRadiusCommandInFlight
  const operation = runRadiusCommandEnsure()
  ensureRadiusCommandInFlight = operation
  void operation.then(
    () => {
      if (ensureRadiusCommandInFlight === operation) ensureRadiusCommandInFlight = null
    },
    () => {
      if (ensureRadiusCommandInFlight === operation) ensureRadiusCommandInFlight = null
    },
  )
  return operation
}

function focusedWindow(): BrowserWindow | undefined {
  return BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows().find((window) => window.isVisible())
}

function showMessageBox(options: MessageBoxOptions): Promise<MessageBoxReturnValue> {
  const parent = focusedWindow()
  return parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options)
}

async function showOperationError(result: Extract<RadiusCommandOperationResult, { ok: false }>): Promise<void> {
  await showMessageBox({
    type: 'error',
    title: 'Radius Command Line Tool',
    message: 'Radius could not repair the terminal command.',
    detail: result.message,
  })
}

async function repairFromMenu(): Promise<void> {
  const result = await ensureRadiusCommandForCurrentApp()
  if (!result.ok) {
    await showOperationError(result)
    return
  }
  await showMessageBox({
    type: 'info',
    title: 'Radius Command Line Tool',
    message: 'The Radius terminal command is ready.',
    detail: `${RADIUS_COMMAND_INSTALL_PATH}\nradius ${result.version}\n\nOpen a new Terminal window if this is the first setup or a PATH repair.`,
  })
}

export async function showRadiusTerminalCommandRepair(): Promise<void> {
  try {
    const status = await inspectRadiusCommandInstall()
    if (status.kind === 'unsupported') {
      await showMessageBox({
        type: 'info',
        title: 'Radius Command Line Tool',
        message: 'Terminal command repair is available only on macOS.',
      })
      return
    }

    if (status.kind === 'conflict') {
      await showMessageBox({
        type: 'warning',
        title: 'Radius Command Line Tool',
        message: 'Radius could not repair the terminal command.',
        detail: `Another command exists at ${status.existingCommand}. Radius left it unchanged. Move or remove that command, then choose Repair Terminal Command again.`,
      })
      return
    }
    await repairFromMenu()
  } catch (error) {
    await showOperationError({ ok: false, kind: 'failed', message: commandFailureDetail(error) })
  }
}

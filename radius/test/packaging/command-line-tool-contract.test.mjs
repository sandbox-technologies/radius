import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

function source(relativePath) {
  return readFileSync(fileURLToPath(new URL(`../../${relativePath}`, import.meta.url)), 'utf8')
}

test('startup repair and the app menu share verified command installation health', () => {
  const commandTool = source('src/main/features/cli/command-line-tool.ts')
  const shellSetup = source('src/main/features/cli/command-line-tool-shell.ts')
  const main = source('src/main/index.ts')
  const preferences = source('src/main/features/settings/settings-preferences-store.ts')

  assert.match(commandTool, /function preflightBundledRadiusCliLauncher\(\)[\s\S]*?symlinkSync\(resolveBundledRadiusCliLauncherPath\(\), temporaryLauncher\)[\s\S]*?probeRadiusCommand\(temporaryLauncher\)/)
  assert.match(commandTool, /if \(process\.platform !== 'darwin'\) return \{ kind: 'unsupported' \}/)
  assert.doesNotMatch(commandTool, /process\.platform !== 'darwin' \|\| !app\.isPackaged/)
  assert.match(commandTool, /resolveBundledRadiusCliMetadataPath\(\)/)
  assert.match(commandTool, /probeRadiusCommand\(RADIUS_COMMAND_INSTALL_PATH\)/)
  assert.match(commandTool, /resolvedCommand,\s*target,/)
  assert.match(commandTool, /join\(homedir\(\), '\.local', 'bin'\)/)
  assert.match(commandTool, /configureRadiusCommandPath\(forceManagedBlock\)/)
  assert.match(shellSetup, /# >>> Radius CLI >>>/)
  assert.match(shellSetup, /export PATH="\$HOME\/\.local\/bin:\$PATH"/)
  assert.match(shellSetup, /\.zprofile/)
  assert.match(shellSetup, /config\.fish/)
  assert.doesNotMatch(commandTool, /osascript|administrator privileges|runPrivilegedShell/)
  assert.match(commandTool, /let ensureRadiusCommandInFlight: Promise<RadiusCommandOperationResult> \| null = null/)
  assert.match(commandTool, /export function ensureRadiusCommandForCurrentApp\(\): Promise<RadiusCommandOperationResult>/)
  assert.match(commandTool, /if \(ensureRadiusCommandInFlight\) return ensureRadiusCommandInFlight/)
  assert.match(commandTool, /export async function showRadiusTerminalCommandRepair\(\)[\s\S]*?inspectRadiusCommandInstall\(\)/)
  assert.match(main, /function scheduleStartupRadiusCommandRepair\(\s*trigger: 'nux-initial-animation-complete' \| 'initial-window-restore-complete',\s*\): void/)
  assert.match(main, /!app\.isPackaged && process\.env\[ENABLE_CLI_STARTUP_REPAIR_IN_DEV_ENV\] !== '1'/)
  assert.match(main, /ensureRadiusCommandForCurrentApp\(\)/)
  assert.match(main, /scheduleStartupRadiusCommandRepair\('initial-window-restore-complete'\)/)
  assert.match(main, /scheduleStartupRadiusCommandRepair\('nux-initial-animation-complete'\)/)
  assert.doesNotMatch(commandTool, /execFileSync|spawnSync/, 'Terminal command probes must not block the main process')
  assert.doesNotMatch(main, /showRadiusTerminalCommandRepair/, 'The terminal command is repaired at launch, not from a menu')
  assert.doesNotMatch(main, /scheduleRadiusCommandInstallPrompt/)
  assert.doesNotMatch(preferences, /commandLineToolPromptVersion/)
  assert.doesNotMatch(main, /phase: 'command-line-tool'/)
  assert.doesNotMatch(commandTool, /removeRadiusCommand/)
})

test('foreign managed-path entries are preserved and success requires execution plus shell resolution', () => {
  const commandTool = source('src/main/features/cli/command-line-tool.ts')
  const commandState = source('src/main/features/cli/command-line-tool-state.ts')

  assert.match(commandState, /kind: 'conflict'/)
  assert.match(commandState, /kind: 'damaged'/)
  assert.match(commandState, /kind: 'shadowed'/)
  assert.match(commandState, /kind: 'not-on-path'/)
  assert.match(commandState, /kind: 'installed'[\s\S]*?resolvedCommand: input\.resolvedCommand[\s\S]*?version: input\.probe\.version/)
  assert.match(commandTool, /initialStatus\.kind !== 'not-on-path'/)
  assert.match(commandTool, /initialStatus\.kind !== 'shadowed'/)
  assert.match(commandTool, /initialStatus\.kind !== 'damaged'/)
  assert.match(commandTool, /if \(installedStatus\.kind === 'installed'\) return installedStatus\.version/)
  assert.match(commandTool, /restoreShellProfile\(profileSnapshot\)/)
  assert.match(commandTool, /rollbackRadiusCommandLink/)
})

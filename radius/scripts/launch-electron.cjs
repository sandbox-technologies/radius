#!/usr/bin/env node

const { spawn } = require('node:child_process')
const path = require('node:path')
const { resolveDevUserDataDir } = require('./resolve-dev-user-data-dir.cjs')
const { resolveElectronExecPath } = require('./resolve-electron-exec-path.cjs')

const DISABLED_VALUES = new Set(['0', 'false', 'no', 'off'])
const MOCK_KEYCHAIN_SWITCH = '--use-mock-keychain'

function readExistingArgs(env = process.env) {
  const raw = env.ELECTRON_CLI_ARGS?.trim()
  if (!raw) return []

  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(`ELECTRON_CLI_ARGS must be a JSON array: ${error.message}`)
  }

  if (!Array.isArray(parsed) || parsed.some((value) => typeof value !== 'string')) {
    throw new Error('ELECTRON_CLI_ARGS must be a JSON array of strings')
  }

  return parsed
}

function resolveDevElectronCliArgs(env = process.env, platform = process.platform) {
  const args = readExistingArgs(env)
  const mockKeychainDisabled = DISABLED_VALUES.has(
    env.RADIUS_DEV_USE_MOCK_KEYCHAIN?.trim().toLowerCase() ?? '',
  )

  if (
    platform === 'darwin'
    && !mockKeychainDisabled
    && !args.some((arg) => arg === MOCK_KEYCHAIN_SWITCH || arg.startsWith(`${MOCK_KEYCHAIN_SWITCH}=`))
  ) {
    args.push(MOCK_KEYCHAIN_SWITCH)
  }

  return args
}

// On Windows, run electron-vite's own JS entry with Node: Node refuses to
// spawn the .cmd shim without a shell.
function resolveElectronViteEntry() {
  const pkgPath = require.resolve('electron-vite/package.json', { paths: [process.cwd()] })
  return path.join(path.dirname(pkgPath), require(pkgPath).bin['electron-vite'])
}

function launch(mode) {
  const dev = mode === 'dev'
  if (!dev && mode !== 'start') throw new Error('Expected dev or start')
  const env = { ...process.env }
  delete env.USE_LOCAL_LINK_ELECTRON
  delete env.ELECTRON_OVERRIDE_DIST_PATH
  delete env.ELECTRON_RUN_AS_NODE
  if (dev) {
    env.NODE_PATH = [path.resolve('node_modules'), env.NODE_PATH].filter(Boolean).join(path.delimiter)
    env.SENTRY_AUTH_TOKEN = ''
    env.ELECTRON_EXEC_PATH = resolveElectronExecPath(env)
  } else {
    delete env.ELECTRON_EXEC_PATH
  }
  if (process.platform === 'darwin') {
    // An ad-hoc signed local build must never claim the production Keychain item.
    env.ELECTRON_OS_CRYPT_APP_NAME = (dev && env.ELECTRON_OS_CRYPT_APP_NAME) || 'Radius Dev'
    env.BROWSER_SHELL_USER_DATA_DIR = resolveDevUserDataDir(env)
  }

  const windows = process.platform === 'win32'
  const electronArgs = resolveDevElectronCliArgs(env)
  const command = dev && windows ? process.execPath
    : path.resolve('node_modules/.bin', dev ? 'electron-vite' : windows ? 'electron.cmd' : 'electron')
  const args = dev ? ['dev'] : ['.']
  if (dev && windows) args.unshift(resolveElectronViteEntry())
  if (dev && electronArgs.length) args.push('--')
  args.push(...electronArgs)

  const dryRun = dev ? env.RADIUS_ELECTRON_VITE_DEV_DRY_RUN : env.RADIUS_ELECTRON_START_DRY_RUN
  if (dryRun === '1') {
    process.stdout.write(JSON.stringify({
      command, args,
      environment: {
        appName: env.ELECTRON_OS_CRYPT_APP_NAME,
        userDataDir: env.BROWSER_SHELL_USER_DATA_DIR,
        electronExecPath: env.ELECTRON_EXEC_PATH,
        electronExecPathUnset: env.ELECTRON_EXEC_PATH === undefined,
        electronRunAsNodeUnset: env.ELECTRON_RUN_AS_NODE === undefined,
      },
    }))
    return
  }

  const child = spawn(command, args, { stdio: 'inherit', env, detached: !windows })
  supervise(child)
}

function supervise(child) {
  let shutdownSignal = null
  let forceExitTimer = null

  function signalChildTree(signal) {
    if (process.platform === 'win32') {
      if (child.exitCode === null && child.signalCode === null) child.kill(signal)
      return
    }
    try {
      process.kill(-child.pid, signal)
    } catch (error) {
      if (error?.code !== 'ESRCH') throw error
    }
  }

  function childProcessGroupIsAlive() {
    if (process.platform === 'win32') return child.exitCode === null && child.signalCode === null
    try {
      process.kill(-child.pid, 0)
      return true
    } catch (error) {
      // On macOS the group probe can return EPERM while exited processes await reaping.
      if (error?.code === 'ESRCH' || error?.code === 'EPERM') return false
      throw error
    }
  }

  function exitAfterChildTreeCloses() {
    if (!childProcessGroupIsAlive()) {
      process.exit(shutdownSignal === 'SIGINT' ? 130 : 143)
      return
    }
    setTimeout(exitAfterChildTreeCloses, 25)
  }

  function forwardShutdownSignal(signal) {
    if (shutdownSignal) return
    shutdownSignal = signal
    signalChildTree(signal)
    forceExitTimer = setTimeout(() => {
      signalChildTree('SIGKILL')
    }, 5_000)
  }

  function handleSigint() {
    forwardShutdownSignal('SIGINT')
  }

  function handleSigterm() {
    forwardShutdownSignal('SIGTERM')
  }

  function exitWithChildSignal(signal) {
    // Restore the default disposition before propagating a signal that originated
    // in electron-vite. Otherwise our shutdown listener intercepts the self-signal
    // and the runner eventually falls off the event loop with a successful exit.
    process.off('SIGINT', handleSigint)
    process.off('SIGTERM', handleSigterm)
    process.kill(process.pid, signal)
  }

  // Keep listening after the first signal. A terminal Ctrl+C reaches this runner
  // more than once (the foreground process group and a forwarded signal from its
  // parent); `once` would restore the default disposition and let the repeat kill
  // the runner before the child tree has closed.
  process.on('SIGINT', handleSigint)
  process.on('SIGTERM', handleSigterm)

  child.on('exit', (code, signal) => {
    if (shutdownSignal) {
      exitAfterChildTreeCloses()
      return
    }
    if (forceExitTimer) clearTimeout(forceExitTimer)
    if (signal) {
      exitWithChildSignal(signal)
      return
    }
    process.exit(code ?? 1)
  })

  child.on('error', (error) => {
    console.error(error)
    process.exit(1)
  })
}

if (require.main === module) launch(process.argv[2])
module.exports = { resolveDevElectronCliArgs }

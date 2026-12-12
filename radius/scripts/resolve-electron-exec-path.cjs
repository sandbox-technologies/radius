#!/usr/bin/env node

const { spawnSync } = require('node:child_process')
const { accessSync, constants } = require('node:fs')
const { resolve } = require('node:path')

function resolveElectronExecPath(env = process.env) {
  if (env.RADIUS_ELECTRON_EXEC_PATH) {
    const executable = resolve(env.RADIUS_ELECTRON_EXEC_PATH)
    try {
      accessSync(executable, constants.X_OK)
    } catch {
      throw new Error('RADIUS_ELECTRON_EXEC_PATH must point to an executable Electron binary: ' + executable)
    }
    return executable
  }

  // Resolve once in the launch environment. Installation logs go to stderr
  // while the dedicated pipe returns just the path, including on first install.
  const result = spawnSync(process.execPath, ['-e', "require('node:fs').writeSync(3, require('electron'))"], {
    cwd: __dirname, env, encoding: 'utf8', stdio: ['ignore', 2, 2, 'pipe'],
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error('Electron installation failed')
  return result.output[3]
}

if (require.main === module) process.stdout.write(resolveElectronExecPath())
module.exports = { resolveElectronExecPath }

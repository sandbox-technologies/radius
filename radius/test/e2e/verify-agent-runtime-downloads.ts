#!/usr/bin/env node
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { ensureAgentRuntimeExecutable } from '../../src/main/lib/agent-runtime/binary-installer.ts'

const execFileAsync = promisify(execFile)
const runtimeRoot = await mkdtemp(path.join(tmpdir(), 'radius-agent-download-smoke-'))
const arch = process.env.RELEASE_KIT_ARCH?.trim() || process.env.npm_config_arch?.trim()

function normalizeArch(value: string): string {
  if (value === 'amd64') return 'x64'
  if (value === 'aarch64') return 'arm64'
  return value
}

const canExecute = !arch || normalizeArch(arch) === normalizeArch(process.arch)

try {
  for (const agentId of ['codex', 'claude-code'] as const) {
    const executable = await ensureAgentRuntimeExecutable({
      agentId,
      arch,
      manifestPath: path.resolve('resources/agent-binaries.yaml'),
      runtimeRoot,
    })
    const cachedExecutable = await ensureAgentRuntimeExecutable({
      agentId,
      arch,
      manifestPath: path.resolve('resources/agent-binaries.yaml'),
      runtimeRoot,
    })
    if (cachedExecutable !== executable) {
      throw new Error(`Cached ${agentId} runtime resolved to an unexpected executable.`)
    }
    const version = canExecute
      ? await execFileAsync(executable, ['--version'], {
          timeout: 30_000,
          maxBuffer: 1024 * 1024,
        }).then(({ stdout, stderr }) => (stdout || stderr).trim())
      : `execution skipped for cross-architecture ${arch} verification`
    console.log(JSON.stringify({
      agentId,
      executable,
      version,
    }))
  }
} finally {
  await rm(runtimeRoot, { recursive: true, force: true })
}

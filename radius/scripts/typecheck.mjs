#!/usr/bin/env node
// Runs both Radius TypeScript projects (node + web) without short-circuiting
// when the first project fails, so diagnostics in tsconfig.web.json remain
// visible alongside tsconfig.node.json.

import { spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const radiusRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const defaultTscPath = resolve(radiusRoot, 'node_modules/typescript/bin/tsc')

export const TYPECHECK_PROJECTS = [
  'tsconfig.node.json',
  'tsconfig.web.json',
]

function runTscProject(project, extraArgs = []) {
  return spawnSync(
    process.execPath,
    [defaultTscPath, '--noEmit', '-p', project, ...extraArgs],
    { cwd: radiusRoot, stdio: 'inherit' },
  )
}

export function runTypecheck({
  projects = TYPECHECK_PROJECTS,
  extraArgs = [],
  runProject = runTscProject,
  report = (line) => console.log(line),
} = {}) {
  const results = []
  for (const project of projects) {
    report(`\n=== typecheck ${project}`)
    const result = runProject(project, extraArgs)
    if (result?.error) throw result.error
    results.push({ project, ok: result?.status === 0 })
  }

  const failed = results.filter((entry) => !entry.ok)
  if (failed.length > 0) {
    report(`\nTypecheck failed for: ${failed.map((entry) => entry.project).join(', ')}`)
    return 1
  }
  report(`\nAll ${results.length} typecheck projects passed.`)
  return 0
}

function isMainModule() {
  if (!process.argv[1]) return false
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
  } catch {
    return import.meta.url === pathToFileURL(process.argv[1]).href
  }
}

if (isMainModule()) {
  process.exitCode = runTypecheck({ extraArgs: process.argv.slice(2) })
}

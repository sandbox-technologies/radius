#!/usr/bin/env node
// Prints the test inventory and fails when it is unsound: a lane with no CI
// step, a test that skips itself in the only job that runs it, a stale entry
// in a checked-in list, or a new test that asserts on source text. See
// TESTING.md and scripts/lib/test-inventory.mjs.
//
//   node scripts/check-test-inventory.mjs           check (CI)
//   node scripts/check-test-inventory.mjs --json    the full inventory as JSON
//   node scripts/check-test-inventory.mjs --files   one line per file: lane, runner
//   node scripts/check-test-inventory.mjs --base <ref>
//                                                    also fail when sourceText gained entries since <ref> (CI passes the PR base)
//   node scripts/check-test-inventory.mjs --source-text <file>...
//                                                    which of these files still assert on source text

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { assertsOnSourceText, buildInventory, grownSourceText, summarize } from './lib/test-inventory.mjs'

if (process.argv[2] === '--source-text') {
  const files = process.argv.slice(3).filter(file => existsSync(file))
  const still = files.filter(file => assertsOnSourceText(readFileSync(file, 'utf8')))
  for (const file of still) console.log(file)
  console.error(`${still.length} of ${files.length} file${files.length === 1 ? '' : 's'} assert on source text`)
  process.exit(still.length ? 1 : 0)
}

const repoRoot = fileURLToPath(new URL('../..', import.meta.url))
const result = buildInventory(repoRoot)
const args = new Set(process.argv.slice(2))

const baseIndex = process.argv.indexOf('--base')
if (baseIndex !== -1) {
  const base = process.argv[baseIndex + 1]
  if (!base) {
    console.error('--base needs a git revision')
    process.exit(2)
  }
  let baseList = null
  try {
    baseList = JSON.parse(execFileSync('git', ['show', `${base}:radius/test/inventory.json`], { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })).sourceText
  } catch {
    console.log(`No radius/test/inventory.json at ${base}; nothing to compare the sourceText list with.`)
  }
  const current = JSON.parse(readFileSync(new URL('../test/inventory.json', import.meta.url), 'utf8')).sourceText
  result.problems.push(...grownSourceText(current, baseList))
}

if (args.has('--json')) {
  console.log(JSON.stringify({ files: result.rows, lanes: result.lanes, problems: result.problems }, null, 2))
} else if (args.has('--files')) {
  for (const row of result.rows) console.log(`${row.inCi ? 'ci   ' : 'no-ci'}\t${row.lane}\t${row.runner}\t${row.file}`)
} else {
  console.log(summarize(result))
}

if (result.problems.length) {
  const fixes = {
    lane: 'Restore the workflow step, or update the lane in radius/test/inventory.json to match what CI runs.',
    platform: 'A test that needs macOS belongs to the macOS lane.',
    'source-text': 'Import the code and assert on what it does. If a rule about how code is written is really needed, make it a lint rule.',
    stale: 'Remove the entry. These lists must match the files that exist.',
    grown: 'Test the behavior instead of adding to the list (TESTING.md, "Never assert on source text").',
  }
  console.error(`\n${result.problems.length} test inventory problem${result.problems.length === 1 ? '' : 's'}:`)
  for (const kind of Object.keys(fixes)) {
    const found = result.problems.filter(problem => problem.kind === kind)
    if (!found.length) continue
    console.error(`\n${fixes[kind]}`)
    for (const problem of found) console.error(`  - ${problem.message}`)
  }
  process.exitCode = 1
}

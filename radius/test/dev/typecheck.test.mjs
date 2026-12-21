import assert from 'node:assert/strict'
import test from 'node:test'

import { runTypecheck, TYPECHECK_PROJECTS } from '../../scripts/typecheck.mjs'

test('runTypecheck runs both node and web projects even when the first project fails', () => {
  const ran = []
  const lines = []
  const exitCode = runTypecheck({
    extraArgs: ['--pretty', 'false'],
    report: (line) => lines.push(line),
    runProject: (project, extraArgs) => {
      ran.push({ project, extraArgs })
      return { status: project === 'tsconfig.node.json' ? 2 : 0 }
    },
  })

  assert.equal(exitCode, 1)
  assert.deepEqual(
    ran,
    TYPECHECK_PROJECTS.map((project) => ({ project, extraArgs: ['--pretty', 'false'] })),
  )
  assert.match(lines.join('\n'), /Typecheck failed for: tsconfig\.node\.json/)
})

test('runTypecheck fails when both projects or only web fails, and passes when all pass', () => {
  const bothFailed = runTypecheck({
    report: () => {},
    runProject: () => ({ status: 1 }),
  })
  assert.equal(bothFailed, 1)

  const webOnlyFailed = runTypecheck({
    report: () => {},
    runProject: (project) => ({ status: project === 'tsconfig.web.json' ? 2 : 0 }),
  })
  assert.equal(webOnlyFailed, 1)

  const allPassed = runTypecheck({
    report: () => {},
    runProject: () => ({ status: 0 }),
  })
  assert.equal(allPassed, 0)
})

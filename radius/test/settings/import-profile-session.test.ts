import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { createAgentImports } from '../../src/main/features/settings/import-data/agent-import'
import {
  SettingsImportFlow,
  ImportAccessRequiredError,
  type ImportJob,
} from '../../src/main/features/settings/import-data/flow'
import { createBrowserImportTools } from '../../src/main/lib/browser-use/import-tools'

function harness(pause?: () => Promise<void>, lateCancel = false) {
  const jobs: ImportJob[] = []
  const options = { allow: true, access: true, fail: false, targets: [{ id: 'private-id', name: 'Work' }] }
  const handle = createAgentImports({
    createFlow: () =>
      new SettingsImportFlow({
        discover: async (_, source) => {
          if (!options.access) throw new ImportAccessRequiredError([])
          return ['First', 'Second'].map((name) => ({
            name,
            id: '/private/' + name,
            source,
            profilePath: '/private/' + name,
            detail: '/private/path',
            data: { url: 'private-url' },
          }))
        },
        import: async (job) => {
          jobs.push(job)
          await pause?.()
          return { label: 'private-label', count: 3, warnings: options.fail ? ['private-warning'] : [] }
        },
        requestAccess: async () => (options.access = true),
        chooseFile: async () => '/private/file.csv',
        destinations: () => options.targets,
        openSafari: async () => {},
        exportBookmarks: async () => false,
        trash: async () => {},
        refresh() {},
      }),
    confirm: async () => options.allow,
    full: async () =>
      lateCancel
        ? { status: 'cancelled', importedProfileIds: ['private-id'] }
        : {
            status: 'completed',
            importedProfileIds: ['private-id'],
            importedProfileCount: 1,
            failedProfileCount: 0,
            warningCount: 0,
            categories: [],
          },
    refresh() {},
  })
  const tools = createBrowserImportTools(async (method, input) => {
    const result = await handle('chat', method, input, () => {})
    assert.doesNotMatch(JSON.stringify(result), /private/)
    return { content: [], details: result }
  })
  async function call(operation: string, input: Record<string, unknown>) {
    const tool = tools.find((t) => t.name === 'browser_import_' + operation)!
    const response = await tool.execute('test', tool.prepareArguments(input))
    await setImmediate()
    return response.details as { status: string; planId: string; jobs: { count: number }[] }
  }
  return { jobs, options, handle, call }
}

test('plan, consent, selected profile and destination, one use, redacted result', async () => {
  const { jobs, call, handle } = harness()
  const { planId } = await call('plan', { kind: 'history', source: 'chrome' })
  assert.equal(jobs.length, 0)
  await assert.rejects(handle('other', 'browser_import_status', { planId }, () => {}))
  await assert.rejects(call('run', { planId, choices: [2] }))
  await assert.rejects(call('run', { planId, choices: [3], destination: 1 }))
  await call('run', { planId, choices: [2], destination: 1, keepHistoryUpdated: true })
  assert.equal(jobs[0].candidate.name, 'Second')
  assert.equal(jobs[0].destination, 'private-id')
  assert.equal(jobs[0].keepHistoryUpdated, true)
  const status = await call('status', { planId })
  assert.equal(status.status, 'completed')
  assert.equal(status.jobs[0].count, 3)
  await assert.rejects(call('run', { planId, choices: [1], destination: 1 }))
  await assert.rejects(call('status', { planId, action: 'retry' }))
})
test('native refusal, stale destination and bad routes never write', async () => {
  const { jobs, call, options } = harness()
  await assert.rejects(call('plan', { kind: 'passwords', source: 'bookmark-file' }))
  await assert.rejects(call('plan', { kind: 'passwords', source: 'password-file', path: 'bad' }))
  const input = { kind: 'passwords', source: 'password-file' }
  const { planId } = await call('plan', input)
  options.allow = false
  await call('run', { planId, destination: 1 })
  assert.equal((await call('status', { planId })).status, 'cancelled')
  options.allow = true
  const next = await call('plan', input)
  options.targets = [{ id: 'other', name: 'Other' }]
  await call('run', { planId: next.planId, destination: 1 })
  assert.equal((await call('status', { planId: next.planId })).status, 'failed')
  assert.equal(jobs.length, 0)
})
test('folder access and Space selection preserve tab scope on explicit retry', async () => {
  const { call, jobs, options } = harness()
  options.access = false
  const route = { kind: 'tabs', source: 'chrome' }
  assert.equal((await call('plan', route)).status, 'access-required')
  const { planId } = await call('plan', { ...route, requestAccess: true })
  options.fail = true
  await call('run', { planId, choices: [1], includeOpenTabs: false })
  assert.equal((await call('status', { planId })).status, 'failed')
  options.fail = false
  await call('status', { planId, action: 'retry' })
  assert.equal(jobs[0], jobs[1])
  assert.equal(jobs[0].includeOpenTabs, false)
  assert.equal((await call('status', { planId })).status, 'completed')
})
test('combined picker accepts no injected scope and omits profile IDs', async () => {
  const { call } = harness()
  const { planId } = await call('plan', { kind: 'full' })
  await assert.rejects(call('run', { planId, choices: [1] }))
  await call('run', { planId })
  assert.equal((await call('status', { planId })).status, 'completed')
})

test('stop finishes the in-flight job and retry only starts remaining jobs', async () => {
  const { promise, resolve } = Promise.withResolvers<void>()
  const { call, jobs } = harness(() => promise)
  const { planId } = await call('plan', { kind: 'history', source: 'chrome' })
  const other = await call('plan', { kind: 'full' })
  await call('run', { planId, choices: [1, 2], destination: 1 })
  assert.equal((await call('run', { planId: other.planId })).status, 'busy')
  assert.equal((await call('status', { planId, action: 'stop' })).status, 'stopping')
  resolve()
  await setImmediate()
  assert.equal((await call('status', { planId })).status, 'stopped')
  assert.equal(jobs.length, 1)
  await call('status', { planId, action: 'retry' })
  assert.equal((await call('status', { planId })).status, 'completed')
  assert.deepEqual(
    jobs.map((job) => job.candidate.name),
    ['First', 'Second'],
  )
})

test('late cancellation reports committed profiles without their identifiers', async () => {
  const { call } = harness(undefined, true)
  const { planId } = await call('plan', { kind: 'full' })
  await call('run', { planId })
  const result = await call('status', { planId })
  assert.equal(result.status, 'partial')
  assert.equal(Reflect.get(result, 'profiles'), 1)
})

test('both agent tool registries expose all three browser import operations', async () => {
  const { createRadiusBrowserToolDefinitions } = await import('../../src/main/lib/browser-use/definitions')
  const { createClaudeCodeBrowserToolDefinitions } = await import(
    '../../src/main/lib/claude-code/dynamic-tools'
  )
  for (const tools of [
    createRadiusBrowserToolDefinitions({} as never, {}),
    createClaudeCodeBrowserToolDefinitions(() => {
      throw Error('unexpected execution')
    }),
  ]) {
    assert.deepEqual(
      tools.map((t) => t.name).filter((name) => name.startsWith('browser_import_')),
      ['browser_import_plan', 'browser_import_run', 'browser_import_status'],
    )
  }
})

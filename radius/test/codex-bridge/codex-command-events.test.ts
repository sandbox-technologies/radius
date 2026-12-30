import assert from 'node:assert/strict'
import test from 'node:test'

import { CodexCanonicalEventNormalizer } from '../../src/main/lib/codex/codex-canonical-events.ts'

for (const type of ['commandExecution', 'command_execution']) {
  test(`${type} emits a running row before a silent command finishes`, () => {
    const normalizer = new CodexCanonicalEventNormalizer('command-start-test')
    const item = { id: 'sleep-call', type, status: 'inProgress', command: 'sleep 5', cwd: '/tmp' }
    const started = normalizer.normalize({ method: 'item/started', params: { item } })

    assert.equal(started.length, 1)
    assert.equal(started[0].kind, 'tool.started')
    assert.equal(started[0].status, 'running')
    assert.equal(started[0].payload.toolId, item.id)
    assert.match(String(started[0].payload.label), /^Running /)
    assert.deepEqual(started[0].payload.args, { command: 'sleep 5', cwd: '/tmp' })
    assert.deepEqual(started[0].payload.tool, {
      kind: 'terminal', protocol: 'bash', isExploreLike: false, command: 'sleep 5',
      commandAction: { type: 'unknown' },
    })
    assert.equal(started[0].payload.result, undefined)

    const completed = normalizer.normalize({
      method: 'item/completed',
      params: { item: { ...item, status: 'completed', exitCode: 0, aggregatedOutput: '' } },
    })
    assert.equal(completed.length, 1)
    assert.equal(completed[0].kind, 'tool.completed')
    assert.equal(completed[0].status, 'completed')
    assert.equal(completed[0].payload.toolId, started[0].payload.toolId)
    assert.deepEqual(completed[0].payload.result, {
      success: { command: 'sleep 5', stdout: '', stderr: '', exitCode: 0 },
    })
  })
}

test('command output keeps its app-server action identity and classification through failure', () => {
  const normalizer = new CodexCanonicalEventNormalizer('command-output-test')
  const item = {
    id: 'search-call',
    type: 'commandExecution',
    command: 'rg needle src',
    cwd: '/tmp',
    commandActions: [{ type: 'search', command: 'rg needle src', query: 'needle', path: 'src' }],
  }
  const started = normalizer.normalize({ method: 'item/started', params: { item } })
  const output = normalizer.normalize({
    method: 'item/commandExecution/outputDelta',
    params: { itemId: item.id, delta: 'search output' },
  })
  const completed = normalizer.normalize({
    method: 'item/completed',
    params: { item: { ...item, status: 'failed', exitCode: 2, aggregatedOutput: 'search output', stderr: 'failed' } },
  })

  assert.deepEqual([...started, ...output, ...completed].map((event) => event.kind), [
    'tool.started', 'tool.output.delta', 'tool.completed',
  ])
  for (const event of [...started, ...output, ...completed]) {
    assert.equal(event.payload.toolId, item.id)
    assert.deepEqual(event.payload.tool, {
      kind: 'grep', protocol: 'bash', isExploreLike: true, command: item.command,
      commandAction: { type: 'search', path: 'src', query: 'needle' },
    })
  }
  assert.equal(output[0].payload.text, 'search output')
  assert.equal(completed[0].status, 'failed')
  assert.deepEqual(completed[0].payload.result, {
    success: { command: item.command, stdout: 'search output', stderr: 'failed', exitCode: 2 },
  })
})

test('shell-wrapped search labels keep the complete query through every event', () => {
  const normalizer = new CodexCanonicalEventNormalizer('wrapped-search')
  const item = {
    id: 'wrapped-call', type: 'commandExecution',
    command: String.raw`/bin/zsh -lc "rg -n \"two words\" src"`,
    commandActions: [{ type: 'search', command: 'rg -n "two words" src', query: 'two words', path: 'src' }],
  }
  const events = [
    ...normalizer.normalize({ method: 'item/started', params: { item } }),
    ...normalizer.normalize({ method: 'item/commandExecution/outputDelta', params: { itemId: item.id, delta: 'match' } }),
    ...normalizer.normalize({ method: 'item/completed', params: { item: { ...item, status: 'completed', exitCode: 0 } } }),
  ]
  for (const event of events) {
    assert.equal(event.payload.toolId, item.id)
    assert.match(String(event.payload.label), /two words/)
  }
})

for (const command of ['grep -r needle src', 'grep -nr needle src', 'rg -nr replacement needle src']) {
  test(`recursive grep and ripgrep replacement retain query labels: ${command}`, () => {
    const normalizer = new CodexCanonicalEventNormalizer('recursive-search')
    const item = {
      id: 'recursive-call',
      type: 'commandExecution',
      command,
      commandActions: [{ type: 'search', command, query: 'needle', path: 'src' }],
    }
    const events = [
      ...normalizer.normalize({ method: 'item/started', params: { item } }),
      ...normalizer.normalize({ method: 'item/commandExecution/outputDelta', params: { itemId: item.id, delta: 'needle' } }),
      ...normalizer.normalize({ method: 'item/completed', params: { item: { ...item, status: 'completed', exitCode: 0 } } }),
    ]
    assert.deepEqual(events.map(event => event.kind), ['tool.started', 'tool.output.delta', 'tool.completed'])
    assert.deepEqual(events.map(event => event.payload.label), ['Searching for needle', 'Searching for needle', 'Searched for "needle"'])
    for (const event of events) assert.equal(event.payload.toolId, item.id)
  })
}

test('command actions split compound commands into stable semantic rows', () => {
  const normalizer = new CodexCanonicalEventNormalizer('compound-command-actions')
  const item = {
    id: 'compound-call',
    type: 'commandExecution',
    command: 'cat package.json && rg scripts package.json',
    cwd: '/workspace',
    commandActions: [
      { type: 'read', command: 'cat package.json', name: 'package.json', path: '/workspace/package.json' },
      { type: 'search', command: 'rg scripts package.json', query: 'scripts', path: '/workspace/package.json' },
    ],
  }

  const started = normalizer.normalize({ method: 'item/started', params: { item } })
  const output = normalizer.normalize({
    method: 'item/commandExecution/outputDelta',
    params: { itemId: item.id, delta: 'output' },
  })
  const completed = normalizer.normalize({
    method: 'item/completed',
    params: { item: { ...item, status: 'completed', exitCode: 0, aggregatedOutput: 'output' } },
  })

  assert.deepEqual(started.map((event) => event.payload.toolId), ['compound-call:0', 'compound-call:1'])
  assert.deepEqual(started.map((event) => event.payload.tool?.kind), ['read', 'grep'])
  assert.deepEqual(output.map((event) => event.payload.toolId), ['compound-call:0'])
  assert.deepEqual(completed.map((event) => event.payload.toolId), ['compound-call:0', 'compound-call:1'])
  assert.equal(completed[0].payload.result?.success?.stdout, 'output')
  assert.equal(completed[1].payload.result?.success?.stdout, undefined)
  assert.equal(started[0].payload.args?.path, '/workspace/package.json')
  assert.equal(started[1].payload.args?.query, 'scripts')
})

test('commands without app-server actions stay generic instead of being regex-classified', () => {
  const normalizer = new CodexCanonicalEventNormalizer('legacy-command')
  const [started] = normalizer.normalize({
    method: 'item/started',
    params: { item: { id: 'legacy-search', type: 'commandExecution', command: 'rg needle src' } },
  })

  assert.equal(started.payload.tool?.kind, 'terminal')
  assert.deepEqual(started.payload.tool?.commandAction, { type: 'unknown' })
  assert.equal(started.payload.label, 'Running rg needle src')
})

test('command labels never cut an emoji in half when they shorten', () => {
  const hasLoneSurrogate = (value: string) =>
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value)
  const normalizer = new CodexCanonicalEventNormalizer('emoji-labels')
  const query = `${'q'.repeat(28)}🎉 tail`
  const search = { id: 'emoji-search', type: 'commandExecution', command: `rg "${query}" src`,
    commandActions: [{ type: 'search', command: `rg "${query}" src`, query, path: 'src' }] }
  const command = `echo ${'a'.repeat(63)}🎉 done and more`
  const unknown = { id: 'emoji-command', type: 'commandExecution', command, commandActions: [{ type: 'unknown', command }] }

  const [searchStarted] = normalizer.normalize({ method: 'item/started', params: { item: search } })
  const [searchCompleted] = normalizer.normalize({
    method: 'item/completed', params: { item: { ...search, status: 'completed', exitCode: 0 } },
  })
  const [unknownStarted] = normalizer.normalize({ method: 'item/started', params: { item: unknown } })

  assert.equal(searchStarted.payload.label, `Searching for ${'q'.repeat(28)}🎉...`)
  assert.equal(searchCompleted.payload.label, `Searched for "${'q'.repeat(28)}🎉..."`)
  assert.equal(unknownStarted.payload.label, `Running echo ${'a'.repeat(63)}🎉...`)
  for (const label of [searchStarted, searchCompleted, unknownStarted].map(event => String(event.payload.label))) {
    assert.equal(hasLoneSurrogate(label), false)
  }
})

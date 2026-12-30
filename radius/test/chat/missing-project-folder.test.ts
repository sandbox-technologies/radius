import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'
import vm from 'node:vm'

/**
 * A project whose folder was moved or deleted outside Radius must fail its send
 * with the reason, before any agent starts. The service imports Electron at
 * module scope, so the real `startTurn` (and the real guard it calls) runs in a
 * sandbox holding only the identifiers its admission path touches.
 */
const serviceSource = ts.createSourceFile('chat-turn-service.ts', readFileSync(new URL(
  '../../src/main/lib/chat/chat-turn-service.ts', import.meta.url,
), 'utf8'), ts.ScriptTarget.Latest, true)
const startTurn = serviceSource.statements
  .find((node): node is ts.ClassDeclaration => ts.isClassDeclaration(node) && node.name?.text === 'ChatTurnService')!
  .members.find(node => node.name?.getText(serviceSource) === 'startTurn')!.getText(serviceSource)

const cwdExports = {} as {
  resolveRuntimeCwd: (request: unknown) => string
  missingProjectFolderError: (cwd: string) => string | null
}
vm.runInNewContext(ts.transpileModule(readFileSync(new URL(
  '../../src/main/lib/chat/chat-turn-cwd.ts', import.meta.url,
), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, {
  exports: cwdExports,
  module: { exports: cwdExports },
  require: (specifier: string) => specifier === 'node:fs' ? { statSync } : {
    lookupMovedLocalCwdForChat: () => null,
    resolveCwdForChat: () => { throw Error('a project chat must not fall back to a chat folder') },
  },
})

const compiled = ts.transpileModule(`class Service { ${startTurn} }; exports.Service = Service`, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

/** `requests` collects every request that got past admission. */
function startTurnWith(projectPath: string, requests: unknown[]) {
  const exports = {}
  vm.runInNewContext(compiled, {
    exports,
    Error,
    logChatSendDebug() {},
    summarizeStartRequest: () => ({}),
    resolveRuntimeCwd: cwdExports.resolveRuntimeCwd,
    missingProjectFolderError: cwdExports.missingProjectFolderError,
    blockedWorkspaceActivity: () => null,
    activeTurnSourceForRequest: (request: unknown) => { requests.push(request); return null },
    warnChatSendDebug() {},
    warnHarnessRuntime() {},
  })
  const instance = Object.assign(new (exports as {
    Service: new () => { startTurn: (request: unknown, webContents: unknown) => Promise<{ ok: boolean, error?: string }> }
  }).Service(), {
    planContinuationRuntimeGate: { consume: (request: unknown) => ({ continuation: null, request }) },
    // Admission reads the journal first: no receipt exists for a fresh send.
    journal: { getTurnForRequest: () => undefined },
  })
  return instance.startTurn({
    requestId: 'request',
    conversationId: 'conversation',
    sessionId: 'session',
    context: { identity: { projectPath, browserTabId: '1' }, runtime: { provider: 'pi', model: 'model' } },
    request: { messages: [] },
  }, { cwd: projectPath })
}

function temporaryFolder(prefix: string): string {
  return mkdtempSync(path.join(tmpdir(), prefix))
}

test('a send into a deleted project folder is refused with the reason and no agent starts', async () => {
  const project = path.join(temporaryFolder('radius-missing-project-'), 'moved-away')
  mkdirSync(project)
  rmSync(project, { recursive: true })
  const requests: unknown[] = []
  const result = await startTurnWith(project, requests)
  assert.equal(result.ok, false)
  assert.equal(result.error, `The project folder was not found: ${project}. It may have been moved or deleted.`)
  assert.deepEqual(requests, [], 'the turn must be refused before the runtime is chosen')
})

test('a send into a path that is not a folder is refused the same way', async () => {
  const file = path.join(temporaryFolder('radius-missing-project-'), 'notes.txt')
  writeFileSync(file, 'not a project\n')
  const result = await startTurnWith(file, [])
  assert.equal(result.ok, false)
  assert.match(String(result.error), /project folder was not found/)
})

test('a send into an existing folder still reaches the runtime', async () => {
  const requests: unknown[] = []
  await startTurnWith(temporaryFolder('radius-live-project-'), requests)
  assert.equal(requests.length, 1, 'the folder check must not block a healthy project')
})

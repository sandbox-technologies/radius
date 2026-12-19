import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveWindowWorkspace, type WindowWorkspacePolicyPort } from '../../src/main/browser-runtime/window-workspace-policy'
import type { BrowserShellWorkspaceRecord } from '@shared/worktrees/contracts'

const worktree: BrowserShellWorkspaceRecord = { id: 'durable', rootPath: '/repo', label: 'Durable', kind: 'worktree',
  createdAt: 1, updatedAt: 1, lastUsedAt: 1, sourceProjectPath: '/source',
  worktree: { path: '/repo', gitRoot: '/source', managedBy: 'radius', createdBy: 'radius', status: 'ready' } }
const fixture = (): WindowWorkspacePolicyPort => ({ recent: () => [], worktrees: () => [], isDirectory: async () => true })

test('ordinary project labels remain presentation while root must be an available directory', async () => {
  const port = fixture()
  assert.deepEqual(await resolveWindowWorkspace({ rootPath: '/repo', label: ' Custom ' }, port), {
    rootPath: '/repo', label: 'Custom', kind: 'project' })
  port.isDirectory = async () => false
  await assert.rejects(resolveWindowWorkspace({ rootPath: '/repo', label: '' }, port), /unavailable/)
})

test('worktree identity, label and status come from the unique durable record', async () => {
  const port = fixture(); port.worktrees = () => [worktree]
  port.isDirectory = async () => { throw Error('Creating worktrees may not exist yet') }
  const result = await resolveWindowWorkspace({ rootPath: '/repo', label: 'Stale', worktreeStatus: 'failed' }, port)
  assert.equal(result.label, 'Durable'); assert.equal(result.workspaceId, 'durable')
  assert.equal(result.worktreeStatus, 'ready'); assert.equal(result.sourceProjectPath, '/source')
  port.worktrees = () => [worktree, { ...worktree, id: 'other' }]
  await assert.rejects(resolveWindowWorkspace({ rootPath: '/repo', label: '' }, port), /unique/)
})

test('a stale recent record cannot resurrect a deleted worktree', async () => {
  const port = fixture()
  port.recent = () => [{ path: '/repo', name: 'Old', lastOpened: 1, kind: 'worktree', workspaceId: 'deleted' }]
  await assert.rejects(resolveWindowWorkspace({ rootPath: '/repo', label: '' }, port), /durable registry/)
})

test('a missing folder is unavailable, not a raw ENOENT', async () => {
  const port = fixture()
  port.isDirectory = async () => { throw Object.assign(Error('ENOENT'), { code: 'ENOENT' }) }
  await assert.rejects(resolveWindowWorkspace({ rootPath: '/missing', label: 'x' }, port), /unavailable/)
})

test('main rechecks the durable registry after asynchronous directory lookup', async () => {
  const port = fixture()
  port.isDirectory = async () => { port.worktrees = () => [worktree]; return true }
  assert.equal((await resolveWindowWorkspace({ rootPath: '/repo', label: 'Old' }, port)).workspaceId, 'durable')
})

test('explicit caller workspace identities cannot redirect to another durable record', async () => {
  const port = fixture(); port.worktrees = () => [worktree]
  for (const change of [{ kind: 'project' as const }, { workspaceId: 'other' }, { sourceProjectPath: '/other' }]) {
    await assert.rejects(resolveWindowWorkspace({ rootPath: '/repo', label: '', ...change }, port), /identity changed/)
  }
})

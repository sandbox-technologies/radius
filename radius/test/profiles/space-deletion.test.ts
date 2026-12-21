import assert from 'node:assert/strict'
import test from 'node:test'
import { confirmSpaceDeletion, spaceDeletionDialog } from '../../src/main/features/profiles/space-deletion'

test('Enter defaults to Delete for the clicked Space and cancellation leaves it intact', async () => {
  const removed: string[] = []
  let accepted = false
  const host = {
    get: (id: string) => id === 'background' ? { name: 'Reading', profileId: 'work' } : null,
    canDelete: () => true, isCurrent: () => true,
    confirm: async (payload: ReturnType<typeof spaceDeletionDialog>) => {
      assert.equal(payload.title, 'Delete “Reading”?')
      assert.equal(payload.defaultAction, 'primary')
      assert.equal(payload.primaryKind, 'danger')
      return accepted
    }, remove: async (id: string) => { removed.push(id) },
  }
  await confirmSpaceDeletion('background', host)
  assert.deepEqual(removed, [])
  accepted = true
  await confirmSpaceDeletion('background', host)
  assert.deepEqual(removed, ['background'])
})

test('confirmation rechecks Space identity, deletability and source lifecycle', async () => {
  for (const invalidate of ['removed', 'last-space', 'closed', 'profile-changed']) {
    let valid = true
    await confirmSpaceDeletion('clicked', {
      get: () => !valid && invalidate === 'removed' ? null : { name: 'Space', profileId: !valid && invalidate === 'profile-changed' ? 'new' : 'old' },
      canDelete: () => valid || invalidate !== 'last-space', isCurrent: () => valid || invalidate !== 'closed',
      confirm: async () => { valid = false; return true },
      remove: async () => assert.fail(`Must not delete after ${invalidate}`),
    })
  }
})

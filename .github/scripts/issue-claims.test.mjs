import assert from 'node:assert/strict'
import test from 'node:test'

import { CONFIG, decideAssign, decideStale, decideUnassign, parseCommand, warningMessage } from './issue-claims.mjs'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-12-31T00:00:00Z')
const ago = (days) => new Date(NOW - days * DAY).toISOString()
const BOT = { login: 'github-actions[bot]' }

const openIssue = (overrides = {}) => ({ state: 'open', labels: [], assignees: [], ...overrides })

test('parseCommand only accepts the command as the first word', () => {
  assert.equal(parseCommand('/assign'), 'assign')
  assert.equal(parseCommand('  /ASSIGN\nI have an idea'), 'assign')
  assert.equal(parseCommand('/unassign'), 'unassign')
  assert.equal(parseCommand('/assigned'), null)
  assert.equal(parseCommand('please /assign me'), null)
  assert.equal(parseCommand(''), null)
  assert.equal(parseCommand(undefined), null)
})

test('decideAssign assigns an unclaimed open issue', () => {
  const d = decideAssign({ issue: openIssue(), commenter: 'alice', isMaintainer: false, activeClaims: [] })
  assert.equal(d.action, 'assign')
  assert.match(d.message, /@alice/)
})

test('decideAssign refuses closed, taken, and own issues', () => {
  const base = { commenter: 'alice', isMaintainer: false, activeClaims: [] }
  assert.equal(decideAssign({ ...base, issue: openIssue({ state: 'closed' }) }).action, 'reply')
  const taken = decideAssign({ ...base, issue: openIssue({ assignees: ['bob'] }) })
  assert.equal(taken.action, 'reply')
  assert.match(taken.message, /@bob/)
  assert.match(decideAssign({ ...base, issue: openIssue({ assignees: ['Alice'] }) }).message, /already assigned to you/)
})

test('decideAssign respects blocked labels except for maintainers', () => {
  const issue = openIssue({ labels: ['Needs-Discussion'] })
  assert.equal(decideAssign({ issue, commenter: 'alice', isMaintainer: false, activeClaims: [] }).action, 'reply')
  assert.equal(decideAssign({ issue, commenter: 'alice', isMaintainer: true, activeClaims: [] }).action, 'assign')
})

test('decideAssign caps active claims for contributors only', () => {
  const claims = Array.from({ length: CONFIG.maxActiveClaims }, (_, i) => i + 10)
  const capped = decideAssign({ issue: openIssue(), commenter: 'alice', isMaintainer: false, activeClaims: claims })
  assert.equal(capped.action, 'reply')
  assert.match(capped.message, /#10/)
  assert.equal(decideAssign({ issue: openIssue(), commenter: 'alice', isMaintainer: true, activeClaims: claims }).action, 'assign')
})

test('decideUnassign only releases your own claim', () => {
  assert.equal(decideUnassign({ issue: openIssue({ assignees: ['alice'] }), commenter: 'ALICE' }).action, 'unassign')
  assert.equal(decideUnassign({ issue: openIssue({ assignees: ['bob'] }), commenter: 'alice' }).action, 'reply')
})

const assigned = (days, actor = BOT, login = 'alice') => ({ event: 'assigned', actor, assignee: { login }, created_at: ago(days) })
const commented = (days, login, body = 'hi') => ({ event: 'commented', actor: { login }, user: { login }, body, created_at: ago(days) })
const stale = (timeline) => decideStale({ assignee: 'alice', timeline, now: NOW }).action

test('decideStale leaves fresh and manual claims alone', () => {
  assert.equal(stale([assigned(3)]), 'none')
  assert.equal(stale([assigned(40, { login: 'maintainer' })]), 'none')
  assert.equal(stale([]), 'none')
})

test('decideStale warns after the stale window with no PR', () => {
  assert.equal(stale([assigned(CONFIG.staleAfterDays)]), 'warn')
})

test('decideStale keeps claims with an open PR by the assignee', () => {
  const pr = (state, login) => ({
    event: 'cross-referenced',
    created_at: ago(10),
    source: { issue: { pull_request: {}, state, user: { login } } },
  })
  assert.equal(stale([assigned(30), pr('open', 'alice')]), 'none')
  assert.equal(stale([assigned(30), pr('closed', 'alice')]), 'warn')
  assert.equal(stale([assigned(30), pr('open', 'bob')]), 'warn')
})

test('decideStale treats an assignee comment as activity', () => {
  assert.equal(stale([assigned(30), commented(5, 'alice')]), 'none')
  assert.equal(stale([assigned(30), commented(5, 'bob')]), 'warn')
})

test('decideStale releases only after the grace period following a warning', () => {
  const warn = (days) => commented(days, 'github-actions[bot]', warningMessage('alice'))
  assert.equal(stale([assigned(20), warn(1)]), 'none')
  assert.equal(stale([assigned(20), warn(CONFIG.graceAfterWarningDays)]), 'release')
  // A reply after the warning resets the clock.
  assert.equal(stale([assigned(30), warn(10), commented(9, 'alice')]), 'none')
  // A re-claim after an old warning starts fresh.
  assert.equal(stale([assigned(40), warn(20), assigned(2)]), 'none')
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { TerminalViewOwners } from '../../src/main/lib/terminal/terminal-view-owners.ts'

test('shared terminal leases survive either view closing and release once at the final owner', () => {
  for (const first of ['dock', 'popout']) {
    const owners = new TerminalViewOwners()
    owners.attach('pty', 'dock')
    owners.attach('pty', 'dock')
    owners.attach('pty', 'popout')
    assert.equal(owners.release('pty', 'unknown'), false)
    assert.equal(owners.release('pty', first), false)
    const last = first === 'dock' ? 'popout' : 'dock'
    assert.equal(owners.canRespond('pty', last), true)
    assert.equal(owners.release('pty', last), true)
    assert.equal(owners.release('pty', last), false)
  }
})

test('only the controlling live Ghostty view may answer PTY queries', () => {
  const owners = new TerminalViewOwners()
  owners.attach('a', 'renderer-1:surface-1')
  owners.attach('a', 'renderer-2:surface-1')
  owners.attach('b', 'renderer-3:surface-1')
  assert(owners.canRespond('a', 'renderer-1:surface-1'))
  assert(!owners.canRespond('a', 'renderer-2:surface-1'))
  owners.control('a', 'renderer-2:surface-1')
  assert(!owners.canRespond('a', 'renderer-1:surface-1'))
  assert(owners.canRespond('a', 'renderer-2:surface-1'))
  assert(!owners.canRespond('a', 'renderer-3:surface-1'))
  owners.control('a', 'forged')
  assert(owners.canRespond('a', 'renderer-2:surface-1'))
  owners.clear('a')
  assert(!owners.canRespond('a', 'renderer-2:surface-1'))
  assert(owners.canRespond('b', 'renderer-3:surface-1'))
})

test('requested grids follow live leases and never leak across release or clear', () => {
  const owners = new TerminalViewOwners()
  owners.attach('pty', 'first')
  owners.attach('pty', 'second')
  owners.rememberSize('pty', 'first', { cols: 120, rows: 40 })
  owners.rememberSize('pty', 'second', { cols: 55, rows: 18 })
  owners.rememberSize('pty', 'forged', { cols: 200, rows: 80 })
  assert.deepEqual(owners.controllingSize('pty'), { ownerId: 'first', cols: 120, rows: 40 })
  owners.release('pty', 'first')
  assert.deepEqual(owners.controllingSize('pty'), { ownerId: 'second', cols: 55, rows: 18 })
  owners.attach('pty', 'first')
  owners.control('pty', 'first')
  assert.equal(owners.controllingSize('pty'), undefined, 'a new lease must not inherit its old grid')
  owners.clear('pty')
  owners.attach('pty', 'second')
  assert.equal(owners.controllingSize('pty'), undefined)
})

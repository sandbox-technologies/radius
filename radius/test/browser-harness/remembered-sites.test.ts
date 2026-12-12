import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  listRememberedSites,
  parseRememberedSiteHost,
  rememberedSiteOrigin,
  rememberSiteVisit,
} from '../../src/main/features/browser-harness/workspace/remembered-sites.ts'

const NOW = Date.UTC(2026, 11, 10)

test('site memory keeps origins and discards private paths, queries and fragments', () => {
  assert.equal(rememberedSiteOrigin('https://work.example.com/team/private?token=secret#message'), 'https://work.example.com')
  assert.equal(rememberedSiteOrigin('http://localhost:9000/private'), 'http://localhost:9000')
  for (const url of ['file:///private/tmp', 'data:text/html,hello', 'https://name:secret@example.com/', 'radius://chat/']) {
    assert.equal(rememberedSiteOrigin(url), null)
  }
  assert.equal(parseRememberedSiteHost(' WORK.example.com '), 'work.example.com')
  assert.equal(parseRememberedSiteHost('https://work.example.com/private'), undefined)
})

test('visits, verified accounts and shared-host accounts are recalled independently by profile', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'radius-remembered-sites-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const work = path.join(root, 'work')
  const personal = path.join(root, 'personal')
  mkdirSync(work)
  mkdirSync(personal)

  assert.ok(rememberSiteVisit(work, 'https://work.example.com/private?secret=secret#thread', { accountLabel: 'work@example.com' }, NOW))
  assert.ok(rememberSiteVisit(work, 'https://work.example.com/other', { accountLabel: '@other' }, NOW + 1))
  assert.ok(rememberSiteVisit(work, 'https://second.example.net/me', {}, NOW + 2))
  assert.ok(rememberSiteVisit(work, 'https://public.example.org/home', undefined, NOW + 3))
  assert.ok(rememberSiteVisit(personal, 'https://work.example.com/me', { accountLabel: 'personal@example.com' }, NOW + 4))
  assert.equal(rememberSiteVisit(work, 'https://work.example.com/me', { accountLabel: 'message body or arbitrary label' }, NOW + 5), false)

  assert.deepEqual(listRememberedSites(work, 'work.example.com'), [{
    origin: 'https://work.example.com',
    lastVisitedAt: NOW + 1,
    accounts: [
      { accountLabel: '@other', lastVerifiedAt: NOW + 1 },
      { accountLabel: 'work@example.com', lastVerifiedAt: NOW },
    ],
  }])
  assert.deepEqual(listRememberedSites(work).map(site => [site.origin, site.accounts.length]), [
    ['https://second.example.net', 1],
    ['https://work.example.com', 2],
    ['https://public.example.org', 0],
  ])
  assert.deepEqual(listRememberedSites(personal).flatMap(site => site.accounts.map(account => account.accountLabel)), ['personal@example.com'])
  const file = path.join(work, 'radius-remembered-sites.json')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.doesNotMatch(readFileSync(file, 'utf8'), /private|secret|thread|message body|personal@example/)
  writeFileSync(file, 'invalid JSON')
  assert.deepEqual(listRememberedSites(work), [])
})

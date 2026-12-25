import assert from 'node:assert/strict'
import test from 'node:test'

import { cleanTitle, localConversationTitle } from '../../src/main/lib/chat/conversation-title'

function hasLoneSurrogate(value: string): boolean {
  return /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value)
}

test('local title drops the stray quote left from a leading quoted phrase', () => {
  assert.equal(
    localConversationTitle('"Cannot read properties of undefined" when I open settings'),
    'Cannot read properties of undefined when',
  )
})

test('local title keeps balanced quotes', () => {
  assert.equal(localConversationTitle('What does "this" do in JavaScript classes'), 'What does "this" do in JavaScript')
})

test('local title drops a stray backtick and keeps balanced ones', () => {
  assert.equal(localConversationTitle('`npm install` fails on CI with EACCES'), 'npm install fails on CI with')
  assert.equal(localConversationTitle('Why does `npm ci` fail here?'), 'Why does `npm ci` fail here?')
})

test('local title keeps apostrophes', () => {
  assert.equal(localConversationTitle("Why doesn't the users' list load"), "Why doesn't the users' list load")
})

test('local title cuts at 50 characters without splitting an emoji', () => {
  const title = localConversationTitle(`${'a'.repeat(49)}🎉 party`)
  assert.equal(title, `${'a'.repeat(49)}🎉`)
  assert.equal(hasLoneSurrogate(title ?? ''), false)
})

test('local title leaves a plain message unchanged', () => {
  assert.equal(localConversationTitle('Summarize this page'), 'Summarize this page')
})

test('local title collapses whitespace and strips a trailing period', () => {
  assert.equal(localConversationTitle('  Fix\tthe\n\nlogin   bug.  '), 'Fix the login bug')
})

test('local title is null for empty input', () => {
  assert.equal(localConversationTitle('   '), null)
  assert.equal(cleanTitle('""', 50), null)
})

test('hosted title cleanup still strips wrapping quotes', () => {
  assert.equal(cleanTitle('"Debugging the settings page."', 50), 'Debugging the settings page')
})

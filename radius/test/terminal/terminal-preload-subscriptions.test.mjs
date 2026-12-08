import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { URL } from 'node:url'
import test from 'node:test'
import ts from 'typescript'

const source = await readFile(new URL('../../src/preload/lib/browser-shell.ts', import.meta.url), 'utf8')
const parsed = ts.createSourceFile('browser-shell.ts', source, ts.ScriptTarget.Latest, true)
const declaration = parsed.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'retainTerminalEventSubscription')
assert(declaration, 'production terminal subscription function must exist')
const implementation = ts.transpileModule(declaration.getText(parsed), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText

function fixture() {
  const sent = []
  const retain = new Function('ipcRenderer', `
    const terminalEventSubscriptionCounts = new Map();
    const TERMINAL_EVENT_SUBSCRIBE_CHANNEL = 'subscribe';
    const TERMINAL_EVENT_UNSUBSCRIBE_CHANNEL = 'unsubscribe';
    ${implementation}
    return retainTerminalEventSubscription;
  `)({ send: (...args) => sent.push(args) })
  return { retain, sent }
}

test('repeated cleanup cannot disconnect another terminal subscriber', () => {
  const { retain, sent } = fixture()
  const first = retain('data:shared', 10)
  const second = retain('data:shared')
  first(); first()
  assert.deepEqual(sent, [['subscribe', { channel: 'data:shared', replayCursor: 10 }]])
  second(); second()
  assert.deepEqual(sent.at(-1), ['unsubscribe', { channel: 'data:shared' }])
  assert.equal(sent.length, 2)
})

test('an old cleanup cannot disconnect a newly mounted subscription generation', () => {
  const { retain, sent } = fixture()
  const old = retain('state:shared')
  old()
  const next = retain('state:shared')
  old()
  assert.equal(sent.length, 3, 'stale cleanup must not send an unsubscribe for the new mount')
  next()
  assert.equal(sent.length, 4)
})

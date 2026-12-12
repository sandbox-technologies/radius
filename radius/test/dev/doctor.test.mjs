import assert from 'node:assert/strict'
import test from 'node:test'
import { diagnose } from '../../scripts/doctor.mjs'

function check(overrides = {}, options = {}) {
  const messages = []
  const tools = {
    'python3 --version': 'Python 3.12',
    'xcode-select -p': '/Library/Developer/CommandLineTools',
    'xcrun --sdk macosx --show-sdk-version': '27.2',
    'xcrun --find clang++': '/usr/bin/clang++',
    'xcrun swift --version': 'Apple Swift version 6.2.0',
    'xcrun swiftc -typecheck -': '',
    'sw_vers -productVersion': '15.6',
    ...overrides,
  }
  const failures = diagnose({
    platform: 'darwin', node: '22.19.0', pnpm: '10.24.0',
    report: message => messages.push(message),
    probe(command, args, input) {
      if (input) assert.match(input, /@State/)
      return tools[[command, ...args].join(' ')] ?? null
    },
    ...options,
  })
  return { failures, output: messages.join('\n') }
}

test('a working SwiftUI compiler passes even with standalone tools and no formatter', () => {
  assert.equal(check().failures, 0)
})

test('reports old Swift and broken SwiftUI macro support independently', () => {
  const old = check({ 'xcrun swift --version': 'Apple Swift version 6.1.2' })
  assert.equal(old.failures, 1)
  assert.match(old.output, /Swift 6.2 or newer/)
  const broken = check({ 'xcrun swiftc -typecheck -': null })
  assert.equal(broken.failures, 1)
  assert.match(broken.output, /SwiftUI @State.*full Xcode/)
})

test('missing tools and old JavaScript runtimes produce actionable failures', () => {
  const result = check({ 'python3 --version': null, 'xcrun swift --version': null },
    { node: '22.9.0', pnpm: '10.2.0' })
  assert.equal(result.failures, 4)
  assert.match(result.output, /Python 3 missing/)
})

test('portable hosts skip Apple tool probes', () => {
  assert.equal(check({}, { platform: 'linux', probe: () => assert.fail() }).failures, 1)
})

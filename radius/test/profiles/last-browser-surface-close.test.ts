import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

const source = readFileSync(new URL('../../src/main/index.ts', import.meta.url), 'utf8')
const tree = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true)
const declaration = tree.statements.find(statement => ts.isFunctionDeclaration(statement)
  && statement.name?.text === 'installLastBrowserSurfaceCloseHandler')

function fixture(surfaceCount: number, spacesPerSurface: number, neutral: boolean, stableHost = true) {
  assert(declaration, 'The final browser surface must request app quit before native window teardown')
  const code = ts.transpileModule(declaration.getText(tree), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText
  const windows: TestWindow[] = []
  const hosts = new Map<number, TestWindow>()
  const profiles = new Map<number, string>()
  const surfaces: TestWindow[][] = []
  const activeWindows = new Map<number, TestWindow>()
  let quits = 0
  class TestWindow extends EventEmitter {
    id = windows.length + 1
    destroyed = false
    mode = 'browser'
    constructor() { super(); windows.push(this) }
    isDestroyed() { return this.destroyed }
  }
  for (let surface = 0; surface < surfaceCount; surface++) {
    const host = new TestWindow()
    const members = neutral ? [] : [host]
    hosts.set(host.id, host)
    for (let space = members.length; space < spacesPerSurface; space++) {
      const member = new TestWindow()
      members.push(member)
      hosts.set(member.id, host)
    }
    for (const [index, member] of members.entries()) profiles.set(member.id, `profile-${index % 2}`)
    surfaces.push([host, ...members.filter(member => member !== host)])
    for (const member of [host, ...members]) activeWindows.set(member.id, members[0])
  }
  const context = vm.createContext({
    quitDiagnostics: { begin() {} },
    appQuitRequested: false, updateRestartWindowCloseGuarded: false,
    deletingSpaceIds: new Set<string>(), changingSpaceProfileIds: new Set<string>(),
    spaceIdsByWindow: new Map(windows.map(window => [window.id, `space-${window.id}`])),
    BrowserWindow: { getAllWindows: () => windows },
    profileSpaceHost: (window: TestWindow) => stableHost ? hosts.get(window.id) ?? window : window,
    profileSpaces: { activeWindowFor: (window: TestWindow) => activeWindows.get(window.id) ?? window },
    getWindowContext: (window: TestWindow) => ({ mode: window.mode }),
    profileWindowManager: { getWindowProfileId: (id: number) => profiles.get(id) ?? null },
    app: { quit: () => { quits++ } },
  })
  const install = vm.runInContext(`${code}\ninstallLastBrowserSurfaceCloseHandler`, context)
  for (const window of windows) install(window)
  return { windows, surfaces, profiles, context, quits: () => quits,
    select(surface: number, space: number) {
      for (const member of surfaces[surface]) activeWindows.set(member.id, surfaces[surface][space])
    },
    close(window: TestWindow, prevented = false) {
      const event = { defaultPrevented: prevented, preventDefault() { this.defaultPrevented = true } }
      window.emit('close', event)
      return event
    },
  }
}

for (const spaces of [2, 4]) {
  test(`fallback ${spaces}-Space collection counts as one logical surface`, () => {
    const f = fixture(1, spaces, false, false)
    f.select(0, spaces - 1)
    assert.equal(f.close(f.surfaces[0][0]).defaultPrevented, false, 'Hidden runtime retirement is not app quit')
    assert.equal(f.close(f.surfaces[0][spaces - 1]).defaultPrevented, true)
    assert.equal(f.quits(), 1)
  })
  test(`two fallback ${spaces}-Space collections remain independent`, () => {
    const f = fixture(2, spaces, false, false)
    assert.equal(f.close(f.surfaces[0][0]).defaultPrevented, false)
    assert.equal(f.quits(), 0)
    for (const member of f.surfaces[0]) member.destroyed = true
    assert.equal(f.close(f.surfaces[1][0]).defaultPrevented, true)
    assert.equal(f.quits(), 1)
  })
}

for (const neutral of [false, true]) for (const spaces of [1, 2, 4]) {
  test(`last ${neutral ? 'neutral' : 'profile'} host with ${spaces} Spaces saves through app quit`, () => {
    const f = fixture(1, spaces, neutral)
    assert.equal(f.close(f.surfaces[0][0]).defaultPrevented, true)
    assert.equal(f.quits(), 1)
    assert(f.windows.every(window => !window.destroyed), 'The quit preparation must still have every renderer')
  })
  test(`closing one of two ${neutral ? 'neutral' : 'profile'} hosts with ${spaces} Spaces does not quit`, () => {
    const f = fixture(2, spaces, neutral)
    assert.equal(f.close(f.surfaces[0][0]).defaultPrevented, false)
    assert.equal(f.quits(), 0)
    for (const member of f.surfaces[0]) member.destroyed = true
    assert.equal(f.close(f.surfaces[1][0]).defaultPrevented, true)
    assert.equal(f.quits(), 1)
  })
}

for (const flag of ['appQuitRequested', 'updateRestartWindowCloseGuarded']) {
  test(`${flag} keeps its existing close coordination`, () => {
    const f = fixture(1, 4, true)
    f.context[flag] = true
    assert.equal(f.close(f.surfaces[0][0]).defaultPrevented, false)
    assert.equal(f.quits(), 0)
  })
}

for (const set of ['deletingSpaceIds', 'changingSpaceProfileIds']) {
  test(`${set} cannot turn runtime retirement into app quit`, () => {
    const f = fixture(1, 2, false)
    f.context[set].add(`space-${f.surfaces[0][0].id}`)
    assert.equal(f.close(f.surfaces[0][0]).defaultPrevented, false)
    assert.equal(f.quits(), 0)
  })
}

test('an unrelated Space mutation cannot bypass saving the final surface', () => {
  const f = fixture(1, 4, true)
  f.context.deletingSpaceIds.add('a-different-space')
  assert.equal(f.close(f.surfaces[0][0]).defaultPrevented, true)
  assert.equal(f.quits(), 1)
})

test('background runtime retirement and already cancelled closes never quit', () => {
  const f = fixture(1, 4, true)
  assert.equal(f.close(f.surfaces[0][1]).defaultPrevented, false)
  assert.equal(f.close(f.surfaces[0][0], true).defaultPrevented, true)
  assert.equal(f.quits(), 0)
})

for (const neutral of [false, true]) for (const mode of ['pwa', 'page-popup']) for (const spaces of [1, 2, 4]) {
  test(`independent ${mode} with ${spaces} Spaces (${neutral ? 'neutral' : 'profile'} host) prevents browser close from quitting`, () => {
    const f = fixture(2, spaces, neutral)
    f.surfaces[1][neutral ? 1 : 0].mode = mode
    assert.equal(f.close(f.surfaces[0][0]).defaultPrevented, false)
    assert.equal(f.quits(), 0)
    for (const member of f.surfaces[0]) member.destroyed = true
    assert.equal(f.close(f.surfaces[1][0]).defaultPrevented, true, 'Final legitimate surface uses the quit flush')
    assert.equal(f.quits(), 1)
  })
  test(`closing ${mode} with ${spaces} Spaces (${neutral ? 'neutral' : 'profile'} host) preserves the independent browser`, () => {
    const f = fixture(2, spaces, neutral)
    f.surfaces[1][neutral ? 1 : 0].mode = mode
    assert.equal(f.close(f.surfaces[1][0]).defaultPrevented, false)
    assert.equal(f.quits(), 0)
    for (const member of f.surfaces[1]) member.destroyed = true
    assert.equal(f.close(f.surfaces[0][0]).defaultPrevented, true)
    assert.equal(f.quits(), 1)
  })
}

test('independent PWA and popup keep one another alive without a browser window', () => {
  const f = fixture(2, 1, false)
  f.surfaces[0][0].mode = 'pwa'
  f.surfaces[1][0].mode = 'page-popup'
  assert.equal(f.close(f.surfaces[0][0]).defaultPrevented, false)
  assert.equal(f.quits(), 0)
  f.surfaces[0][0].destroyed = true
  assert.equal(f.close(f.surfaces[1][0]).defaultPrevented, true)
  assert.equal(f.quits(), 1)
})

test('unregistered utility windows do not count as independent user surfaces', () => {
  const f = fixture(2, 2, true)
  for (const member of f.surfaces[1]) f.profiles.delete(member.id)
  assert.equal(f.close(f.surfaces[0][0]).defaultPrevented, true)
  assert.equal(f.quits(), 1)
})

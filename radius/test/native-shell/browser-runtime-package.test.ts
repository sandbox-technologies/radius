import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

const root = new URL('../../../packages/browser-runtime/src/', import.meta.url)
test('production main bundles the source-only runtime package instead of importing TypeScript at runtime', () => {
  const source = ts.createSourceFile('electron.vite.config.ts',
    readFileSync(new URL('../../electron.vite.config.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
  let dependencies: string[] | null = null
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'bundledMainDeps'
      && node.initializer && ts.isArrayLiteralExpression(node.initializer)) {
      dependencies = node.initializer.elements.filter(ts.isStringLiteral).map(element => element.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  assert(dependencies, 'bundledMainDeps must describe source-only main packages')
  assert((dependencies as string[]).includes('@inspector/browser-runtime'))
})

test('public core has a closed dependency graph with no Electron, UI or Radius policy import', () => {
  const visited = new Set<string>()
  function visit(url: URL) {
    if (visited.has(url.pathname)) return
    visited.add(url.pathname)
    const code = ts.transpileModule(readFileSync(url, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText
    for (const dependency of ts.preProcessFile(code).importedFiles) {
      assert(dependency.fileName.startsWith('./'), dependency.fileName)
      visit(new URL(`${dependency.fileName}.ts`, url))
    }
  }
  visit(new URL('index.ts', root))
  assert.equal(visited.size, 5)
})

test('React adapter releases only its subscription and preserves method receivers', () => {
  let subscribed = 0, unsubscribed = 0
  const exports: Record<string, (store: unknown) => unknown> = {}
  const code = ts.transpileModule(readFileSync(new URL('react.ts', root), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  vm.runInNewContext(code, { exports, require(name: string) {
    assert.equal(name, 'react')
    return { useCallback: (callback: unknown) => callback,
      useSyncExternalStore(subscribe: (listener: () => void) => () => void, get: () => unknown) {
        const off = subscribe(() => {})
        off()
        return get()
      },
    }
  } })
  const store = { snapshot: { revision: 3 },
    subscribe() { assert.equal(this, store); subscribed++; return () => { unsubscribed++ } },
    getSnapshot() { assert.equal(this, store); return this.snapshot },
    dispose() { assert.fail('React must not dispose the native session') },
  }
  assert.equal(exports.useWindowSnapshot(store), store.snapshot)
  assert.equal(subscribed, 1)
  assert.equal(unsubscribed, 1)
})

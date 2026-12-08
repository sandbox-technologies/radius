import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'vite'

test('tab context readers retain no window runtime or product service dependency', async () => {
  const entry = fileURLToPath(new URL('../../src/renderer/features/tabs/context/tabs-context-state.ts', import.meta.url))
  const modules: string[] = []
  const imports: string[] = []
  await build({
    configFile: false, logLevel: 'silent',
    build: {
      lib: { entry, formats: ['es'] }, write: false, minify: false,
      rollupOptions: { external: ['react'] },
    },
    plugins: [{ name: 'assert-context-graph', generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type !== 'chunk') continue
        modules.push(...Object.keys(output.modules))
        imports.push(...output.imports)
      }
    } }],
  })
  // Inspect the emitted graph, not import spelling: even a transitive provider
  // import must fail. Type-only references to the public contract are erased.
  assert.deepEqual(modules.map(path => path.split('/').at(-1)), ['tabs-context-state.ts'])
  assert.deepEqual(imports, ['react'])
})

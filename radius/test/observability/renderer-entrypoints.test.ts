import test from 'node:test'
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'

const rendererRoot = join(import.meta.dirname, '../../src/renderer')

async function findMainEntrypoints(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true })
  const files: string[] = []

  for (const entry of entries) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      files.push(...await findMainEntrypoints(path))
      continue
    }
    if (entry.isFile() && entry.name === 'main.tsx') {
      files.push(path)
    }
  }

  return files.sort()
}

test('every Radius-owned renderer entrypoint initializes Sentry before rendering React', async () => {
  const entrypoints = await findMainEntrypoints(rendererRoot)
  assert.deepEqual(
    entrypoints.map((path) => relative(rendererRoot, path).replaceAll('\\', '/')),
    [
      'internal-pages/chat/main.tsx',
      'internal-pages/dialog-playground/main.tsx',
      'internal-pages/diffs/main.tsx',
      'internal-pages/file-viewer-lab/main.tsx',
      'internal-pages/files/main.tsx',
      'internal-pages/newtab/main.tsx',
      'internal-pages/project-settings/main.tsx',
      'internal-pages/terminal/main.tsx',
      'main.tsx',
    ],
  )

  for (const entrypoint of entrypoints) {
    const source = await readFile(entrypoint, 'utf8')
    const relativePath = relative(rendererRoot, entrypoint).replaceAll('\\', '/')
    if (relativePath === 'main.tsx') {
      assert.equal(
        source.match(/^import .+$/m)?.[0] ?? '',
        '',
        'host renderer main.tsx should log before loading the heavy app graph',
      )
      assert.ok(
        source.indexOf("startupDebug('renderer:module-start')") <
          source.indexOf("startupDebug('renderer:imports:start')"),
        'host renderer should emit a startup breadcrumb before dynamic imports',
      )
      assert.match(source, /import\('@renderer\/lib\/observability\/sentry-runtime'\)/)
      assert.ok(
        source.indexOf('initSentryRenderer()') < source.indexOf('createRoot(appElement)'),
        'host renderer must initialize Sentry before createRoot',
      )
      assert.match(
        source,
        /React\.createElement\(\s*SentryErrorBoundary,/,
        'host renderer must wrap its React root in the Radius Sentry boundary',
      )
      continue
    }

    const firstImport = source.match(/^import .+$/m)?.[0] ?? ''
    assert.equal(
      firstImport,
      "import { initSentryRenderer } from '@renderer/lib/observability/sentry-runtime'",
      `${relativePath} must import Sentry first`,
    )
    const initCall = relativePath === 'internal-pages/chat/main.tsx'
      ? 'initSentryRenderer({ deferReplay: true })' : 'initSentryRenderer()'
    assert.ok(
      source.indexOf(initCall) >= 0 && source.indexOf(initCall) < source.indexOf('createRoot('),
      `${relativePath} must initialize Sentry before createRoot`,
    )
    assert.match(
      source,
      /<SentryErrorBoundary boundaryName=/,
      `${relativePath} must wrap its React root in the Radius Sentry boundary`,
    )
  }
})

test('the renderer error boundary recovers after a development hot update', async () => {
  const source = await readFile(
    join(rendererRoot, 'lib/observability/SentryErrorBoundary.tsx'),
    'utf8',
  )

  assert.match(source, /fallback=\{Fallback\}/)
  assert.match(source, /hot\.on\('vite:afterUpdate', recoverAfterUpdate\)/)
  assert.match(source, /hot\.off\('vite:afterUpdate', recoverAfterUpdate\)/)
  assert.match(source, /window\.setTimeout\(resetError, 0\)/)
})

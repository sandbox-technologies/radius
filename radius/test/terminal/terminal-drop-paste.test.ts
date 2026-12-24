import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildDroppedPathsPasteText,
  buildDroppedFilesPasteText,
  getDroppedFilesFromDataTransfer,
  getNativeDroppedFilePaths,
  quotePathForShellPaste,
} from '../../src/renderer/features/terminal/terminal-drop-paste.ts'

function withPathResolver(
  resolve: (file: File) => string,
  run: () => void,
): void {
  const globals = globalThis as { window?: unknown }
  const previous = globals.window
  globals.window = { browserShell: { getPathForFile: resolve } }
  try {
    run()
  } finally {
    globals.window = previous
  }
}

function fakeFile(name: string): File {
  return { name } as File
}

test('quotePathForShellPaste leaves safe paths untouched', () => {
  assert.equal(quotePathForShellPaste('/Users/me/img.png'), '/Users/me/img.png')
  assert.equal(quotePathForShellPaste('~/Desktop/shot-2.png'), '~/Desktop/shot-2.png')
})

test('quotePathForShellPaste single-quotes paths with spaces and specials', () => {
  assert.equal(
    quotePathForShellPaste('/Users/me/My Shots/img (1).png'),
    "'/Users/me/My Shots/img (1).png'",
  )
  assert.equal(quotePathForShellPaste('/tmp/$HOME.png'), "'/tmp/$HOME.png'")
  assert.equal(quotePathForShellPaste('/tmp/skärmbild.png'), "'/tmp/skärmbild.png'")
})

test('quotePathForShellPaste escapes embedded single quotes', () => {
  assert.equal(
    quotePathForShellPaste("/tmp/it's here.png"),
    "'/tmp/it'\\''s here.png'",
  )
})

test('buildDroppedFilesPasteText joins quoted paths with trailing space', () => {
  withPathResolver((file) => `/drop/${file.name}`, () => {
    assert.equal(
      buildDroppedFilesPasteText([fakeFile('a.png'), fakeFile('b 2.png')]),
      "/drop/a.png '/drop/b 2.png' ",
    )
  })
})

test('buildDroppedPathsPasteText quotes and de-duplicates trusted native paths', () => {
  assert.equal(
    buildDroppedPathsPasteText(['/tmp/a.png', '/tmp/My Shot.png', '/tmp/a.png']),
    "/tmp/a.png '/tmp/My Shot.png' ",
  )
})

test('terminal drop reads trusted native paths from the Radius drag payload', () => {
  const dataTransfer = {
    getData: (type: string) => type === 'application/x-radius-native-file-paths'
      ? JSON.stringify(['/tmp/shot.png'])
      : '',
  } as unknown as DataTransfer
  assert.deepEqual(getNativeDroppedFilePaths(dataTransfer), ['/tmp/shot.png'])
})

test('terminal drop prefers the app-neutral native path type and falls back to the Radius one', () => {
  const payloads: Record<string, string> = {
    'application/x-electron-native-file-paths': JSON.stringify(['/tmp/new.png']),
    'application/x-radius-native-file-paths': JSON.stringify(['/tmp/old.png']),
  }
  const dataTransfer = { getData: (type: string) => payloads[type] ?? '' } as unknown as DataTransfer
  assert.deepEqual(getNativeDroppedFilePaths(dataTransfer), ['/tmp/new.png'])

  payloads['application/x-electron-native-file-paths'] = 'not json'
  assert.deepEqual(getNativeDroppedFilePaths(dataTransfer), ['/tmp/old.png'])

  const empty = { getData: () => '' } as unknown as DataTransfer
  assert.deepEqual(getNativeDroppedFilePaths(empty), [])
})

test('buildDroppedFilesPasteText skips files without a filesystem path', () => {
  withPathResolver((file) => (file.name === 'real.png' ? '/drop/real.png' : ''), () => {
    assert.equal(
      buildDroppedFilesPasteText([fakeFile('web-image'), fakeFile('real.png')]),
      '/drop/real.png ',
    )
    assert.equal(buildDroppedFilesPasteText([fakeFile('web-image')]), null)
  })
})

test('buildDroppedFilesPasteText returns null without preload helper', () => {
  const globals = globalThis as { window?: unknown }
  const previous = globals.window
  globals.window = { browserShell: {} }
  try {
    assert.equal(buildDroppedFilesPasteText([fakeFile('a.png')]), null)
  } finally {
    globals.window = previous
  }
})

test('terminal drop extracts macOS screenshot files exposed only through data transfer items', () => {
  const screenshot = fakeFile('Screenshot 2026-07-25 at 12.34.56.png')
  const dataTransfer = {
    files: [],
    items: [{ kind: 'file', getAsFile: () => screenshot }],
  } as unknown as DataTransfer

  assert.deepEqual(getDroppedFilesFromDataTransfer(dataTransfer), [screenshot])
})

test('terminal drop de-duplicates the same file exposed through files and items', () => {
  const screenshot = fakeFile('Screenshot.png')
  const dataTransfer = {
    files: [screenshot],
    items: [{ kind: 'file', getAsFile: () => screenshot }],
  } as unknown as DataTransfer

  assert.deepEqual(getDroppedFilesFromDataTransfer(dataTransfer), [screenshot])
})

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import ts from 'typescript'
import type { ExternalProtocolDialogRequest } from '../../src/shared/navigation/contracts'

type DialogOptions = { title: string; message: string; buttons: string[]; checkboxLabel: string }

function loadDialog(getApplicationNameForProtocol: (url: string) => string) {
  const path = resolve(import.meta.dirname, '../../src/main/features/navigation/external-protocol-dialog.ts')
  const output = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const shown: DialogOptions[] = []
  const dependencies: Record<string, unknown> = {
    electron: { app: { getApplicationNameForProtocol }, BrowserWindow: {}, ipcMain: { handle() {} } },
    '@main/features/dialogs/native-browser-dialog': {
      async showBrowserMessageBox(_parent: unknown, options: DialogOptions) {
        shown.push(options)
        return { response: 0, checkboxChecked: false }
      },
    },
    '@shared/navigation/contracts': { EXTERNAL_PROTOCOL_DIALOG_SHOW_CHANNEL: 'test' },
  }
  const module = { exports: {} as typeof import('../../src/main/features/navigation/external-protocol-dialog') }
  runInNewContext(output, { module, exports: module.exports, URL, console: { warn() {} },
    require(id: string) {
      if (Object.hasOwn(dependencies, id)) return dependencies[id]
      throw new Error(`Unexpected import: ${id}`)
    },
  }, { filename: path })
  return { showExternalProtocolDialog: module.exports.showExternalProtocolDialog, shown }
}

const request = (scheme: string): ExternalProtocolDialogRequest => ({
  scheme, url: `${scheme}:example`, origin: 'https://example.invalid', initiatingOrigin: 'https://example.invalid',
} as ExternalProtocolDialogRequest)

async function dialogFor(scheme: string, osName: (url: string) => string) {
  const { showExternalProtocolDialog, shown } = loadDialog(osName)
  await showExternalProtocolDialog({} as Electron.BrowserWindow, request(scheme))
  assert.equal(shown.length, 1, 'a dialog is shown')
  return shown[0]
}

test('the dialog names the app the OS reports for the link', async () => {
  const urls: string[] = []
  const dialog = await dialogFor('mailto', url => { urls.push(url); return 'Mail' })
  assert.deepEqual(urls, ['mailto:example'])
  assert.equal(dialog.title, 'Open Mail?')
  assert.equal(dialog.message, 'Open Mail?')
  assert.deepEqual([...dialog.buttons], ['Cancel', 'Open Mail'])
  assert.equal(dialog.checkboxLabel, 'Always allow example.invalid to open mailto links in the associated app')
})

test('a trailing .app is dropped from the OS name', async () => {
  assert.equal((await dialogFor('vscode', () => 'Visual Studio Code.app')).title, 'Open Visual Studio Code?')
})

test('with no registered app, known names and title-casing are used', async () => {
  assert.equal((await dialogFor('slack', () => '')).title, 'Open Slack?')
  assert.equal((await dialogFor('my-app', () => '  ')).title, 'Open My App?')
})

test('an OS lookup that throws still shows the dialog with the fallback name', async () => {
  const dialog = await dialogFor('zoommtg', () => { throw new Error('lookup failed') })
  assert.equal(dialog.title, 'Open Zoom?')
})

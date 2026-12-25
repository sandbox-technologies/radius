import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

import * as i18n from '../../src/shared/i18n'
import * as chatHistoryMenuGroups from '../../src/main/lib/chat/chat-history-menu-groups'
import { getNativeUpdatePresentation } from '../../src/shared/updates/native-update-presentation'

type Item = { label?: string; submenu?: NativeMenu }
type NativeMenu = { items: Item[] }
type Template = Array<{ label?: string; submenu?: Template }>

const build = (template: Template): NativeMenu => ({
  items: template.map((item) => ({ ...item, submenu: item.submenu ? build(item.submenu) : undefined })),
})

function historyMenuLabels(entries: Array<{ label: string; projectLabel?: string }>): string[] {
  let applicationMenu: NativeMenu = { items: [] }
  const source = readFileSync(new URL('../../src/main/lib/application-menu.ts', import.meta.url), 'utf8')
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const exports = {} as { installApplicationMenu(deps: object): void }
  vm.runInNewContext(code, { exports, process: { platform: 'darwin', env: {} }, require: (name: string) => {
    if (name === 'electron') {
      return {
        app: { getName: () => 'Radius', dock: { setMenu: () => {} } },
        Menu: {
          buildFromTemplate: build,
          setApplicationMenu: (menu: NativeMenu) => { applicationMenu = menu },
          getApplicationMenu: () => applicationMenu,
        },
      }
    }
    if (name.endsWith('/keybindings-store')) return { getEffectiveShortcutEntries: () => [] }
    if (name.endsWith('/chat-history-menu-groups')) return chatHistoryMenuGroups
    if (name === '@shared/i18n') return i18n
    if (name.endsWith('/native-update-presentation')) return { getNativeUpdatePresentation }
    return {}
  } })
  const now = Date.now()
  exports.installApplicationMenu({
    getFocusedProfileId: () => 'work',
    isDefaultBrowser: () => true,
    listProfiles: () => [{ id: 'work', name: 'Work' }],
    getUpdateState: () => ({ status: 'idle', updateChecksEnabled: true, channel: 'nightly', requestedChannel: 'nightly' }),
    listRecentChats: () => entries.map((entry, index) => ({
      conversationId: `chat-${index}`,
      createdAt: now,
      updatedAt: now,
      ...entry,
    })),
    openRecentChat: () => {},
  })
  const history = applicationMenu.items.find((item) => item.label === 'History')
  assert.ok(history?.submenu, 'History menu')
  return history.submenu.items.flatMap((item) => (item.label ? [item.label] : []))
}

function hasLoneSurrogate(value: string): boolean {
  return /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value)
}

test('History menu truncates long chat titles without splitting an emoji', () => {
  const title = `${'a'.repeat(66)}🎉 launch checklist`
  const labels = historyMenuLabels([{ label: title }])
  const label = labels.find((value) => value.startsWith('aaa'))
  assert.ok(label, 'chat title item')
  assert.equal(label, `${'a'.repeat(66)}🎉...`)
  assert.equal(hasLoneSurrogate(label), false)
})

test('History menu truncates long project labels without splitting an emoji', () => {
  const labels = historyMenuLabels([{ label: 'Short title', projectLabel: `${'p'.repeat(66)}👩‍💻 workspace` }])
  const label = labels.find((value) => value.startsWith('Short title'))
  assert.ok(label, 'chat title item')
  assert.equal(label, `Short title (${'p'.repeat(66)}👩‍💻...)`)
  assert.equal(hasLoneSurrogate(label), false)
})

test('History menu keeps short chat titles unchanged', () => {
  const labels = historyMenuLabels([{ label: 'Plan the release 🚀' }])
  assert.ok(labels.includes('Plan the release 🚀'))
})

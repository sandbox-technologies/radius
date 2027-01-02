import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { buildNativeShellUiStrings } from '../../src/main/features/native-shell/native-shell-ui-strings'
import { permissionOptionsForRuntimeProvider } from '../../src/renderer/features/chat/runtime/permission-options'
import { en, syncRadiusLanguage, t, zhCN } from '../../src/shared/i18n'
import { NATIVE_BROWSER_SHELL_PROTOCOL_VERSION } from '../../src/shared/native-shell/contracts'
import { sanitizeNativeBrowserShellState } from '../../src/shared/native-shell/sanitize'

function collectLeafEntries(
  record: Record<string, unknown>,
  prefix = '',
): Array<[string, string]> {
  const entries: Array<[string, string]> = []
  for (const [key, value] of Object.entries(record)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      entries.push(...collectLeafEntries(value as Record<string, unknown>, path))
    } else if (typeof value === 'string') {
      entries.push([path, value])
    }
  }
  return entries
}

function getNestedString(record: Record<string, unknown>, dottedPath: string): string | undefined {
  let cursor: unknown = record
  for (const segment of dottedPath.split('.')) {
    if (!cursor || typeof cursor !== 'object') return undefined
    cursor = (cursor as Record<string, unknown>)[segment]
  }
  return typeof cursor === 'string' ? cursor : undefined
}

function extractPlaceholders(value: string): string[] {
  return [...value.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]).sort()
}

test('sidebar.* and chat.* catalogs maintain full en/zh-CN key and placeholder parity', () => {
  const sections = ['sidebar', 'chat'] as const
  for (const section of sections) {
    const enEntries = collectLeafEntries(en[section] as unknown as Record<string, unknown>, section)
    const zhEntries = collectLeafEntries(
      (zhCN[section] ?? {}) as unknown as Record<string, unknown>,
      section,
    )

    assert.ok(enEntries.length > 0, `expected non-empty ${section} catalog`)
    assert.deepEqual(
      zhEntries.map(([key]) => key).sort(),
      enEntries.map(([key]) => key).sort(),
      `en and zh-CN keys must match for ${section}.*`,
    )

    for (const [key, enValue] of enEntries) {
      const zhValue = getNestedString(zhCN as unknown as Record<string, unknown>, key)
      assert.ok(zhValue && zhValue.trim().length > 0, `missing zh-CN value for ${key}`)
      assert.deepEqual(
        extractPlaceholders(zhValue),
        extractPlaceholders(enValue),
        `placeholder mismatch for ${key}`,
      )
    }
  }
})

test('sidebar.* catalog matches every RadiusNativeShellStrings key referenced in Swift', () => {
  const swiftDir = join(
    process.cwd(),
    'native/macos-native-browser-shell/src/swift/Sources/RadiusNativeTabs',
  )
  const referencedKeys = new Set<string>()
  const keyPattern = /(?:RadiusNativeShellStrings\.)?text\(\s*"([^"]+)"/g

  for (const fileName of readdirSync(swiftDir)) {
    if (!fileName.endsWith('.swift')) continue
    const source = readFileSync(join(swiftDir, fileName), 'utf8')
    const pattern = fileName === 'RadiusNativeShellStrings.swift'
      ? keyPattern
      : /RadiusNativeShellStrings\.text\(\s*"([^"]+)"/g
    for (const match of source.matchAll(pattern)) {
      referencedKeys.add(match[1])
    }
  }

  // displayTabTitle in RadiusNativeShellStrings.swift reads newTab and newChat directly.
  const catalogKeys = new Set(Object.keys(en.sidebar))
  for (const key of referencedKeys) {
    assert.ok(catalogKeys.has(key), `Swift references unknown sidebar key "${key}"`)
  }
  for (const key of catalogKeys) {
    assert.ok(
      referencedKeys.has(key),
      `sidebar.${key} is unused in RadiusNativeTabs Swift sources`,
    )
  }
})

test('buildNativeShellUiStrings resolves localized native sidebar strings and restores English', (context) => {
  context.after(() => {
    syncRadiusLanguage('en')
  })

  syncRadiusLanguage('en')
  const english = buildNativeShellUiStrings()
  assert.equal(english.projects, 'Projects')
  assert.equal(english.addProjectEmpty, 'Add a project')
  assert.equal(english.tabs, 'Tabs')
  assert.equal(english.clear, 'Clear')
  assert.equal(english.newTab, 'New Tab')
  assert.equal(english.newChat, 'New Chat')

  syncRadiusLanguage('zh-CN')
  const chinese = buildNativeShellUiStrings()
  assert.equal(chinese.projects, '项目')
  assert.equal(chinese.addProjectEmpty, '添加项目')
  assert.equal(chinese.tabs, '标签页')
  assert.equal(chinese.clear, '清空')
  assert.equal(chinese.newTab, '新建标签页')
  assert.equal(chinese.newChat, '新对话')
  assert.equal(chinese.searchOrEnterUrl, '搜索或输入网址')
})

test('sanitizeNativeBrowserShellState preserves valid uiStrings and drops malformed entries', () => {
  const state = sanitizeNativeBrowserShellState({
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    revision: 1,
    nativeRevision: 1,
    nativeLayoutRevision: 1,
    shellId: 'shell-test',
    profileName: 'Default',
    accentColor: '#7c5cff',
    dark: false,
    sidebarCollapsed: false,
    activeTabId: null,
    sidebarWidth: 220,
    sidebarMinimumWidth: 180,
    contentFullscreen: false,
    contentFullscreenWebContentsId: null,
    browserContentHidden: false,
    singlePaneLayout: {
      layoutRevision: 1,
      enabled: false,
      targetWebContentsId: null,
      bookmarksVisible: false,
      extensionToolbarVisible: false,
      terminalActionVisible: false,
      terminalActionEnabled: false,
      diffActionVisible: false,
      diffActionEnabled: false,
      pwaInstallActionVisible: false,
      pwaInstallActionEnabled: false,
      pwaInstallAppName: null,
      bookmarkActionVisible: false,
      bookmarkActionEnabled: false,
      bookmarkActionBookmarked: false,
      permissionPromptHost: null,
      permissionPromptId: null,
      permissionPromptKind: null,
      siteMenuVisible: false,
      siteActionEnabled: false,
      siteActionMenuOpen: false,
      siteActionPrivateBrowsing: false,
    },
    splitPaneToolbars: [],
    addressBarPresentation: {
      tabId: null,
      url: '',
      displayTitle: null,
      displaySubtitle: null,
      displayPathLabel: null,
      displayPathLabelTrailingSlash: false,
      loading: false,
      loadProgress: 1,
      zoomPercent: null,
      zoomSequence: null,
      zoomCommand: null,
      zoomOccurredAtMs: null,
    },
    nativeSplitControlEnabled: false,
    projectsCollapsed: false,
    downloadsPresentation: {
      visible: false,
      showProgress: false,
      progress: 0,
      progressCompletionMs: 0,
      shimmering: false,
    },
    updatePresentation: {
      visible: false,
      busy: false,
      label: 'Update',
      tooltip: '',
    },
    bookmarkBar: {
      revision: 0,
      visibility: 'newtab',
      items: [],
    },
    uiStrings: {
      projects: '项目',
      '': 'dropped-empty-key',
      invalidValue: 123 as unknown as string,
    },
    tabs: [],
    tabGroups: [],
    tabSections: [],
    splitLayout: { slots: [], activeSlotId: null, focusedCellId: null },
  })

  assert.deepEqual(state?.uiStrings, { projects: '项目' })
})

test('permissionOptionsForRuntimeProvider and chat catalog localize cleanly in zh-CN', (context) => {
  context.after(() => {
    syncRadiusLanguage('en')
  })

  syncRadiusLanguage('zh-CN')
  const defaultOptions = permissionOptionsForRuntimeProvider('codex')
  assert.equal(defaultOptions.find((option) => option.id === 'bypass')?.label, '完全访问')
  assert.equal(defaultOptions.find((option) => option.id === 'ask')?.shortLabel, '询问')

  const antigravityOptions = permissionOptionsForRuntimeProvider('antigravity')
  assert.equal(antigravityOptions.find((option) => option.id === 'default')?.label, '受控模式')
  assert.equal(t('chat.greetingEmpty'), '有什么可以帮你的？')
  assert.equal(t('chat.placeholder'), '输入想法，@ 引用上下文，/ 调用技能…')
})

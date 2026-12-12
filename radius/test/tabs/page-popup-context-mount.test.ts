import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import ts from 'typescript'
import type { TabsContextProps } from '../../src/renderer/features/tabs/context/tabs-context'
import * as tabsContextState from '../../src/renderer/features/tabs/context/tabs-context-state'
import type { UseBrowserTabRuntimeOptions } from '../../src/renderer/features/tabs/hooks/use-browser-tab-runtime'

// Execute the complete production module with real React. Mock the external
// runtime boundary, not the provider or its imports: an unbound service name
// must crash this mount just as it crashed the standalone OAuth popup.
const compiled = ts.transpileModule(readFileSync(new URL(
  '../../src/renderer/features/tabs/context/tabs-context.tsx', import.meta.url,
), 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.React, esModuleInterop: true,
  },
}).outputText

function store<T>(initial: T) {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => value,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set: (next: T) => { value = next; for (const listener of listeners) listener() },
    listeners,
  }
}

for (const closeWindowOnLastTab of [true, false]) {
  test((closeWindowOnLastTab ? 'page-popup' : 'PWA/browser') + ' context mounts, projects its existing target and cleans up', async () => {
    const dom = new JSDOM('<!doctype html><div id="root"></div>')
    const globals = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    const previous = {
      window: globalThis.window, document: globalThis.document,
      act: globals.IS_REACT_ACT_ENVIRONMENT,
    }
    Object.assign(dom.window, { browserShell: { isTestBridgeEnabled: false } })
    const highlighted = store<number | null>(null)
    const preview = store<number | null>(null)
    const chat = store({ projectsById: {} })
    const runtimeOptions: UseBrowserTabRuntimeOptions[] = []
    const shortcuts = new Map<string, () => void>()
    const terminalActions: string[] = []
    let terminalHandlesShortcut = false
    const target = { id: 41, url: 'https://accounts.example.test/authorize', isDestroyed: false }
    const tab = {
      tabId: target.id, url: target.url, title: 'Sign in', active: true,
      favicons: [], mediaCapture: {},
    }
    const leaf = { kind: 'leaf', id: 'popup-cell', tabId: target.id }
    const slot = { slotId: 'popup', root: leaf, active: true, split: false, leaves: [leaf] }
    const closeCalls: number[] = []
    let canReopen = false
    const runtime = {
      hasRecentlyClosedEntry: async () => canReopen,
      browser: { ready: true, tabs: [tab], currentUrl: target.url, title: tab.title },
      activeBrowserTab: tab, activeTabId: target.id, activeCellId: leaf.id,
      activeWebContents: target, tabSlots: [slot], tabGroups: [], tabGroupSections: [],
      splitLayout: { slots: [{ id: 'popup', root: leaf }], activeSlotId: 'popup', focusedCellId: leaf.id },
      getWebContentsById: (id: number) => id === target.id ? target : null,
      closeTab: async (id: number) => { closeCalls.push(id); return true },
      closeActiveTab: async () => { closeCalls.push(target.id) },
      addTab: () => { throw new Error('Mount must not create a replacement login tab') },
    }
    const modules: Record<string, unknown> = {
      react: React,
      './tabs-context-state': tabsContextState,
      '@renderer/browser-runtime/window-session': { isMainOwnedWindow: () => false },
      '@renderer/features/tabs/hooks/use-browser-tab-runtime': {
        useBrowserTabRuntime: (options: UseBrowserTabRuntimeOptions) => {
          runtimeOptions.push(options)
          return { currentProfile: { id: 'test-profile' }, runtime }
        },
      },
      '@renderer/features/native-shell/renderer-tab-preview-store': { rendererTabPreviewStore: preview },
      '@renderer/features/tabs/runtime/renderer-tab-content-runtime-service': {
        rendererTabContentRuntimeService: {
          getTabSwitcherHighlightedTabId: highlighted.getSnapshot,
          subscribeTabSwitcherHighlightedTabId: highlighted.subscribe,
          runFocusedContentTerminalShortcut: (action: string) => {
            terminalActions.push(action)
            return terminalHandlesShortcut
          },
        },
      },
      '@renderer/features/chat/host/renderer-chat-host-store': { rendererChatHostStore: chat },
      '@renderer/features/chat/host/renderer-chat-conversation-service': { rendererChatConversationService: {} },
      '@renderer/features/tabs/runtime/renderer-chat-tab-routing-service': { rendererChatTabRoutingService: {} },
      '@renderer/features/tabs/runtime/renderer-chat-link-navigation-service': { rendererChatLinkNavigationService: {} },
      '@renderer/features/tabs/runtime/renderer-project-command-service': { rendererProjectCommandService: {} },
      '@renderer/features/tabs/runtime/renderer-tab-product-service': { rendererTabProductService: {} },
      '@renderer/features/tabs/runtime/project-tab-binding-service': { rendererProjectTabBindingService: {} },
      '@renderer/features/tabs/runtime/renderer-chat-browser-state-service': {
        browserViewContextFromTabSlots: () => null,
      },
      '@renderer/features/bookmarks/hooks/use-bookmark-state': { useBookmarkState: () => ({}) },
      '@renderer/features/tabs/hooks/use-worktree-dialogs': { useWorktreeDialogs: () => ({}) },
      '@renderer/features/tabs/hooks/use-browser-shell-benchmark-bridge': { useBrowserShellBenchmarkBridge: () => {} },
      '@renderer/lib/shortcuts/use-browser-shortcut': {
        useBrowserShortcut: (id: string, callback: () => void) => {
          React.useEffect(() => {
            shortcuts.set(id, callback)
            return () => { shortcuts.delete(id) }
          }, [id, callback])
        },
      },
      '@renderer/features/navigation/services/renderer-omnibox-focused-session-service': {},
      '@renderer/features/navigation/services/renderer-page-zoom-command-service': {},
      '@renderer/features/terminal/terminal-shortcut-scope': { runFocusedTerminalShortcut: () => false },
      '@renderer/features/terminal/open-terminal-split-down': {},
      '@renderer/features/chat/open-page-chat-split': {},
      '@renderer/features/tabs/internal-pages/newtab-events': {},
      '@renderer/features/tabs/lib/pinned-tab-close-shortcut': { resolvePinnedTabCloseShortcutTarget: () => undefined },
      '@renderer/features/tabs/lib/benchmark-diagnostics': {
        recordBenchmarkEvent: () => {}, recordBenchmarkDuration: () => {},
      },
      '@renderer/features/tabs/lib/workspace-tab-descriptor': {},
      '@renderer/features/tabs/groups/tab-groups': {},
      '@renderer/features/tabs/lib/sidebar-sections': {},
      '@shared/chat/chat-url': {},
      '@shared/internal-pages/urls': { NEWTAB_URL: 'radius://newtab/' },
    }
    const exported: {
      TabsContextProvider?: React.ComponentType<React.PropsWithChildren<UseBrowserTabRuntimeOptions>>
      useTabs?: () => TabsContextProps
    } = {}
    runInNewContext(compiled, {
      exports: exported, window: dom.window,
      require: (name: string) => {
        assert.ok(Object.hasOwn(modules, name), 'Unmocked boundary: ' + name)
        return modules[name]
      },
    }, { filename: 'tabs-context.tsx' })
    const Provider = exported.TabsContextProvider!
    assert.equal(exported.useTabs, tabsContextState.useTabs, 'legacy export and lightweight reader share context identity')
    let context: TabsContextProps | null = null
    let sidebar: tabsContextState.TabsBarContextProps | null = null
    function PopupPage() {
      context = exported.useTabs!()
      // Internal-page consumers use the lightweight path while older host
      // consumers use the provider's re-exports. Both must see the same tree.
      assert.equal(tabsContextState.useTabs(), context)
      sidebar = tabsContextState.useTabsBar()
      assert.equal(sidebar.activeTabId, context.activeTabId)
      assert.equal(tabsContextState.useTabsFrame().activeTabId, context.activeTabId)
      assert.equal(typeof tabsContextState.useTabsFrameActions().openChatLink, 'function')
      assert.equal(tabsContextState.useActiveBrowserViewContext(), null)
      return React.createElement('main', { 'data-tab-id': context.activeTabId ?? undefined },
        context.activeTab?.title, ':', context.tabSwitcherHighlightedTabId ?? 'none')
    }
    const container = dom.window.document.getElementById('root')!
    Object.assign(globalThis, {
      window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true,
    })
    const root = createRoot(container)
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        await act(async () => root.render(React.createElement(Provider,
          { closeWindowOnLastTab, initialUrl: 'about:blank' }, React.createElement(PopupPage))))
        assert.equal(container.textContent, 'Sign in:none')
        assert.equal(container.querySelector('main')?.dataset.tabId, '41')
        assert.equal(context!.activeWebContents, target)
        assert.equal(context!.getWebContentsById(41), target)
        assert.equal(highlighted.listeners.size, 1)
        await act(async () => highlighted.set(41))
        assert.equal(container.textContent, 'Sign in:41')
        await act(async () => highlighted.set(null))
        assert.equal(container.textContent, 'Sign in:none')
        assert.equal(runtimeOptions.at(-1)?.closeWindowOnLastTab, closeWindowOnLastTab)
        assert.equal(runtimeOptions.at(-1)?.initialUrl, 'about:blank')
        // The sidebar must query live history each time its context menu opens.
        canReopen = false
        assert.equal(await sidebar!.hasRecentlyClosedEntry(), false)
        canReopen = true
        assert.equal(await sidebar!.hasRecentlyClosedEntry(), true)
        assert.equal(await context!.removeTab(41), true)
        assert.ok(shortcuts.has('tabs.close'))
        await act(async () => { shortcuts.get('tabs.close')!() })
        terminalHandlesShortcut = true
        await act(async () => { shortcuts.get('tabs.new')!() })
        terminalHandlesShortcut = false
        await act(async () => root.render(null))
        for (const state of [highlighted, preview, chat]) assert.equal(state.listeners.size, 0)
        assert.equal(shortcuts.size, 0)
      }
      assert.deepEqual(closeCalls, [41, 41, 41, 41, 41, 41])
      assert.deepEqual(terminalActions, ['close-tab', 'new-tab', 'close-tab', 'new-tab', 'close-tab', 'new-tab'])
    } finally {
      await act(async () => root.unmount())
      Object.assign(globalThis, {
        window: previous.window, document: previous.document, IS_REACT_ACT_ENVIRONMENT: previous.act,
      })
      dom.window.close()
    }
  })
}

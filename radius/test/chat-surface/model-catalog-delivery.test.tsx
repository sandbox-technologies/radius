// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { RendererNewtabSnapshotService, type RendererNewtabSnapshotDependencies } from '../../src/renderer/features/tabs/runtime/renderer-newtab-snapshot-service'
import { dispatchNewtabReady, subscribeToNewtabReady } from '../../src/renderer/features/tabs/internal-pages/newtab-events'
import type { NativeBrowserShellTabsSourceSnapshot } from '../../src/renderer/features/native-shell/native-browser-shell-tabs-source'
import type { SettingsPreferencesSnapshot } from '../../src/renderer/features/settings/state/settings-preferences-store'
import type { NewtabHostWebContents } from '../../src/renderer/features/tabs/internal-pages/newtab-host-bridge-helpers'

function stateSource<T>(initial: T) {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => value,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    publish(next: T) { value = next; for (const listener of listeners) listener() },
  }
}

function fixture(hydrated = true) {
  const active = { id: 10, isDestroyed: false, url: 'radius://chat/' } as NewtabHostWebContents
  const background = { id: 20, isDestroyed: false, url: 'radius://chat/' } as NewtabHostWebContents
  const source = stateSource({
    activeTabId: active.id,
    tabs: [{ tabId: active.id, active: true }, { tabId: background.id, active: false }],
    tabGroups: [],
    getWebContentsById: (id: number) => id === active.id ? active : id === background.id ? background : null,
  } as unknown as NativeBrowserShellTabsSourceSnapshot)
  const settings = stateSource<SettingsPreferencesSnapshot>({
    preferences: {}, piRuntimeModelOverrides: {}, agentHarnessRuntimeCatalogs: {}, agentHarnessModelCatalogs: {},
    declaredChatDefaults: null, revision: 1, hydrated,
  })
  const pushGlobal = vi.fn()
  const pushTab = vi.fn()
  const service = new RendererNewtabSnapshotService({
    available: () => true,
    agentAuth: stateSource({ statuses: null, hydrated: true, revision: 1 }),
    archivedProjects: stateSource([]), recentProjects: stateSource([]),
    tabExtras: stateSource({ 10: { projectPath: '/first' }, 20: { projectPath: '/second' } }),
    skills: stateSource({ status: 'ready', skills: [] }), settings, encodeGroupId: (id) => id,
    resolveInitialRuntimeSelection: () => ({ provider: 'pi', model: 'test',
      intelligenceLevel: 'high', speed: 'standard', agentExecutionMode: 'project' }),
    postGlobal: pushGlobal, postTab: pushTab, subscribeReady: subscribeToNewtabReady,
    timers: { setTimeout: (callback, delay) => window.setTimeout(callback, delay), clearTimeout: (id) => window.clearTimeout(id as number) },
  } satisfies RendererNewtabSnapshotDependencies)
  const owner = {}
  service.bind(owner, source)
  return { active, background, source, settings, pushGlobal, pushTab, dispose: () => service.release(owner) }
}

it('delivers cached catalogs on reload and retries current catalogs for active and background pages without React', () => {
  vi.useFakeTimers()
  const f = fixture()
  try {
    f.pushGlobal.mockClear()
    dispatchNewtabReady({ browserTabId: f.active.id })
    expect(f.pushGlobal).toHaveBeenCalledWith(f.active, expect.anything())
    const fresh = { ...f.settings.getSnapshot(), declaredChatDefaults: { model: 'fresh-model' } }
    f.settings.publish(fresh)
    f.pushGlobal.mockClear()
    vi.advanceTimersByTime(1500)
    expect(f.pushGlobal).toHaveBeenCalled()
    const activePayload = f.pushGlobal.mock.calls.at(-1)?.[1]
    expect(f.pushGlobal.mock.calls.every(([, payload]) => payload === activePayload)).toBe(true)

    dispatchNewtabReady({ browserTabId: f.background.id })
    expect(f.pushGlobal).toHaveBeenLastCalledWith(f.background, activePayload)
    f.settings.publish({ ...fresh, agentHarnessRuntimeCatalogs: {} })
    const latest = f.pushGlobal.mock.calls.at(-1)?.[1]
    expect(latest).not.toBe(activePayload)
    f.pushGlobal.mockClear()
    vi.advanceTimersByTime(1500)
    expect(f.pushGlobal).toHaveBeenCalled()
    expect(f.pushGlobal.mock.calls.every(([wc, payload]) => wc === f.background && payload === latest)).toBe(true)
  } finally { f.dispose(); vi.useRealTimers() }
})

it('never retries a newly active attachment snapshot into the previous tab', () => {
  vi.useFakeTimers()
  const f = fixture()
  try {
    dispatchNewtabReady({ browserTabId: f.active.id })
    f.source.publish({ ...f.source.getSnapshot(), activeTabId: f.background.id })
    f.pushTab.mockClear()
    vi.advanceTimersByTime(1500)
    expect(f.pushTab).toHaveBeenCalled()
    expect(f.pushTab.mock.calls.every(([wc, snapshot]) => wc === f.background && snapshot.projectAttachment.projectPath === '/second')).toBe(true)
  } finally { f.dispose(); vi.useRealTimers() }
})

it('waits for settings hydration and releases ready targets when their tabs close', () => {
  vi.useFakeTimers()
  const f = fixture(false)
  try {
    dispatchNewtabReady({ browserTabId: f.background.id })
    vi.advanceTimersByTime(1500)
    expect(f.pushGlobal).not.toHaveBeenCalled()
    f.settings.publish({ ...f.settings.getSnapshot(), hydrated: true })
    expect(f.pushGlobal.mock.calls.map(([target]) => target.id).sort()).toEqual([10, 20])
    dispatchNewtabReady({ browserTabId: f.background.id })
    f.source.publish({ ...f.source.getSnapshot(), tabs: f.source.getSnapshot().tabs.filter(tab => tab.tabId === 10) })
    f.pushGlobal.mockClear()
    vi.advanceTimersByTime(1500)
    expect(f.pushGlobal.mock.calls.every(([target]) => target.id !== 20)).toBe(true)
  } finally { f.dispose(); vi.useRealTimers() }
})

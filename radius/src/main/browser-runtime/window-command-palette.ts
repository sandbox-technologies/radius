import { activeSlotPanes, adjacentSplitPane } from '@shared/tabs/adjacent-split-pane'
import { nativeProductGroups, newGroupedChatCommand } from './tab-creation-policy'
import type { BrowserWindowCommand, BrowserWindowModel } from '@inspector/browser-runtime'
import type { OmnibarOverlaySuggestion as Row } from '@shared/omnibar-overlay/contracts'
import type { OmniboxSubactions } from '@shared/navigation/omnibox/subactions'
import { getBrowserTabChromeTitle } from '@shared/tabs/browser-tab-title'
import { isChatComposerSurfaceUrl } from '@shared/tabs/chat-composer-surface'

export interface PaletteSpaces {
  list(): { id: string; name: string; active: boolean }[]
  select(id: string): Promise<void>
  rename(id: string, name: string): void
  create(): void
}

function page(url?: string) {
  if (!url || !/^https?:\/\//i.test(url)) return
  try { return new URL(url) } catch { return }
}

function context(model: BrowserWindowModel) {
  const active = model.states.find(t => t.id === model.activeTabId)
  const panes = activeSlotPanes(model.layout)
  const pane = panes.find(p => p.tabId === active?.id && p.id === model.layout.focusedCellId)
  const groups = nativeProductGroups(model)
  const protectedGroup = groups.some(g => (g.managed || g.kind === 'agent') &&
    g.tabIds.some(id => id === active?.id || panes.some(p => p.tabId === id)))
  const movable = active && !protectedGroup
  const destinations = movable ? groups.filter(g => !g.managed && g.kind !== 'agent' &&
    !g.tabIds.includes(active.id) && g.tabIds.length > 0) : []
  const url = page(active?.url)
  return { active, url, hostName: url?.hostname.replace(/^www\./, ''), movable, destinations, groups,
    pane: panes.length > 1 ? pane : undefined,
    previous: adjacentSplitPane(panes, model.activeTabId, -1), next: adjacentSplitPane(panes, model.activeTabId, 1) }
}

function filterDestinations(rows: Row[], query: string) {
  const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
  const q = fold(query)
  return rows.filter(r => fold(r.title).includes(q)).sort((a, b) =>
    Number(fold(b.title).startsWith(q)) - Number(fold(a.title).startsWith(q)))
}

const groups = [
  ['', ['palette.change-space', 'palette.rename-space', 'palette.rename-tab', 'palette.new-space',
    'tabs.new', 'chat.new', 'palette.new-group', 'terminal.new', 'files.picker', 'palette.new-window', 'tabs.search', 'palette.search-web',
    'tabs.previous', 'tabs.next', 'palette.mute', 'palette.unmute', 'palette.close-pane', 'tabs.close', 'palette.close-others',
    'palette.previous-space', 'palette.next-space', 'tabs.reopen-closed']],
  ['Tab', ['palette.pin', 'palette.unpin', 'palette.move-group', 'palette.copy-link', 'chat.focus-composer']],
  ['Pane', ['palette.previous-pane', 'palette.next-pane', 'tabs.split-left', 'tabs.split-right', 'tabs.split-down', 'nav.back', 'nav.forward', 'nav.stop', 'tabs.reload']],
  ['Keys', ['help.shortcuts']],
  ['Settings', ['sidebar.toggle', 'app.open-settings', 'app.open-config', 'help.contact']],
] as const

/** Command order is stable while the palette is open, even after a settings or history refresh. */
export function windowCommandPalette(promptId: string, host: {
  model(): BrowserWindowModel
  live(): BrowserWindowModel
  canExplainRestore(): boolean
  copyPageLink?(url: string): Promise<void> | void
  execute(command: BrowserWindowCommand): Promise<unknown>
  spaces?: PaletteSpaces
  newWindow?: () => void
  tabCommand(id: number, command: 'pin' | 'unpin' | 'mute' | 'unmute' | 'close-others'): Promise<unknown>
  activate(id: number): Promise<unknown>
  renameTab(id: number, name: string): Promise<unknown>
  current(): boolean
}, base: OmniboxSubactions) {
  const row = (actionId: string, title: string, placeholder?: string): Row => ({
    id: promptId + ':' + actionId, actionId, title, url: '', type: 'radius-command', allowedToBeDefaultMatch: true,
    ...(placeholder ? { subaction: { id: actionId, label: title.replace(/…$/, ''), placeholder }, affordance: '›' } : {}),
  })
  const spaces = () => host.spaces?.list() ?? []
  const originalSpace = spaces().find(s => s.active)?.id
  const original = host.model()
  const originalTab = original.states.find(t => t.id === original.activeTabId)
  function validate(id: string) {
    const live = host.live()
    const current = live.states.find(t => t.id === live.activeTabId)
    if ((id === 'nav.stop' && !current?.loading) || (id === 'nav.back' && !current?.canGoBack) ||
      (id === 'nav.forward' && !current?.canGoForward) ||
      (id === 'tabs.reload' && current?.loading !== host.model().states.find(t => t.id === live.activeTabId)?.loading) ||
      !host.current() || spaces().find(s => s.active)?.id !== originalSpace ||
      live.activeTabId !== original.activeTabId || live.layout.focusedCellId !== original.layout.focusedCellId ||
      current?.groupId !== originalTab?.groupId || current?.pinned !== originalTab?.pinned ||
      (current?.url !== originalTab?.url && ['palette.copy-link', 'palette.mute', 'palette.unmute',
        'chat.focus-composer', 'tabs.reload', 'nav.stop', 'nav.back', 'nav.forward'].includes(id))) {
      throw Error('The palette target changed')
    }
    return live
  }
  const tab = () => {
    const model = host.model()
    return model.states.find(t => t.id === model.activeTabId)
  }
  const spaceRows = (items = spaces()) => items.map(space => ({ ...row('palette.space:' + space.id, space.name),
    affordance: space.active ? '✓' : undefined, sectionTitle: 'Spaces' }))
  function read(commands: Row[]) {
    const availableSpaces = spaces()
    const rows = new Map(commands.filter(r => r.actionId && !['address-bar.focus', 'tabs.new-in-active-group'].includes(r.actionId)
      && !r.actionId.startsWith('tabs.select-')).map(r => [r.actionId, r]))
    const add = (r: Row) => rows.set(r.actionId, r)
    if (availableSpaces.length) {
      add({ ...row('palette.change-space', 'Change Space…', 'Search spaces…'), actionKeywords: ['switch space'] })
      add(row('palette.rename-space', 'Rename Space', 'Enter a new space name…'))
      add(row('palette.new-space', 'New Space'))
    }
    if (availableSpaces.length > 1) {
      add(row('palette.previous-space', 'Previous Space'))
      add(row('palette.next-space', 'Next Space'))
    }
    if (host.newWindow) add(row('palette.new-window', 'New Window'))
    const model = host.model()
    const { active, url, hostName, movable, destinations, groups: tabGroups, pane, previous, next } = context(model)
    add({ ...row('palette.new-group', 'New Group'), actionKeywords: ['create group'] })
    if (host.canExplainRestore() && !rows.has('tabs.reopen-closed')) {
      const reason = 'No closed tabs to reopen'
      add({ ...row('palette.no-closed', 'Reopen Closed Tab'), actionKeywords: ['restore', 'undo close', 'reopen tab'],
        subtitle: reason, actionDisabledReason: reason, allowedToBeDefaultMatch: false })
    }
    if (!url) {
      for (const id of ['tabs.reload', 'nav.stop', 'nav.back', 'nav.forward']) rows.delete(id)
    } else if (active && hostName) {
      if (active.loading && rows.has('nav.stop')) rows.delete('tabs.reload')
      const verb = active.muted ? 'Unmute' : 'Mute'
      add({ ...row(active.muted ? 'palette.unmute' : 'palette.mute', verb + ' Tab'),
        subtitle: hostName, actionKeywords: [verb + ' ' + hostName, ...(active.muted ? [] : ['silence'])] })
      if (host.copyPageLink && !url.username && !url.password) add({ ...row('palette.copy-link', 'Copy Page Link'),
        actionKeywords: ['copy url', 'copy link', 'copy address'], subtitle: hostName })
    }
    if (active) {
      if (active.pinned) rows.delete('tabs.close')
      if (movable) add(active.pinned ? row('palette.unpin', 'Unpin Tab') : row('palette.pin', 'Pin Tab'))
      if (destinations.length) add({ ...row('palette.move-group', 'Move Tab to Group…', 'Search groups…'),
        actionKeywords: ['move to group', 'group this tab'] })
      if (pane) {
        add({ ...row('palette.close-pane', 'Close Pane'), subtitle: hostName ?? active.title })
        if (previous) add(row('palette.previous-pane', 'Focus Previous Pane'))
        if (next) add(row('palette.next-pane', 'Focus Next Pane'))
      }
      if (model.layout.slots.length > 1) add({ ...row('palette.close-others', 'Close Other Tabs'), allowedToBeDefaultMatch: false })
    }
    if (active && !isChatComposerSurfaceUrl(active.url ?? '')) add(row('palette.rename-tab', 'Rename Tab', 'Enter a new tab name…'))
    add(row('palette.search-web', 'Search the Web…'))
    const ordered: Row[] = []
    for (const [sectionTitle, ids] of groups) {
      for (const id of ids) {
        const item = rows.get(id)
        if (item) { ordered.push({ ...item, sectionTitle }); rows.delete(id) }
      }
    }
    const groupNames = new Map(tabGroups.map(g => [g.nativeGroupId, g.name]))
    return [...ordered, ...[...rows.values()].sort((a, b) => a.title.localeCompare(b.title)).map(r => ({ ...r, sectionTitle: 'Commands' })),
      ...spaceRows(availableSpaces.filter(s => !s.active)), ...model.states.filter(t => t.id !== model.activeTabId).map(t => {
        const domain = page(t.url)?.hostname.replace(/^www\./, '')
        const title = getBrowserTabChromeTitle({ ...t, url: undefined }, domain ?? 'Tab')
        const label = domain ?? (isChatComposerSurfaceUrl(t.url ?? '') ? 'Chat' : t.url?.startsWith('radius://terminal') ? 'Terminal' : 'Tab')
        const group = groupNames.get(t.groupId)
        return { ...row('palette.tab:' + t.id, domain && (title === t.url || /^https?:\/\//i.test(title)) ? domain : title),
          actionKeywords: domain ? [domain] : [], subtitle: [label, group].filter(Boolean).join(' · '), sectionTitle: 'Tabs' }
      })]
  }

  async function executeItem(id: string) {
    const model = validate(id)
    if (id === 'palette.new-window' && host.newWindow) { host.newWindow(); return }
    if (id === 'palette.new-group') return host.execute(newGroupedChatCommand())
    const { active, url, movable, pane, previous, next, destinations } = context(model)
    if (active && url && ((id === 'palette.mute' && !active.muted) || (id === 'palette.unmute' && active.muted))) {
      return host.tabCommand(active.id, active.muted ? 'unmute' : 'mute')
    }
    if (id === 'palette.copy-link' && host.copyPageLink && url && !url.username && !url.password) return host.copyPageLink(url.href)
    if (active && movable && (active.pinned ? id === 'palette.unpin' : id === 'palette.pin')) {
      return host.tabCommand(active.id, active.pinned ? 'unpin' : 'pin')
    }
    const destination = destinations.find(g => id === 'palette.join:' + g.id)
    if (active && destination) return host.execute({ type: 'capability', capability: 'tab-groups', command: 'join',
      argument: { tabId: active.id, groupId: destination.id, expectedRevision: model.revision } })
    if (pane && model.layoutRevision === original.layoutRevision) {
      if (id === 'palette.close-pane') return host.execute({ type: 'close-cell', tabId: pane.tabId, cellId: pane.id })
      const target = id === 'palette.previous-pane' ? previous : id === 'palette.next-pane' ? next : undefined
      if (target) return host.execute({ type: 'select', target: { kind: 'tab', tabId: target.tabId, cellId: target.id } })
    }
    if (active && id === 'palette.close-others' && model.layout.slots.length > 1 &&
      model.layoutRevision === original.layoutRevision && model.ids.join() === original.ids.join()) {
      return host.tabCommand(active.id, 'close-others')
    }
    if (id === 'palette.previous-space' || id === 'palette.next-space') {
      const list = spaces(), index = list.findIndex(s => s.active)
      if (index >= 0 && list.length > 1) {
        const offset = id === 'palette.next-space' ? 1 : -1
        await host.spaces!.select(list[(index + offset + list.length) % list.length].id)
        return
      }
    }
    if (id === 'palette.new-space' && spaces().length) { host.spaces!.create(); return }
    const space = spaces().find(s => id === 'palette.space:' + s.id)
    if (space) { if (!space.active) await host.spaces!.select(space.id); return }
    const target = model.states.find(t => id === 'palette.tab:' + t.id)
    if (target) { await host.activate(target.id); return }
    throw Error('The palette item is no longer available')
  }
  async function perform(id: string) { await executeItem(id) }
  let commit: { id: string; run(): Promise<unknown> | void } | undefined
  const subactions: OmniboxSubactions = {
    async read(request, update) {
      commit = undefined
      const [path] = request.path
      if (!path?.startsWith('palette.')) return base.read(request, update)
      if (!host.current() || request.path.length !== 1) return []
      const name = request.query.trim()
      if (path === 'palette.change-space') return filterDestinations(spaceRows(), name)
        .map(r => ({ ...r, sectionTitle: undefined }))
      if (path === 'palette.move-group') return filterDestinations(context(host.model()).destinations.map(g =>
        row('palette.join:' + g.id, g.name || 'Untitled Group')), name)
      const space = spaces().find(s => s.active), active = tab()
      const confirm = row('palette.confirm:' + request.revision, 'Rename to “' + name + '”')
      if (!name || name.length > 80) return []
      if (path === 'palette.rename-space' && space) {
        commit = { id: confirm.id, run: () => {
          if (!spaces().some(s => s.id === space.id && s.active)) throw Error('The active space changed')
          host.spaces!.rename(space.id, name)
        } }
      } else if (path === 'palette.rename-tab' && active && !isChatComposerSurfaceUrl(active.url ?? '')) {
        commit = { id: confirm.id, run: () => {
          if (tab()?.id !== active.id || isChatComposerSurfaceUrl(tab()?.url ?? '')) throw Error('The active tab changed')
          return host.renameTab(active.id, name)
        } }
      }
      return commit ? [confirm] : []
    },
    async perform(item) {
      if (!host.current()) throw Error('The palette target changed')
      if (item.actionId?.startsWith('palette.space:') || item.actionId?.startsWith('palette.join:')) {
        await perform(item.actionId)
        return
      }
      validate(item.actionId ?? '')
      if (commit && commit.id === item.id) { const action = commit; commit = undefined; await action.run(); return }
      return base.perform(item)
    },
    dispose() { commit = undefined; base.dispose?.() },
  }
  return { read, perform, subactions, validate }
}

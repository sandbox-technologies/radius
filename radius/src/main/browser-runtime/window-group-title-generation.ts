import { ipcMain, type BrowserWindow, type IpcMainEvent } from 'electron'
import { randomUUID } from 'node:crypto'
import { boundGroupTitle, groupTitleText, groupTitleWithEmoji, localGroupTitle, singleGroupEmoji,
  type GroupTitleGenerator, type GroupTitleTab } from '@shared/tabs/automatic-group-title'
import { TAB_GROUP_LOCAL_TITLE_REQUEST, TAB_GROUP_LOCAL_TITLE_RESPONSE, TAB_GROUP_LOCAL_TITLE_CANCEL } from '@shared/tabs/group-metadata-contracts'
import { generateNativeTabGroupMetadata, groupTitleHostIsTrusted } from '../lib/tabs/tab-group-metadata'

/** Optional on-device provider. A missing/blocked/replaced UI document returns
 * no suggestion; it never holds window startup or controls browser state. */
export function requestLocalGroupTitle(owner: BrowserWindow, tabs: readonly GroupTitleTab[],
  signal: AbortSignal): Promise<string | null> {
  const host = owner.webContents
  if (signal.aborted || owner.isDestroyed() || host.isDestroyed() || host.isLoadingMainFrame()) return Promise.resolve(null)
  try { if (!groupTitleHostIsTrusted(owner)) return Promise.resolve(null) } catch { return Promise.resolve(null) }
  const frame = host.mainFrame, requestId = randomUUID()
  return new Promise(resolve => {
    let settled = false
    const finish = (title: string | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      ipcMain.removeListener(TAB_GROUP_LOCAL_TITLE_RESPONSE, response)
      signal.removeEventListener('abort', cancel)
      host.removeListener('destroyed', cancel)
      host.removeListener('render-process-gone', cancel)
      host.removeListener('did-start-navigation', navigation)
      if (!host.isDestroyed()) host.send(TAB_GROUP_LOCAL_TITLE_CANCEL, requestId)
      resolve(title)
    }
    const cancel = () => finish(null)
    const navigation = (_event: unknown, _url: string, inPlace: boolean, main: boolean) => {
      if (main && !inPlace) cancel()
    }
    const response = (event: IpcMainEvent, value: unknown) => {
      if (event.sender !== host || event.senderFrame !== frame || host.mainFrame !== frame
        || !value || typeof value !== 'object' || (value as { requestId?: unknown }).requestId !== requestId) return
      const title = (value as { title?: unknown }).title
      finish(typeof title === 'string' && title.length <= 512 ? title : null)
    }
    const timer = setTimeout(cancel, 9_000)
    ipcMain.on(TAB_GROUP_LOCAL_TITLE_RESPONSE, response)
    signal.addEventListener('abort', cancel, { once: true })
    host.once('destroyed', cancel)
    host.once('render-process-gone', cancel)
    host.on('did-start-navigation', navigation)
    try { host.send(TAB_GROUP_LOCAL_TITLE_REQUEST, { requestId, tabs }) } catch { cancel() }
    if (signal.aborted) cancel()
  })
}

export function nativeGroupTitleGenerator(owner: BrowserWindow, authorize: () => () => boolean): GroupTitleGenerator {
  return async (tabs, signal, context) => {
    const authorized = authorize()
    if (!authorized() || signal.aborted) return ''
    const hosted = context ? await generateNativeTabGroupMetadata(owner,
      { requestId: randomUUID(), ...context }, signal, authorized) : null
    if (!authorized() || signal.aborted) return ''
    const remoteTitle = groupTitleText(hosted?.title), remoteEmoji = singleGroupEmoji(hosted?.emoji)
    const local = remoteTitle ? null : await requestLocalGroupTitle(owner, tabs, signal)
    if (!authorized() || signal.aborted) return ''
    if (!remoteTitle && !remoteEmoji && local) return groupTitleWithEmoji(local)
    const title = remoteTitle ?? groupTitleText(local) ?? groupTitleText(localGroupTitle(tabs)) ?? 'Tabs'
    const segment = local ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(local)[Symbol.iterator]().next().value?.segment : null
    return boundGroupTitle(`${remoteEmoji ?? singleGroupEmoji(segment) ?? '🌐'} ${title}`)
  }
}

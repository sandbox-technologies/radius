import { BrowserWindow, ipcMain, session, type Session } from 'electron'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { getProfileRegistry } from '@main/features/profiles/registry/profile-registry'
import { writeJsonAtomic } from '@main/lib/encoding/safe-utf8'
import {
  SAVED_TAB_GROUPS_LIST_CHANNEL,
  SAVED_TAB_GROUPS_ENSURE_CHANNEL,
  SAVED_TAB_GROUPS_OPEN_CHANNEL,
  SAVED_TAB_GROUPS_REMOVE_CHANNEL,
  SAVED_TAB_GROUPS_SAVE_CHANNEL,
  normalizeBrowserShellSavedTabGroup,
  normalizeBrowserShellSavedTabGroupMetadata,
  normalizeBrowserShellSavedTabGroups,
  linkSavedTabGroupToProject,
  savedTabGroupEnsureCandidateIds,
  savedTabGroupIdForProject,
  unlinkSavedTabGroupMetadata,
  type BrowserShellSavedTabGroup,
  type BrowserShellSavedTabGroupEnsureRequest,
  type BrowserShellSavedTabGroupOpenRequest,
  type BrowserShellSavedTabGroupOpenResponse,
  type BrowserShellSavedTabGroupRemoveRequest,
  type BrowserShellSavedTabGroupRemoveResponse,
  type BrowserShellSavedTabGroupSaveRequest,
  type BrowserShellSavedTabGroupsListRequest,
} from '@shared/tabs/saved-tab-groups'

const SAVED_TAB_GROUP_METADATA_FILE = 'RadiusSavedTabGroupMetadata.json'

type ResolveProfileId = (windowId: number) => string | null
type RegisterSavedTabGroupHandlersOptions = {
  onChanged?: (profileId: string | null) => void
}

type BrowserSavedTabGroupSession = Session & {
  getBrowserSavedTabGroups?: () => unknown[]
  createBrowserSavedTabGroup?: (options: {
    title: string
    color?: string
    pinned?: boolean
    position?: number
  }) => unknown
  updateBrowserSavedTabGroup?: (id: string, options: {
    title?: string
    color?: string
    pinned?: boolean
    position?: number
    localGroupId?: number
    clearLocalGroupId?: boolean
  }) => unknown
  saveBrowserTabGroup?: (groupId: number) => unknown
  openBrowserSavedTabGroup?: (
    id: string,
    options?: { windowId?: number },
  ) => number | null
  removeBrowserSavedTabGroup?: (id: string) => boolean
}

export function ensureSavedTabGroup(
  profileId: string | null,
  request: BrowserShellSavedTabGroupEnsureRequest,
): BrowserShellSavedTabGroup | null {
  const title = typeof request.title === 'string' ? request.title.trim() : ''
  if (!title) return null
  const profileSession = profileSessionFor(profileId)
  if (!profileSession?.createBrowserSavedTabGroup || !profileSession.updateBrowserSavedTabGroup) {
    return null
  }

  const updateOptions = {
    title,
    ...(request.color ? { color: request.color } : {}),
    ...(request.pinned !== undefined ? { pinned: request.pinned } : {}),
    ...(Number.isInteger(request.position) && (request.position ?? -1) >= 0
      ? { position: request.position }
      : {}),
    ...(Number.isInteger(request.localGroupId) && (request.localGroupId ?? -1) > 0
      ? { localGroupId: request.localGroupId as number }
      : request.localGroupId === null
        ? { clearLocalGroupId: true }
        : {}),
  }
  const projectId = typeof request.projectId === 'string' ? request.projectId.trim() : ''
  const metadata = readSavedTabGroupMetadata(profileId)
  const linkedSavedGroupId = projectId ? savedTabGroupIdForProject(metadata, projectId) : null

  try {
    const candidateSavedGroupIds = savedTabGroupEnsureCandidateIds(linkedSavedGroupId, request.id)
    for (const savedGroupId of candidateSavedGroupIds) {
      const updated = normalizeBrowserShellSavedTabGroup(
        profileSession.updateBrowserSavedTabGroup(savedGroupId, updateOptions),
      )
      if (updated) {
        if (projectId) persistSavedTabGroupProjectLink(profileId, updated.id, projectId)
        return updated
      }
    }

    const created = normalizeBrowserShellSavedTabGroup(
      profileSession.createBrowserSavedTabGroup({
        title,
        ...(request.color ? { color: request.color } : {}),
        ...(request.pinned !== undefined ? { pinned: request.pinned } : {}),
        ...(Number.isInteger(request.position) && (request.position ?? -1) >= 0
          ? { position: request.position }
          : {}),
      }),
    )
    if (!created) return null
    if (projectId) persistSavedTabGroupProjectLink(profileId, created.id, projectId)
    if (!('localGroupId' in updateOptions) && !('clearLocalGroupId' in updateOptions)) {
      return created
    }
    return normalizeBrowserShellSavedTabGroup(
      profileSession.updateBrowserSavedTabGroup(created.id, updateOptions),
    ) ?? created
  } catch (error) {
    console.warn('[browser-shell] failed to ensure saved tab group through session API', error)
    return null
  }
}

function profileStoragePathFor(profileId: string | null): string | null {
  const registry = getProfileRegistry()
  const resolvedProfileId = profileId && profileId.trim()
    ? profileId
    : registry.getDefaultProfileId()
  const profile = resolvedProfileId ? registry.getProfile(resolvedProfileId) : null
  if (!profile) return null
  if (profile.storagePath) return profile.storagePath
  const profileSession = profileSessionFor(profileId)
  const browserProfile = (profileSession as BrowserSavedTabGroupSession & {
    getBrowserProfile?: () => { storagePath?: string }
  } | null)?.getBrowserProfile?.()
  return browserProfile?.storagePath ?? null
}

function savedTabGroupMetadataPathFor(profileId: string | null): string | null {
  const storagePath = profileStoragePathFor(profileId)
  return storagePath ? join(storagePath, SAVED_TAB_GROUP_METADATA_FILE) : null
}

function readSavedTabGroupMetadata(profileId: string | null) {
  const filePath = savedTabGroupMetadataPathFor(profileId)
  if (!filePath || !existsSync(filePath)) {
    return normalizeBrowserShellSavedTabGroupMetadata(null)
  }
  try {
    return normalizeBrowserShellSavedTabGroupMetadata(JSON.parse(readFileSync(filePath, 'utf8')))
  } catch (error) {
    console.warn('[browser-shell] failed to read saved tab group metadata', error)
    return normalizeBrowserShellSavedTabGroupMetadata(null)
  }
}

function writeSavedTabGroupMetadata(
  profileId: string | null,
  metadata: ReturnType<typeof normalizeBrowserShellSavedTabGroupMetadata>,
): void {
  const filePath = savedTabGroupMetadataPathFor(profileId)
  if (!filePath) return
  writeJsonAtomic(filePath, metadata)
}

function persistSavedTabGroupProjectLink(
  profileId: string | null,
  savedGroupId: string,
  projectId: string,
): void {
  writeSavedTabGroupMetadata(
    profileId,
    linkSavedTabGroupToProject(readSavedTabGroupMetadata(profileId), savedGroupId, projectId),
  )
}

export function renameSavedTabGroupProject(
  profileId: string | null,
  input: {
    savedGroupId?: string | null
    previousProjectId?: string | null
    nextProjectId: string
    nextTitle: string
  },
): boolean {
  const nextTitle = input.nextTitle.trim()
  if (!nextTitle) return false
  const metadata = readSavedTabGroupMetadata(profileId)
  const targetSavedGroupId =
    (input.savedGroupId?.trim() || undefined)
    ?? (input.previousProjectId ? savedTabGroupIdForProject(metadata, input.previousProjectId) : null)
  if (!targetSavedGroupId) return false
  try {
    profileSessionFor(profileId)?.updateBrowserSavedTabGroup?.(targetSavedGroupId, { title: nextTitle })
    persistSavedTabGroupProjectLink(profileId, targetSavedGroupId, input.nextProjectId)
    return true
  } catch (error) {
    console.warn('[browser-shell] failed to rename saved tab group project', error)
    return false
  }
}

export function removeSavedTabGroupByProjectId(
  profileId: string | null,
  projectId: string | undefined,
): boolean {
  if (!projectId) return false
  const savedGroupId = savedTabGroupIdForProject(readSavedTabGroupMetadata(profileId), projectId)
  if (!savedGroupId) return false
  return removeSavedTabGroup(profileId, { id: savedGroupId }).removed
}

function profileSessionFor(profileId: string | null): BrowserSavedTabGroupSession | null {
  const registry = getProfileRegistry()
  const resolvedProfileId =
    profileId && profileId.trim() ? profileId : registry.getDefaultProfileId()
  const profile = resolvedProfileId ? registry.getProfile(resolvedProfileId) : null
  return profile ? session.fromPartition(profile.partition) as BrowserSavedTabGroupSession : null
}

export function listSavedTabGroups(
  profileId: string | null,
  request: BrowserShellSavedTabGroupsListRequest = {},
): BrowserShellSavedTabGroup[] {
  const profileSession = profileSessionFor(profileId)
  if (!profileSession?.getBrowserSavedTabGroups) return []
  try {
    return normalizeBrowserShellSavedTabGroups(
      profileSession.getBrowserSavedTabGroups(),
      request,
    )
  } catch (error) {
    console.warn('[browser-shell] failed to list saved tab groups through session API', error)
    return []
  }
}

export function saveTabGroup(
  profileId: string | null,
  request: BrowserShellSavedTabGroupSaveRequest,
): BrowserShellSavedTabGroup | null {
  if (!Number.isInteger(request.groupId) || request.groupId <= 0) return null
  const profileSession = profileSessionFor(profileId)
  if (!profileSession?.saveBrowserTabGroup) return null
  try {
    return normalizeBrowserShellSavedTabGroup(
      profileSession.saveBrowserTabGroup(request.groupId),
    )
  } catch (error) {
    console.warn('[browser-shell] failed to save tab group through session API', error)
    return null
  }
}

export function openSavedTabGroup(
  profileId: string | null,
  request: BrowserShellSavedTabGroupOpenRequest,
): BrowserShellSavedTabGroupOpenResponse {
  const id = typeof request.id === 'string' ? request.id : ''
  if (!id) return { opened: false, id }
  const profileSession = profileSessionFor(profileId)
  if (!profileSession?.openBrowserSavedTabGroup) return { opened: false, id }
  const windowId =
    Number.isInteger(request.windowId) && request.windowId && request.windowId > 0
      ? request.windowId
      : undefined
  try {
    const localGroupId = profileSession.openBrowserSavedTabGroup(id, { windowId })
    if (!Number.isInteger(localGroupId) || !localGroupId || localGroupId <= 0) {
      return { opened: false, id }
    }
    return { opened: true, id, localGroupId }
  } catch (error) {
    console.warn('[browser-shell] failed to open saved tab group through session API', error)
    return { opened: false, id }
  }
}

export function removeSavedTabGroup(
  profileId: string | null,
  request: BrowserShellSavedTabGroupRemoveRequest,
): BrowserShellSavedTabGroupRemoveResponse {
  const id = typeof request.id === 'string' ? request.id : ''
  if (!id) return { removed: false, id }
  const profileSession = profileSessionFor(profileId)
  if (!profileSession?.removeBrowserSavedTabGroup) return { removed: false, id }
  try {
    const removed = profileSession.removeBrowserSavedTabGroup(id)
    if (removed) {
      writeSavedTabGroupMetadata(
        profileId,
        unlinkSavedTabGroupMetadata(readSavedTabGroupMetadata(profileId), id),
      )
    }
    return { removed, id }
  } catch (error) {
    console.warn('[browser-shell] failed to remove saved tab group through session API', error)
    return { removed: false, id }
  }
}

export function registerSavedTabGroupHandlers(
  resolveProfileId: ResolveProfileId,
  options: RegisterSavedTabGroupHandlersOptions = {},
): void {
  ipcMain.handle(
    SAVED_TAB_GROUPS_LIST_CHANNEL,
    (event, request: BrowserShellSavedTabGroupsListRequest = {}) => {
      const sourceWindow = BrowserWindow.fromWebContents(event.sender)
      const profileId = sourceWindow ? resolveProfileId(sourceWindow.id) : null
      return listSavedTabGroups(profileId, request)
    },
  )
  ipcMain.handle(
    SAVED_TAB_GROUPS_ENSURE_CHANNEL,
    (event, request: BrowserShellSavedTabGroupEnsureRequest = { title: '' }) => {
      const sourceWindow = BrowserWindow.fromWebContents(event.sender)
      const profileId = sourceWindow ? resolveProfileId(sourceWindow.id) : null
      const group = ensureSavedTabGroup(profileId, request)
      if (group) options.onChanged?.(profileId)
      return group
    },
  )
  ipcMain.handle(
    SAVED_TAB_GROUPS_SAVE_CHANNEL,
    (event, request: BrowserShellSavedTabGroupSaveRequest = { groupId: -1 }) => {
      const sourceWindow = BrowserWindow.fromWebContents(event.sender)
      const profileId = sourceWindow ? resolveProfileId(sourceWindow.id) : null
      const group = saveTabGroup(profileId, request)
      if (group) options.onChanged?.(profileId)
      return group
    },
  )
  ipcMain.handle(
    SAVED_TAB_GROUPS_OPEN_CHANNEL,
    (event, request: BrowserShellSavedTabGroupOpenRequest = { id: '' }) => {
      const sourceWindow = BrowserWindow.fromWebContents(event.sender)
      const profileId = sourceWindow ? resolveProfileId(sourceWindow.id) : null
      const result = openSavedTabGroup(profileId, {
        ...request,
        windowId: request.windowId ?? sourceWindow?.id,
      })
      if (result.opened) options.onChanged?.(profileId)
      return result
    },
  )
  ipcMain.handle(
    SAVED_TAB_GROUPS_REMOVE_CHANNEL,
    (event, request: BrowserShellSavedTabGroupRemoveRequest = { id: '' }) => {
      const sourceWindow = BrowserWindow.fromWebContents(event.sender)
      const profileId = sourceWindow ? resolveProfileId(sourceWindow.id) : null
      const result = removeSavedTabGroup(profileId, request)
      if (result.removed) options.onChanged?.(profileId)
      return result
    },
  )
}

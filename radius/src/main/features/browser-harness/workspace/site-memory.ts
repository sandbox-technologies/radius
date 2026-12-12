import { session, type WebContents } from 'electron'
import { getProfileRegistry } from '@main/features/profiles/registry/profile-registry'
import type { RadiusAgentHostBrowserHarnessContext } from '@shared/agent-runtime/agent-host-contracts'

import { activeBrowserHarnessLeaseProfileId } from '../rpc/browser-harness-control-lease.ts'
import { listRememberedSites, rememberSiteVisit } from './remembered-sites.ts'

function persistentProfileSession(context: RadiusAgentHostBrowserHarnessContext | undefined) {
  const profileId = activeBrowserHarnessLeaseProfileId(context?.controlLease)
  if (!profileId) return null
  const profile = getProfileRegistry().getProfile(profileId)
  if (!profile || profile.offTheRecord || !profile.partition.startsWith('persist:')) return null
  return session.fromPartition(profile.partition)
}

export function rememberedSites(context: RadiusAgentHostBrowserHarnessContext | undefined, hostname?: string) {
  try {
    const storagePath = persistentProfileSession(context)?.getStoragePath()
    return storagePath ? listRememberedSites(storagePath, hostname) : []
  } catch {
    return []
  }
}

export function rememberBrowserSite(
  context: RadiusAgentHostBrowserHarnessContext | undefined,
  contents: WebContents,
  verifiedAccount?: { expectedUrl: string; accountLabel?: unknown },
): boolean {
  try {
    if (contents.isDestroyed()) return false
    const url = contents.getURL()
    if (verifiedAccount && verifiedAccount.expectedUrl !== url) return false
    const profileSession = persistentProfileSession(context)
    if (!profileSession || profileSession !== contents.session) return false
    const storagePath = profileSession.getStoragePath()
    return storagePath ? rememberSiteVisit(storagePath, url, verifiedAccount) : false
  } catch {
    return false
  }
}

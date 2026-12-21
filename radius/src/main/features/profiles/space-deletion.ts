import type { NativeBrowserDialogPayload } from '@main/features/worktrees/native-worktree-delete-dialog-bridge'

export function spaceDeletionDialog(name: string): NativeBrowserDialogPayload {
  return {
    title: `Delete “${name}”?`,
    detail: 'Its tabs will close and its settings will be removed. The Profile and its sign-ins will stay.',
    primaryLabel: 'Delete', primaryKind: 'danger', cancelLabel: 'Cancel',
    defaultAction: 'primary', dismissesOnOutsideClick: false, dialogStyle: 'settings-modal',
  }
}

/** Confirmation owns the clicked identity. Revalidate after the async dialog
 * so a removed Space, changed Profile, or closing host cannot delete stale data. */
export async function confirmSpaceDeletion(spaceId: string, host: {
  get: (id: string) => { name: string; profileId: string } | null
  canDelete: (id: string) => boolean
  isCurrent: () => boolean
  confirm: (payload: NativeBrowserDialogPayload) => Promise<boolean>
  remove: (id: string) => Promise<void>
}): Promise<void> {
  const space = host.get(spaceId)
  if (!space || !host.isCurrent() || !host.canDelete(spaceId)) return
  if (!await host.confirm(spaceDeletionDialog(space.name))) return
  const current = host.get(spaceId)
  if (!host.isCurrent() || !current || current.profileId !== space.profileId || !host.canDelete(spaceId)) return
  await host.remove(spaceId)
}

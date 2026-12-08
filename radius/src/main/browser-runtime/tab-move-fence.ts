import { createHash } from 'node:crypto'
import type { BrowserWindowModel } from '@inspector/browser-runtime'

/** A compact comparison token, not another tab model or a replacement plan.
 * Include every native input used by move policy plus layout/focus generations.
 * Loading, titles, freezing and media observations cannot change placement.
 * Agent ownership is separately rechecked immediately before the transaction. */
export function nativeTabMoveStructure(model: BrowserWindowModel): string {
  const states = new Map(model.states.map(tab => [tab.id, tab]))
  return createHash('sha256').update(JSON.stringify([
    model.ids, model.layoutRevision, model.layout, model.activeTabId,
    model.ids.map(id => { const tab = states.get(id); return tab ? [id, tab.pinned === true, tab.groupId ?? -1] : null }),
    model.groups.map(group => [group.id, group.index, group.collapsed, group.metadataJson]),
  ])).digest('hex')
}

export function validateNativeTabMoveFence(model: BrowserWindowModel,
  request: { expectedRevision: unknown; expectedStructure?: unknown }): void {
  const { expectedRevision, expectedStructure } = request
  if (!Number.isSafeInteger(expectedRevision) || Number(expectedRevision) < 0 || Number(expectedRevision) > model.revision
    || expectedStructure !== undefined && (typeof expectedStructure !== 'string' || !/^[a-f0-9]{64}$/.test(expectedStructure)
      || expectedStructure !== nativeTabMoveStructure(model))
    || expectedRevision !== model.revision && expectedStructure === undefined) throw Error('The native tab move is stale')
}

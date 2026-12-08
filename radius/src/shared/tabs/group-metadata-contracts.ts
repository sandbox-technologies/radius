export const TAB_GROUP_METADATA_GENERATE_CHANNEL = 'browser-shell:generate-tab-group-metadata'
export const TAB_GROUP_METADATA_CANCEL_CHANNEL = 'browser-shell:cancel-tab-group-metadata'
export const TAB_GROUP_LOCAL_TITLE_REQUEST = 'browser-shell:tab-group-local-title-request'
export const TAB_GROUP_LOCAL_TITLE_RESPONSE = 'browser-shell:tab-group-local-title-response'
export const TAB_GROUP_LOCAL_TITLE_CANCEL = 'browser-shell:tab-group-local-title-cancel'
export type LocalGroupTitleRequest = { requestId: string; tabs: Array<{ title: string; hostname: string }> }

/** IDs only: main derives all metadata from the live native group. */
export type GenerateTabGroupMetadataRequest = {
  requestId: string
  tabIds: number[]
  nativeGroupId: number
}

export type GenerateTabGroupMetadataResponse = {
  title: string | null
  emoji: string | null
}

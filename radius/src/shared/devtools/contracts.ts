export const DEVTOOLS_OPEN_WINDOW_CHANNEL = 'browser-shell:devtools:open-window'
export const DEVTOOLS_CLOSE_WINDOW_CHANNEL = 'browser-shell:devtools:close-window'

export type DevToolsWindowRequest = {
  inspectedWebContentsId: number
}

export type DevToolsWindowResponse = {
  windowId: number
  devToolsWebContentsId: number
  boundInMain?: boolean
}

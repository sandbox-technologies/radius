import * as React from 'react'

export type ChatVirtualRowGeometry = {
  beginDisclosureTransition: () => void
  syncDisclosureState: (disclosure: HTMLElement, nextOpen: boolean) => void
  cullingSuspended: boolean
}

export const ChatVirtualRowGeometryContext = React.createContext<ChatVirtualRowGeometry | null>(null)

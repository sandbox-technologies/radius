import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { CHAT_VISUALIZATION_LOAD, CHAT_VISUALIZATION_SAVE_STATE, CHAT_VISUALIZATION_PREPARE_FRAME, CHAT_VISUALIZATION_RELEASE_FRAME, type ChatVisualizationApi } from '@shared/chat/visualization-contracts'
import type { VisualizationStateRequest } from '@shared/chat/visualization-contracts'
import type { VisualizationIdentity } from '@inspector/chat-core/visualization'
import type { ChatStorage } from './chat-storage-contracts'
import { prepareVisualizationFrame, releaseVisualizationFrame, registerVisualizationProtocolForSession, guardVisualizationNavigation } from './chat-visualization-protocol'

function assertChatFrame(event: IpcMainInvokeEvent): void {
  // In particular, the opaque-origin visualization child must never call IPC.
  const owner = BrowserWindow.fromWebContents(event.sender)
  if (!owner || owner.webContents !== event.sender || !event.senderFrame || event.senderFrame !== event.sender.mainFrame) {
    throw new Error('Visualization storage is only available to the chat host.')
  }
}

export function registerChatVisualizationHandlers(store: Pick<ChatStorage, 'loadVisualization' | 'saveVisualization'>): void {
  ipcMain.handle(CHAT_VISUALIZATION_LOAD, (event, identity: VisualizationIdentity) => {
    assertChatFrame(event)
    return store.loadVisualization(identity)
  })
  ipcMain.handle(CHAT_VISUALIZATION_SAVE_STATE, (event, request: VisualizationStateRequest) => {
    assertChatFrame(event)
    return store.saveVisualization(request)
  })
  ipcMain.handle(CHAT_VISUALIZATION_PREPARE_FRAME, async (event, request: Parameters<ChatVisualizationApi['prepareFrame']>[0]) => {
    assertChatFrame(event)
    await store.saveVisualization({ conversationId: request.conversationId, artifactId: request.artifactId })
    assertChatFrame(event)
    registerVisualizationProtocolForSession(event.sender.session)
    guardVisualizationNavigation(event.sender)
    return prepareVisualizationFrame(request.conversationId, request.document)
  })
  ipcMain.handle(CHAT_VISUALIZATION_RELEASE_FRAME, (event, request: Parameters<ChatVisualizationApi['releaseFrame']>[0]) => {
    assertChatFrame(event)
    releaseVisualizationFrame(request.conversationId, request.url)
  })
}

import { call } from '../../radiusd/desktop'
import type { ChatStorage } from './chat-storage-contracts'

export const chatStorage: ChatStorage = {
  estimateTranscriptChars: (...args) => call('estimateTranscriptChars', ...args),
  loadHistory: (...args) => call('loadHistory', ...args),
  upsertConversations: (...args) => call('upsertConversations', ...args),
  lookupConversation: (...args) => call('lookupConversation', ...args),
  lookupConversations: (...args) => call('lookupConversations', ...args),
  listRecent: (...args) => call('listRecent', ...args),
  loadVisualization: (...args) => call('loadVisualization', ...args),
  saveVisualization: (...args) => call('saveVisualization', ...args),
  inspectorWorkDirectories: (...args) => call('inspectorWorkDirectories', ...args),
  readInspectorChanges: (...args) => call('readInspectorChanges', ...args),
  readInspectorState: (...args) => call('readInspectorState', ...args),
  saveInspectorSnapshot: (...args) => call('saveInspectorSnapshot', ...args),
  setInspectorPreferences: (...args) => call('setInspectorPreferences', ...args),
  deleteInspectorAttachments: (...args) => call('deleteInspectorAttachments', ...args),
}

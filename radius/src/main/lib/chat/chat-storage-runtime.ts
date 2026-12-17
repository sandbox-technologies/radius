import { call } from '../../radiusd/desktop'
import { CHAT_STORAGE_METHODS, type ChatStorage } from './chat-storage-contracts'

export const chatStorage = Object.fromEntries(
  CHAT_STORAGE_METHODS.map((method) => [
    method,
    (...args: Parameters<ChatStorage[typeof method]>) => call(method, ...args),
  ]),
) as unknown as ChatStorage

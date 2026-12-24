import type { BrowserShellChatTurnStartRequest, BrowserShellChatTurnSteerRequest } from './contracts'
import { chatSteerFileAttachments } from './steer-attachments'

export function latestUserTextFromRequest(request: BrowserShellChatTurnStartRequest): string {
  const messages = request.request.messages ?? []
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message?.role !== 'user') continue
    const text = (message.parts ?? [])
      .map((part) => {
        if (!part || typeof part !== 'object') return ''
        const typed = part as { type?: unknown; text?: unknown }
        if (typed.type !== 'text' || typeof typed.text !== 'string') return ''
        return typed.text
      })
      .join('\n')
      .trim()
    if (text) return text
  }
  return ''
}

export function steerImagesFromRequest(
  request: BrowserShellChatTurnStartRequest,
): NonNullable<BrowserShellChatTurnSteerRequest['images']> | undefined {
  const requestWithAttachments = request.request as { attachments?: unknown; imageAttachments?: unknown }
  const attachments = Array.isArray(requestWithAttachments.imageAttachments)
    ? requestWithAttachments.imageAttachments
    : requestWithAttachments.attachments
  if (!Array.isArray(attachments)) return undefined
  const images = attachments.flatMap((attachment) => {
    if (!attachment || typeof attachment !== 'object') return []
    const typed = attachment as { attachmentKind?: unknown; dataUrl?: unknown; mimeType?: unknown }
    const dataUrl = typeof typed.dataUrl === 'string' ? typed.dataUrl : ''
    const declaredMimeType = typeof typed.mimeType === 'string' ? typed.mimeType : ''
    const match = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl)
    if (!match) return []
    const mimeType = declaredMimeType || match[1]
    if (
      (typeof typed.attachmentKind === 'string' && typed.attachmentKind !== 'image') ||
      !/^image\//i.test(mimeType)
    ) {
      return []
    }
    return [{
      type: 'image' as const,
      mimeType,
      data: match[2],
    }]
  })
  return images.length > 0 ? images : undefined
}

/** The message a start request delivers when it joins a turn that is already running. */
export function steerMessageFromRequest(
  request: BrowserShellChatTurnStartRequest,
): Omit<BrowserShellChatTurnSteerRequest, 'turnId' | 'requestId'> {
  const user = (request.request.historyMessages ?? request.request.messages ?? []).findLast(message => message.role === 'user')
  const images = steerImagesFromRequest(request)
  const attachments = chatSteerFileAttachments(request.request)
  return {
    message: latestUserTextFromRequest(request),
    clientMessageId: user?.metadata?.clientMessageId ?? request.requestId,
    metadata: user?.metadata,
    ...(images?.length ? { images } : {}),
    ...(attachments.length ? { attachments } : {}),
  }
}

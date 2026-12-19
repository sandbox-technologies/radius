export function cleanTitle(raw: string, maxLength: number): string | null {
  const title = raw
    .trim()
    .replace(/^["'`]+|["'`.]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!title) return null
  return title.length > maxLength ? title.slice(0, maxLength).trim() : title
}

export function localConversationTitle(message: string, maxLength = 50): string | null {
  return cleanTitle(message.trim().split(/\s+/, 6).join(' '), maxLength)
}

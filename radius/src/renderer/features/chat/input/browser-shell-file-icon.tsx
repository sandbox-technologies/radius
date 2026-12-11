import { ChatPathIcon } from '@inspector/chat-ui/components'

export function BrowserShellFileIcon({
  path,
  className = 'size-3.5',
}: {
  path: string
  className?: string
}) {
  return <ChatPathIcon path={path} className={className} />
}

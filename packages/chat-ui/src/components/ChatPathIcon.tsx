import * as React from 'react'
import { GitBranch } from 'lucide-react'

import { getChatPathIconSources, type ChatPathIconKind } from './chatPathIconSources'

export function ChatPathIcon({ path, kind, className = 'size-4' }: {
  path: string
  kind?: ChatPathIconKind
  className?: string
}) {
  const icon = getChatPathIconSources(path, kind)
  const image = (
    <img
      src={icon.src}
      alt=""
      draggable={false}
      data-chat-path-icon={icon.kind}
      className={`chat-path-icon shrink-0 ${icon.kind === 'worktree' ? 'size-full' : className}`}
      style={icon.darkImage ? { '--chat-path-icon-dark': icon.darkImage } as React.CSSProperties : undefined}
    />
  )

  if (icon.kind !== 'worktree') return image

  return (
    <span aria-hidden="true" className={`chat-path-icon-worktree relative inline-block shrink-0 ${className}`}>
      {image}
      <GitBranch className="absolute right-[12%] bottom-[16%] size-[50%] rounded-sm bg-[#17688B] p-px text-white" />
    </span>
  )
}

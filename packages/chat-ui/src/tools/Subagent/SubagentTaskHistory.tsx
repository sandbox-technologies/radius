import * as React from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { ToolItem } from '@inspector/chat-core'

import { normalizeCodeFencesShared } from '../../helpers/markdownHelpers'
import { formatDurationShort } from '../../helpers/streamingTextUtils'
import { useToolHostContext } from '../ToolHostContext'

export type SubagentTaskHistoryEntry = NonNullable<ToolItem['contentHistory']>[number]

/**
 * What a legacy `task` subagent did (its thinking, tool lines and replies),
 * shown when its row is expanded. Newer subagents have their own transcript
 * page instead.
 */
export function SubagentTaskHistory({ entries }: { entries: SubagentTaskHistoryEntry[] }) {
  const { compactMarkdownComponents } = useToolHostContext()
  return (
    <div className="flex max-h-64 max-w-[min(56rem,calc(100vw-10rem))] flex-col gap-1.5 overflow-y-auto text-sm leading-5">
      {entries.map((entry, index) => {
        if (entry.type === 'text') {
          return (
            <div key={index} className="text-(--chat-message-text)">
              <ReactMarkdown remarkPlugins={[remarkGfm]} components={compactMarkdownComponents}>
                {normalizeCodeFencesShared(entry.content)}
              </ReactMarkdown>
            </div>
          )
        }
        if (entry.type === 'thinking') {
          const duration = entry.startedAtMs && entry.completedAtMs
            ? formatDurationShort(entry.completedAtMs - entry.startedAtMs)
            : undefined
          return (
            <div key={index}>
              <div>{duration ? `Thought for ${duration}` : 'Thought'}</div>
              <div className="whitespace-pre-wrap border-l border-(--chat-surface-border) pl-3 text-xs">{entry.content}</div>
            </div>
          )
        }
        return <div key={index} className="whitespace-pre-wrap break-words">{entry.content}</div>
      })}
    </div>
  )
}

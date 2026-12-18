import * as React from 'react'

import { EditToolPresentation } from '../Edit/Presentation'
import { WriteToolPresentation } from './Presentation'
import { detectLanguageFromPath } from '../../agent-items/languageIcon'
import { ChatPathIcon } from '../../components/ChatPathIcon'
import { normalizeLanguage } from '../../helpers/diffUtils'
import {
  bytesWrittenFromToolContent,
  getFileName,
  mergeToolResultDetails,
  singleFileSuccess,
  toolContentToString,
} from '../../helpers/toolViewUtils'
import type { ToolItem } from '@inspector/chat-core'
import { useToolHostContext } from '../ToolHostContext'

const WRITE_DIFF_FILE_NAME_CLASS_NAME =
  'inline-flex min-w-0 max-w-[min(24rem,50vw)] truncate text-left font-normal text-(--theme-fg-muted) no-underline hover:text-(--theme-fg-muted) hover:no-underline'

export const WriteTool: React.FC<{
  item: ToolItem
  payload: any
  nestedInSharedHeading?: boolean
}> = ({ item, payload, nestedInSharedHeading = false }) => {
  const { isGlobalStreaming, renderOpenInEditor, workspacePath, shimmerStyle } = useToolHostContext()
  const active = (item.status === 'started' || item.status === 'streaming') && isGlobalStreaming
  const wasCancelled = item.status === 'cancelled' || ((item.status === 'started' || item.status === 'streaming') && !isGlobalStreaming)
  const success = payload?.result?.success
  const details = mergeToolResultDetails(success)
  const change = details && typeof details === 'object' ? singleFileSuccess(details as Record<string, unknown>) : undefined
  const error = payload?.result?.error ?? payload?.error
  const args = payload?.args ?? {}
  const path =
    change?.path ??
    args?.path ??
    args?.file_path ??
    args?.filePath ??
    ''
  const bytesWritten =
    typeof change?.bytes_written === 'number'
      ? change.bytes_written
      : bytesWrittenFromToolContent(change?.content)
  const isNewFile = change?.kind !== 'modify'
  const diffContent = toolContentToString(change?.patch)
  const afterContent = diffContent ? '' : toolContentToString(args.content)

  const fileName = React.useMemo(() => getFileName(path), [path])
  const language = React.useMemo(() => normalizeLanguage(detectLanguageFromPath(path)), [path])
  const leading = <ChatPathIcon path={path} />

  if (!active && !wasCancelled && !error && (diffContent || afterContent)) {
    return (
      <EditToolPresentation
        active={false}
        wasCancelled={false}
        hasError={false}
        fileName={fileName || 'file'}
        newFile={isNewFile}
        diffContent={diffContent}
        newContent={afterContent}
        language={language}
        linesAdded={typeof change?.linesAdded === 'number' ? change.linesAdded : undefined}
        linesRemoved={typeof change?.linesRemoved === 'number' ? change.linesRemoved : undefined}
        replacements={typeof change?.replacements === 'number' ? change.replacements : undefined}
        shimmerStyle={shimmerStyle}
        leading={leading}
        fileNameSlot={
          path && renderOpenInEditor
            ? renderOpenInEditor(path, {
                workspacePath,
                variant: 'link',
                showLabel: true,
                className: WRITE_DIFF_FILE_NAME_CLASS_NAME,
                children: fileName || 'file',
              })
            : undefined
        }
        debugFilePath={String(path)}
        embeddedInDisclosure={nestedInSharedHeading}
      />
    )
  }

  return (
    <WriteToolPresentation
      active={active}
      wasCancelled={wasCancelled}
      hasError={Boolean(error)}
      fileName={fileName || undefined}
      bytesWritten={bytesWritten}
      isNewFile={isNewFile}
      shimmerStyle={shimmerStyle}
      leading={leading}
    />
  )
}

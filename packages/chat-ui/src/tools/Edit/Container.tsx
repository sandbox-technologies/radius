import * as React from 'react'

import { EditToolPresentation } from './Presentation'
import { detectLanguageFromPath } from '../../agent-items/languageIcon'
import { ChatPathIcon } from '../../components/ChatPathIcon'
import { normalizeLanguage } from '../../helpers/diffUtils'
import {
  deriveFileResultViewModel,
  deriveIsNewFile,
  extractFileResults,
  fileContentFromToolContent,
  getFileName,
  mergeToolResultDetails,
  toolContentToString,
} from '../../helpers/toolViewUtils'
import type { ToolItem } from '@inspector/chat-core'
import { useToolHostContext } from '../ToolHostContext'

const EDIT_DIFF_ACTION_CLASS_NAME =
  'inline-flex size-5 items-center justify-center rounded text-(--browser-chrome-icon) transition-colors hover:bg-black/5 hover:text-(--chat-message-text) dark:hover:bg-white/10'
const EDIT_DIFF_FILE_NAME_CLASS_NAME =
  'inline-flex min-w-0 max-w-[min(24rem,50vw)] truncate text-left font-normal text-(--theme-fg-muted) no-underline hover:text-(--theme-fg-muted) hover:no-underline'

export const EditTool: React.FC<{
  item: ToolItem
  payload: any
  nestedInSharedHeading?: boolean
}> = ({ item, payload, nestedInSharedHeading = false }) => {
  const { isGlobalStreaming, renderOpenInEditor, workspacePath, shimmerStyle } = useToolHostContext()
  const active = (item.status === 'started' || item.status === 'streaming') && isGlobalStreaming
  const wasCancelled =
    item.status === 'cancelled' ||
    ((item.status === 'started' || item.status === 'streaming') && !isGlobalStreaming)

  const result = payload && typeof payload === 'object' ? payload.result : undefined
  const success = result && typeof result === 'object' ? result.success : undefined
  const successView = mergeToolResultDetails(success) as Record<string, any> | undefined
  const error =
    (result && typeof result === 'object' ? result.error : undefined) ??
    (payload && typeof payload === 'object' ? payload.error : undefined)
  const args = payload && typeof payload === 'object' ? (payload.args ?? {}) : {}
  const streamingOutput = toolContentToString(payload?.streamingOutput)

  const path =
    (successView && typeof successView === 'object' ? successView.path : undefined) ??
    args?.path ??
    args?.file_path ??
    ''

  const diffContent = React.useMemo(
    () => toolContentToString(successView?.patch) || toolContentToString(successView?.diffString) || toolContentToString(successView?.diff),
    [successView?.patch, successView?.diffString, successView?.diff],
  )
  const beforeContent = toolContentToString(successView?.beforeFullFileContent)
  const afterContent =
    toolContentToString(successView?.afterFullFileContent) ||
    fileContentFromToolContent(successView?.content) ||
    toolContentToString(args?.content)
  const fileResults = extractFileResults(successView)

  const fileName = React.useMemo(() => getFileName(path), [path])
  const language = React.useMemo(() => normalizeLanguage(detectLanguageFromPath(path)), [path])
  const canOpenInEditor = Boolean(path && renderOpenInEditor)

  if (fileResults.length > 0) {
    return (
      <div className="space-y-1.5">
        {fileResults.map((fileSuccess, index) => {
          const view = deriveFileResultViewModel(fileSuccess, index)
          const childFileName = getFileName(view.filePath) || 'file'

          return (
            <EditToolPresentation
              key={view.filePath}
              active={active}
              wasCancelled={wasCancelled}
              hasError={Boolean(error)}
              fileName={childFileName}
              newFile={view.isNewFile}
              diffContent={view.diffContent}
              oldContent={view.beforeContent}
              newContent={view.afterContent}
              streamingOutput=""
              language={normalizeLanguage(detectLanguageFromPath(view.filePath))}
              linesAdded={view.linesAdded}
              linesRemoved={view.linesRemoved}
              replacements={view.replacements}
              shimmerStyle={shimmerStyle}
              leading={
                <ChatPathIcon path={view.filePath} />
              }
              actionSlot={
                renderOpenInEditor
                  ? renderOpenInEditor(view.filePath, {
                      workspacePath,
                      variant: 'button',
                      size: 'sm',
                      showLabel: false,
                      className: EDIT_DIFF_ACTION_CLASS_NAME,
                    })
                  : undefined
              }
              fileNameSlot={
                renderOpenInEditor
                  ? renderOpenInEditor(view.filePath, {
                      workspacePath,
                      variant: 'link',
                      showLabel: true,
                      className: EDIT_DIFF_FILE_NAME_CLASS_NAME,
                      children: childFileName,
                    })
                  : undefined
              }
              debugFilePath={view.filePath}
              embeddedInDisclosure={nestedInSharedHeading}
            />
          )
        })}
      </div>
    )
  }

  return (
    <EditToolPresentation
      active={active}
      wasCancelled={wasCancelled}
      hasError={Boolean(error)}
      fileName={fileName || 'file'}
      newFile={deriveIsNewFile(beforeContent, afterContent, successView?.newFile)}
      diffContent={diffContent}
      oldContent={beforeContent}
      newContent={afterContent}
      streamingOutput={streamingOutput}
      language={language}
      linesAdded={successView?.linesAdded}
      linesRemoved={successView?.linesRemoved}
      replacements={successView?.replacements}
      shimmerStyle={shimmerStyle}
      leading={
        <ChatPathIcon path={path} />
      }
      actionSlot={
        canOpenInEditor && renderOpenInEditor
          ? renderOpenInEditor(path, {
              workspacePath,
              variant: 'button',
              size: 'sm',
              showLabel: false,
              className: EDIT_DIFF_ACTION_CLASS_NAME,
            })
          : undefined
      }
      fileNameSlot={
        canOpenInEditor && renderOpenInEditor
          ? renderOpenInEditor(path, {
              workspacePath,
              variant: 'link',
              showLabel: true,
              className: EDIT_DIFF_FILE_NAME_CLASS_NAME,
              children: fileName || 'file',
            })
          : undefined
      }
      debugFilePath={String(path)}
      embeddedInDisclosure={nestedInSharedHeading}
    />
  )
}

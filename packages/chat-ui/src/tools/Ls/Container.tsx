import * as React from 'react'

import { ToolDisclosureView } from '../../ToolDisclosureView'
import { ChatPathIcon } from '../../components/ChatPathIcon'
import type { ToolItem } from '@inspector/chat-core'
import { getDirectoryName } from '../helpers'
import { ShimmerText } from '../ShimmerText'
import { useToolHostContext } from '../ToolHostContext'

export const TreeNode: React.FC<{ node: any; basePath: string; depth: number }> = ({ node, basePath, depth }) => {
  const indent = ' '.repeat(depth * 2)
  const name = depth === 0 ? '.' : (node.absPath ?? '').replace(basePath, '').replace(/^\/?/, '') || '.'

  return (
    <div className="whitespace-pre">
      <div className="flex items-center gap-0.5">
        {indent && <span>{indent}</span>}
        <ChatPathIcon path={name} kind="open-folder" className="size-3.5" />
        {name}/
      </div>
      {node.childrenFiles?.map((file: any) => {
        const filePath = `${node.absPath}/${file.name}`
        return (
          <div key={`${node.absPath}-${file.name}`} className="flex items-center">
            <span className="whitespace-pre">{indent}  </span>
            <ChatPathIcon path={filePath} className="size-3.5" />
            <span className="ml-0.5">{file.name}</span>
          </div>
        )
      })}
      {node.childrenDirs?.map((dir: any) => (
        <TreeNode key={dir.absPath} node={dir} basePath={basePath} depth={depth + 1} />
      ))}
    </div>
  )
}

export const GlobFileList: React.FC<{ files: string[] }> = ({ files }) => {
  return (
    <div className="whitespace-pre">
      {files.map((filePath, index) => {
        return (
          <div key={`${filePath}-${index}`} className="flex items-center">
            <ChatPathIcon path={filePath} className="size-3.5" />
            <span className="ml-0.5">{filePath}</span>
          </div>
        )
      })}
    </div>
  )
}

export const LsTool: React.FC<{ item: ToolItem; payload: any }> = ({ item, payload }) => {
  const { isGlobalStreaming } = useToolHostContext()
  const active = (item.status === 'started' || item.status === 'streaming') && isGlobalStreaming
  const success = payload?.result?.success
  const root = success?.root ?? success?.directoryTreeRoot

  const pattern = payload?.args?.pattern ?? payload?.args?.globPattern ?? payload?.args?.glob_pattern

  let globFiles: string[] = []
  let isGlobFormat = false

  if (!root) {
    if (Array.isArray(success?.files)) {
      globFiles = success.files
      isGlobFormat = true
    } else if (typeof success === 'string' && success.includes('/')) {
      globFiles = success.split('\n').filter((f: string) => f.trim().length > 0)
      isGlobFormat = globFiles.length > 0
    }
  }

  const globPath =
    success?.path ??
    payload?.args?.targetDirectory ??
    payload?.args?.path ??
    payload?.args?.target_directory ??
    '.'

  const hasResultData = root || isGlobFormat

  let basePath = isGlobFormat ? globPath : (root?.absPath ?? globPath)
  if (basePath === '.' && globFiles.length > 0) {
    const firstFile = globFiles[0]
    if (firstFile && firstFile.startsWith('/')) {
      const pathParts = firstFile.split('/')
      const projectIdx = pathParts.findIndex(
        (p) => p === 'src' || p === 'app' || p === 'lib' || p === 'components',
      )
      if (projectIdx > 0) {
        basePath = pathParts.slice(0, projectIdx).join('/')
      }
    }
  }

  const directoryName = getDirectoryName(basePath)

  const countFiles = (node: any): number => {
    if (!node) return 0
    let count = node.childrenFiles?.length ?? 0
    node.childrenDirs?.forEach((dir: any) => {
      count += countFiles(dir)
    })
    return count
  }
  const totalFiles = isGlobFormat ? globFiles.length : (root ? countFiles(root) : 0)
  const title = active ? (isGlobFormat ? 'Finding' : 'Listing') : (isGlobFormat ? 'Found' : 'Listed')

  const activeDescription = pattern
    ? `matching ${pattern}`
    : (directoryName !== '.' ? directoryName : 'files')

  if (active && !hasResultData) {
    return (
      <ToolDisclosureView
        active={true}
        activeLabel={
          <ShimmerText>
            {pattern ? 'Finding files' : 'Listing'} {activeDescription}
          </ShimmerText>
        }
        summaryLabel={null}
        className="flex items-baseline gap-1 text-xs"
      />
    )
  }

  if (!hasResultData) {
    let fallbackDescription: string
    if (pattern) {
      fallbackDescription = `files matching ${pattern}`
    } else if (directoryName && directoryName !== '.') {
      fallbackDescription = directoryName
    } else if (basePath && basePath !== '.') {
      fallbackDescription = basePath
    } else {
      fallbackDescription = 'files'
    }

    return (
      <ToolDisclosureView
        active={false}
        activeLabel={null}
        summaryLabel={
          <>
            <span className="text-(--browser-chrome-icon)">Listed</span>
            <span className="text-(--browser-chrome-icon)">{fallbackDescription}</span>
          </>
        }
        className="flex items-baseline gap-1 text-xs text-(--browser-chrome-icon)"
      />
    )
  }

  return (
    <ToolDisclosureView
      active={active}
      activeLabel={
        <ShimmerText>
          {pattern ? 'Finding files' : 'Listing'} {activeDescription}
        </ShimmerText>
      }
      summaryLabel={
        <span>
          <span className="text-(--browser-chrome-icon)">{title}</span>
          {' '}
          <span className="text-(--browser-chrome-icon)">
            {totalFiles} {totalFiles === 1 ? 'file' : 'files'}
            {pattern ? ` matching ${pattern}` : ` in ${directoryName}`}
          </span>
        </span>
      }
      details={
        isGlobFormat ? (
          <GlobFileList files={globFiles} />
        ) : (
          <TreeNode node={root} basePath={basePath} depth={0} />
        )
      }
      className="flex items-baseline gap-1 text-xs text-(--browser-chrome-icon)"
      detailsClassName="mt-2 max-h-64 overflow-auto text-xs text-(--chat-message-text)"
    />
  )
}

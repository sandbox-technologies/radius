import * as React from 'react'

import { cn } from '@inspector/ui'

import { ChatPathIcon } from '../components/ChatPathIcon'

interface TreeNode {
  id: string
  name: string
  comment?: string
  isDirectory: boolean
  children: TreeNode[]
}

export function isFileTreeContent(content: string): boolean {
  if (!content || content.length < 5) return false
  const lines = content.split('\n').filter((line) => line.trim())
  if (lines.length < 2) return false

  let treeLineCount = 0
  let hasTreeChars = false
  let hasDirectoryLikeNames = false

  for (const line of lines) {
    if (/[├└│─┌┐┘┴┬┼]/.test(line)) {
      hasTreeChars = true
      treeLineCount += 1
    } else if (/^\s*([\w.-]+[/]|[\w.-]+\.\w+)/.test(line)) {
      hasDirectoryLikeNames = true
      treeLineCount += 1
    } else if (/^\s*[├└│─|`+\\/]/.test(line) || /^\s+[\w.-]+[/]?\s*(#.*)?$/.test(line)) {
      treeLineCount += 1
    }
  }

  const treeRatio = treeLineCount / lines.length
  return (hasTreeChars && treeRatio > 0.5) || (hasDirectoryLikeNames && treeRatio > 0.7 && lines.length >= 3)
}

function calculateTreeDepth(line: string): { depth: number; cleanName: string } {
  let depth = 0
  let pos = 0
  const treeCharsMatch = line.match(/^([\s│├└─┬┴┼|`+\\/-]*)/)
  if (treeCharsMatch) {
    const treePrefix = treeCharsMatch[1]
    pos = treePrefix.length
    const segments = treePrefix.match(/[├└│|]/g)
    if (segments) {
      depth = segments.length
    } else {
      const leadingSpaces = line.match(/^(\s*)/)
      if (leadingSpaces) {
        depth = Math.floor(leadingSpaces[1].length / 2)
      }
    }
  }

  return {
    depth,
    cleanName: line.substring(pos).replace(/^[\s─-]+/, '').trim(),
  }
}

function isLikelyDirectory(name: string): boolean {
  const commonDirs = new Set([
    'src', 'lib', 'app', 'components', 'pages', 'routes', 'features', 'hooks', 'contexts',
    'utils', 'helpers', 'types', 'models', 'services', 'api', 'assets', 'styles', 'public',
    'static', 'config', 'scripts', 'tests', '__tests__', 'docs', 'build', 'dist', 'out',
    'node_modules', 'packages', 'shared', 'layouts', 'views', 'templates', 'data',
  ])
  const cleanName = name.toLowerCase().replace(/\/$/, '')
  return commonDirs.has(cleanName) || (!name.includes('.') && /^[a-zA-Z_-][a-zA-Z0-9_-]*$/.test(name))
}

function parseFileTree(content: string): TreeNode[] {
  const nodes: TreeNode[] = []
  const stack: Array<{ node: TreeNode; depth: number; path: string }> = []
  let sourceLineNumber = 0

  for (const line of content.split('\n')) {
    sourceLineNumber += 1
    if (!line.trim()) continue
    const { depth, cleanName } = calculateTreeDepth(line)
    if (!cleanName) continue

    let name = cleanName
    let comment: string | undefined
    const commentMatch = name.match(/^(.+?)\s{2,}#?\s*(.+)$/)
    if (commentMatch) {
      name = commentMatch[1].trim()
      comment = commentMatch[2].trim()
    } else {
      const hashMatch = name.match(/^(.+?)\s+#\s*(.*)$/)
      if (hashMatch) {
        name = hashMatch[1].trim()
        comment = hashMatch[2].trim()
      }
    }

    const isDirectory = name.endsWith('/') || isLikelyDirectory(name)
    if (name.endsWith('/')) name = name.slice(0, -1)

    while (stack.length > 0 && stack[stack.length - 1].depth >= depth) {
      stack.pop()
    }

    const parentPath = stack[stack.length - 1]?.path ?? ''
    const nodePath = `${parentPath}/${name}:${sourceLineNumber}`
    const node: TreeNode = { id: nodePath, name, comment, isDirectory, children: [] }

    if (stack.length === 0) {
      nodes.push(node)
    } else {
      stack[stack.length - 1].node.children.push(node)
    }

    if (isDirectory) {
      stack.push({ node, depth, path: nodePath })
    }
  }

  return nodes
}

function IndentGuides({ depth }: { depth: number }) {
  if (depth === 0) return null
  return (
    <span className="flex self-stretch items-stretch">
      {Array.from({ length: depth }).map((_, index) => (
        <span key={index} className="flex items-stretch" style={{ width: '16px', paddingLeft: '7px' }}>
          <span className="w-0 border-l border-neutral-300 dark:border-neutral-600" />
        </span>
      ))}
    </span>
  )
}

function TreeNodeComponent({ node, depth }: { node: TreeNode; depth: number }) {
  const [isExpanded, setIsExpanded] = React.useState(true)
  const hasChildren = node.children.length > 0
  const isExpandable = node.isDirectory && hasChildren
  const rowContent = (
    <>
      <ChatPathIcon
        path={node.name}
        kind={node.isDirectory ? (isExpanded && hasChildren ? 'open-folder' : 'folder') : 'file'}
        className="size-4"
      />
      <span className={cn('shrink-0', node.isDirectory ? 'font-medium text-neutral-800 dark:text-neutral-200' : 'text-neutral-700 dark:text-neutral-300')}>
        {node.name}
      </span>
      {node.comment ? (
        <span className="min-w-0 shrink truncate text-xs italic text-neutral-400 dark:text-neutral-500">
          {node.comment}
        </span>
      ) : null}
    </>
  )

  return (
    <>
      <div className="flex items-stretch overflow-hidden whitespace-nowrap text-sm">
        <IndentGuides depth={depth} />
        {isExpandable ? (
          <button
            type="button"
            aria-expanded={isExpanded}
            aria-label={`${isExpanded ? 'Collapse' : 'Expand'} ${node.name}`}
            className="flex items-center gap-0.5 bg-transparent py-[1px] text-left [font:inherit]"
            onClick={() => setIsExpanded((current) => !current)}
          >
            {rowContent}
          </button>
        ) : (
          <div className="flex items-center gap-0.5 py-[1px]">
            {rowContent}
          </div>
        )}
      </div>

      {hasChildren && isExpanded
        ? node.children.map((child) => (
            <TreeNodeComponent key={child.id} node={child} depth={depth + 1} />
          ))
        : null}
    </>
  )
}

export function FileTreeView({ content }: { content: string }) {
  const tree = React.useMemo(() => parseFileTree(content), [content])
  return (
    <div className="rounded-md border border-neutral-300 bg-white p-3 dark:border-neutral-700 dark:bg-neutral-900">
      {tree.map((node) => (
        <TreeNodeComponent key={node.id} node={node} depth={0} />
      ))}
    </div>
  )
}

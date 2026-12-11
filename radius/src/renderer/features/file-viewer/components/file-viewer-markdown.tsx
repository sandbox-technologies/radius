import * as React from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'

const REMARK_PLUGINS = [remarkGfm]
const COMPONENTS: Components = {
  a: ({ node: _node, href, children, ...props }) => {
    if (href?.startsWith('#')) {
      return (
        <a {...props} href={href} onClick={(event) => {
          // Footnotes scroll within the preview without adding file-viewer history entries.
          event.preventDefault()
          document.getElementById(href.slice(1))?.scrollIntoView({ block: 'nearest' })
        }}>
          {children}
        </a>
      )
    }
    if (href && /^(?:https?:\/\/|mailto:)/i.test(href)) {
      return <a {...props} href={href} target="_blank" rel="noopener noreferrer">{children}</a>
    }
    return <>{children}</>
  },
  // Local documents can be untrusted. Rendering them must not fetch embedded resources.
  img: ({ alt }) => alt ? <span>{alt}</span> : null,
  table: ({ children }) => <div className="file-viewer-markdown-table"><table>{children}</table></div>,
}

export const FileViewerMarkdown = React.memo(function FileViewerMarkdown({
  content,
  truncated,
}: {
  content: string
  truncated: boolean
}) {
  return (
    <article className="file-viewer-markdown" aria-label="Rendered Markdown">
      {truncated ? <p className="file-viewer-markdown-notice">Showing the beginning of this file.</p> : null}
      <ReactMarkdown components={COMPONENTS} remarkPlugins={REMARK_PLUGINS} skipHtml>
        {content}
      </ReactMarkdown>
    </article>
  )
})

import * as React from 'react'
import type { ExtraProps } from 'react-markdown'

export function AssistantParagraph({ node, children, ...props }: React.ComponentProps<'p'> & ExtraProps) {
  const firstChild = node?.children[0]
  if (firstChild?.type === 'element' && firstChild.tagName === 'code') {
    return <>{children}</>
  }
  return <p className="not-first:mt-2.5" {...props}>{children}</p>
}

import * as React from 'react'
import { EditorContent, useEditor } from '@tiptap/react'
import { FileViewerMarkdown } from './file-viewer-markdown'
import { markdownEditorExtensions, prepareMarkdownEditing } from '../lib/file-viewer-markdown-editing'

type MarkdownDraft = NonNullable<ReturnType<typeof prepareMarkdownEditing>>
type MarkdownEditorProps = {
  focusRef: React.Ref<{ focus: () => void }>
  onChange: (readContent: () => string) => void
}

function MarkdownEditor({
  draft,
  focusRef,
  onChange,
}: MarkdownEditorProps & {
  draft: MarkdownDraft
}) {
  const editor = useEditor({
    content: draft.document,
    extensions: markdownEditorExtensions,
    editorProps: {
      attributes: {
        class: 'file-viewer-markdown file-viewer-markdown-editor',
        role: 'textbox',
        'aria-label': 'Markdown editor',
        'aria-multiline': 'true',
      },
      handleClick: (_view, _position, event) => {
        if (!(event.metaKey || event.ctrlKey) || !(event.target instanceof Element)) return false
        const href = event.target.closest('a[href]')?.getAttribute('href')
        if (!href || !/^(?:https?:\/\/|mailto:)/i.test(href)) return false
        window.open(href, '_blank', 'noopener,noreferrer')
        return true
      },
    },
    onUpdate: ({ editor }) => onChange(() => draft.getDraft(editor.getMarkdown())),
  })
  React.useImperativeHandle(focusRef, () => ({
    focus: () => { editor?.view.focus() },
  }), [editor])

  return <EditorContent editor={editor} />
}

export default function FileViewerMarkdownEditor({
  content,
  focusRef,
  onChange,
}: MarkdownEditorProps & {
  content: string
}) {
  // Keep the live editor and its undo history when a new snapshot is saved.
  const [draft] = React.useState(() => prepareMarkdownEditing(content))
  if (!draft) {
    return (
      <>
        <p className="file-viewer-markdown-edit-notice" role="status">
          This document uses Markdown formatting that requires source editing.
        </p>
        <FileViewerMarkdown content={content} truncated={false} />
      </>
    )
  }

  return <MarkdownEditor draft={draft} focusRef={focusRef} onChange={onChange} />
}

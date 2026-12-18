import { connectPageFocus, pageFocus } from '../shared/page-focus'

// No temporary chat UI. When native chrome explicitly focuses a document
// before TipTap loads, let the OS handle paste, dead keys, and IME composition.
let pending: HTMLTextAreaElement | undefined
let composing = false
let submitRequested = false
let release: (() => void) | undefined

export function captureInitialInput(initialFocus: boolean) {
  connectPageFocus()
  release = pageFocus.bind(() => {
    if (!pending) {
      const input = document.createElement('textarea')
      input.style.cssText = 'position:fixed;left:-10000px;width:1px;height:1px'
      input.tabIndex = -1
      input.addEventListener('compositionstart', () => { composing = true })
      input.addEventListener('compositionend', () => { composing = false })
      input.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.shiftKey || composing || event.isComposing) return
        event.preventDefault()
        submitRequested = !!input.value.trim()
      })
      document.body.append(input)
      pending = input
    }
    pending.focus({ preventScroll: true })
    return document.activeElement === pending
  })
  if (initialFocus) pageFocus.requestInitialComposerFocus()
}

export function takeInitialInput(accept: (input: {
  text: string; selectionStart: number; selectionEnd: number; focused: boolean; submitRequested: boolean
}) => void) {
  release?.()
  release = undefined
  const input = pending
  if (!input) return
  const finish = () => {
    pending = undefined
    const focused = document.hasFocus() && document.activeElement === input
    input.remove()
    const submit = submitRequested
    submitRequested = false
    accept({ text: input.value, selectionStart: input.selectionStart, selectionEnd: input.selectionEnd, focused, submitRequested: submit })
  }
  if (composing) input.addEventListener('compositionend', () => queueMicrotask(finish), { once: true })
  else finish()
}

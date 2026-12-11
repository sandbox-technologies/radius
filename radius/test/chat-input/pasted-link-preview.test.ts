import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const tipTapEditorPath = join(
  import.meta.dirname,
  '../../../packages/chat-ui/src/composer/TipTapEditor.tsx',
)
const chatInputPath = join(
  import.meta.dirname,
  '../../../packages/chat-ui/src/composer/ChatInput.tsx',
)
const pastedLinksPath = join(
  import.meta.dirname,
  '../../../packages/chat-ui/src/composer/pastedLinks.ts',
)
const composerLinkMenuPath = join(
  import.meta.dirname,
  '../../../packages/chat-ui/src/composer/ComposerLinkMenu.tsx',
)
const composerLinkDecorationsPath = join(
  import.meta.dirname,
  '../../../packages/chat-ui/src/composer/composerLinkDecorations.ts',
)
const textSelectionToolbarPath = join(
  import.meta.dirname,
  '../../src/renderer/features/chat/components/chat-text-selection-toolbar.tsx',
)
const browserShellCssPath = join(
  import.meta.dirname,
  '../../src/renderer/shared/styles/browser-shell.css',
)
const newtabPagePath = join(
  import.meta.dirname,
  '../../src/renderer/internal-pages/newtab/NewTab.tsx',
)

test('chat input paste renders URL and Markdown link text with link marks', async () => {
  const [editorSource, pastedLinksSource] = await Promise.all([
    readFile(tipTapEditorPath, 'utf8'),
    readFile(pastedLinksPath, 'utf8'),
  ])

  assert.match(pastedLinksSource, /const PASTED_LINK_PATTERN =/)
  assert.match(pastedLinksSource, /function findPastedLinkRanges\(text: string\): PastedLinkRange\[\]/)
  assert.match(pastedLinksSource, /export function parsePastedLinkContent\(text: string\): PastedLinkContent/)
  assert.match(pastedLinksSource, /if \(href\.startsWith\('\/'\) && !href\.startsWith\('\/\/'\)\) return href/)
  assert.match(editorSource, /const linkMark = view\.state\.schema\.marks\.link/)
  assert.match(editorSource, /view\.state\.tr\.insertText\(pastedContent\.text, from, to\)/)
  assert.match(
    editorSource,
    /transaction\.addMark\(\s*from \+ range\.from,\s*from \+ range\.to,\s*linkMark\.create\(\{ href: range\.href \}\),\s*\)/,
  )
  assert.match(editorSource, /transaction = transaction\.removeStoredMark\(linkMark\)/)
  assert.match(editorSource, /onChange\(text\)/)
})

test('chat input and sent user messages style pasted URL marks like links', async () => {
  const [editorSource, source] = await Promise.all([
    readFile(tipTapEditorPath, 'utf8'),
    readFile(browserShellCssPath, 'utf8'),
  ])

  assert.match(
    editorSource,
    /HTMLAttributes:\s*\{\s*'data-chat-composer-link': '',?\s*\}/,
  )
  assert.match(
    source,
    /\[data-chat-input-shell\] \.chat-input-scroll\.ProseMirror a\[data-chat-composer-link\],\s*\.user-message-editor \.chat-input-scroll\.ProseMirror a\[data-chat-composer-link\]\s*\{[\s\S]*color:\s*#339cff;/,
  )
  assert.doesNotMatch(
    source,
    /a\[data-chat-composer-link\][^{]*\{[^}]*text-decoration-style:\s*dotted;/,
  )
  assert.match(
    source,
    /a\[data-chat-composer-link-active\][^{]*\{[^}]*text-decoration-style:\s*dotted;/,
  )
  assert.match(source, /text-decoration-line:\s*underline;/)
  assert.match(source, /text-underline-offset:\s*2px;/)
  assert.match(
    source,
    /\[data-chat-input-shell\] \.chat-input-scroll\.ProseMirror a\[data-chat-composer-link\],\s*\.user-message-editor \.chat-input-scroll\.ProseMirror\[contenteditable='true'\] a\[data-chat-composer-link\]\s*\{[\s\S]*cursor:\s*pointer;/,
  )
  assert.match(
    source,
    /\.user-message-editor \.chat-input-scroll\.ProseMirror:not\(\[contenteditable='true'\]\) a\s*\{[\s\S]*cursor:\s*pointer;/,
  )
  assert.match(
    source,
    /:root\[data-theme='dark'\] \.user-message-editor \.chat-input-scroll\.ProseMirror a\[data-chat-composer-link\],[\s\S]*\.dark \.user-message-editor \.chat-input-scroll\.ProseMirror a\[data-chat-composer-link\]\s*\{[\s\S]*color:\s*#339cff;/,
  )
})

test('chat input retains Markdown link destinations in agent-bound text', async () => {
  const [pastedLinksSource, chatInputSource] = await Promise.all([
    readFile(pastedLinksPath, 'utf8'),
    readFile(chatInputPath, 'utf8'),
  ])

  assert.match(pastedLinksSource, /export function getEditorTextWithMarkdownLinks\(editor: Editor\): string/)
  assert.match(pastedLinksSource, /return `\[\$\{escapeMarkdownLinkLabel\(text\)\}\]\(\$\{escapeMarkdownLinkHref\(href\)\}\)`/)
  assert.match(
    chatInputSource,
    /const text = currentEditor \? getEditorTextWithMarkdownLinks\(currentEditor\) : value/,
  )
})

test('composer file links match chat chrome and expose link actions', async () => {
  const [
    editorSource,
    menuSource,
    decorationsSource,
    cssSource,
    selectionToolbarSource,
  ] = await Promise.all([
    readFile(tipTapEditorPath, 'utf8'),
    readFile(composerLinkMenuPath, 'utf8'),
    readFile(composerLinkDecorationsPath, 'utf8'),
    readFile(browserShellCssPath, 'utf8'),
    readFile(textSelectionToolbarPath, 'utf8'),
  ])

  assert.match(editorSource, /const \{ openLinkHref: hostOpenLinkHref \} = useToolHostContext\(\)/)
  assert.match(editorSource, /enableClickSelection:\s*false/)
  assert.match(editorSource, /<ComposerLinkMenu editor=\{editor\} onOpenLink=\{resolvedOpenLink\} \/>/)
  assert.match(menuSource, />\s*Open link\s*</)
  assert.match(menuSource, />\s*Edit text\s*</)
  assert.match(menuSource, />\s*Edit link\s*</)
  assert.match(menuSource, /if \(onOpenLink\?\.\(target\.href\) !== true\) openWebLinkFallback\(target\.href\)/)
  assert.match(menuSource, /event\.preventDefault\(\)\s*event\.stopPropagation\(\)/)
  assert.match(menuSource, /const centeredLeft = linkCenter - \(menuSize\.width \/ 2\)/)
  assert.match(menuSource, /window\.getComputedStyle\(editor\.view\.dom\)/)
  assert.match(menuSource, /getPropertyValue\('--chat-input-send-bg'\)/)
  assert.match(menuSource, /getPropertyValue\('--chat-input-send-bg-hover'\)/)
  assert.match(menuSource, /getPropertyValue\('--chat-input-send-fg'\)/)
  assert.match(menuSource, /\.\.\.menuThemeStyle,[\s\S]*\.\.\.\(position \?\? \{ left: 0, top: 0, visibility: 'hidden' \}\)/)
  assert.match(menuSource, /border-black\/10 bg-white[\s\S]*dark:border-white\/15 dark:bg-neutral-900/)
  assert.match(selectionToolbarSource, /border-black\/10 bg-white[\s\S]*dark:border-white\/15 dark:bg-neutral-900/)
  assert.match(menuSource, /rounded-md px-2\.5 py-1 text-xs font-medium[\s\S]*dark:hover:bg-white\/10/)
  assert.match(selectionToolbarSource, /rounded-md px-2\.5 py-1 text-xs font-medium[\s\S]*dark:hover:bg-white\/10/)
  assert.match(menuSource, /data-chat-composer-link-editor=""/)
  assert.match(menuSource, /setAttribute\('data-chat-composer-link-active', ''\)/)
  assert.match(menuSource, /removeAttribute\('data-chat-composer-link-active'\)/)
  assert.match(menuSource, /w-\[28rem\][\s\S]*rounded-full[\s\S]*dark:bg-neutral-900/)
  assert.match(
    menuSource,
    /rounded-full bg-\[var\(--chat-input-send-bg\)\] text-\[var\(--chat-input-send-fg\)\][\s\S]*hover:bg-\[var\(--chat-input-send-bg-hover\)\]/,
  )
  assert.match(decorationsSource, /getChatPathIconSources\(filePath, line \? 'file' : undefined\)/)
  assert.match(decorationsSource, /icon\.className = 'chat-composer-file-link-icon chat-path-icon'/)
  assert.match(decorationsSource, /suffix\.textContent = ` \(line \$\{line\}\)`/)
  assert.match(cssSource, /a\[data-chat-composer-link-active\][^{]*\{[^}]*text-decoration-style:\s*dotted;/)
  assert.match(cssSource, /\.chat-composer-file-link-icon\s*\{[^}]*vertical-align:\s*middle;/)
})

test('newtab composer routes web and deep links through browser-shell navigation', async () => {
  const [editorSource, newtabSource] = await Promise.all([
    readFile(tipTapEditorPath, 'utf8'),
    readFile(newtabPagePath, 'utf8'),
  ])

  assert.match(editorSource, /onOpenLink\?: \(href: string\) => boolean/)
  assert.match(editorSource, /const resolvedOpenLink = onOpenLink \?\? hostOpenLinkHref/)
  assert.match(
    newtabSource,
    /resolveChatLinkNavigationTarget\(href, \{\s*workspacePath: projectAttachmentPath \?\? undefined,\s*\}\)/,
  )
  assert.match(
    newtabSource,
    /if \(target\.kind === 'web'\) \{\s*post\('newtab:open-url-in-tab', \{ url: target\.url \}\)\s*\} else \{\s*sendNewtabOpenUrlInSplit\(post, target\.url\)/,
  )
  assert.match(newtabSource, /onOpenLink=\{handleOpenComposerLink\}/)
})

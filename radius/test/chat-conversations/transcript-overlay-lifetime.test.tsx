import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import ts from 'typescript'

test('transcript keeps its mounted node when the start and loading overlays change', async () => {
  const path = '../../src/renderer/internal-pages/chat/use-chat-transcript.tsx'
  const source = readFileSync(new URL(path, import.meta.url), 'utf8')
  const ast = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)
  let expression: ts.Expression | undefined
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'surfaceMessagesContent') {
      expression = node.initializer
    }
    ts.forEachChild(node, visit)
  }
  visit(ast)
  assert.ok(expression)
  const fragment = new vm.Script(ts.transpileModule(expression.getText(ast), {
    compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 },
  }).outputText)
  const dom = new JSDOM('<div id="root"></div>')
  const globals = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  const previous = { window: globals.window, document: globals.document, IS_REACT_ACT_ENVIRONMENT: globals.IS_REACT_ACT_ENVIRONMENT }
  Object.assign(globals, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
  const node = document.getElementById('root')!
  const root = createRoot(node)
  const render = async (start: boolean, resolving: boolean, error = false, messages = 0, runs = 0) => {
    const tree = fragment.runInNewContext({
      React, messagesContent: <section>history</section>,
      startScreenContent: start ? <aside>start</aside> : null,
      InternalPageLoading: () => <span>loading</span>,
      shouldRenderStartOverlay: start, isResolvingExistingChat: resolving, visibleError: error,
      userMessageEntries: Array(messages), visibleTranscriptAgentRuns: Array(runs),
    })
    await act(async () => { root.render(tree) })
  }
  try {
    await render(true, true)
    assert.equal(node.textContent, 'historystart')
    const history = node.querySelector('section')!
    history.scrollTop = 137
    await render(false, true)
    assert.equal(node.textContent, 'historyloading')
    assert.equal(node.querySelector('span')?.parentElement?.classList.contains('pointer-events-none'), true)
    for (const args of [[false, true, true], [false, true, false, 1], [false, true, false, 0, 1], [false, false]] as const) {
      const [start, resolving, error, messages, runs] = args
      await render(start, resolving, error, messages, runs)
      assert.equal(node.textContent, 'history')
      assert.equal(node.querySelector('section'), history)
      assert.equal(history.scrollTop, 137)
    }
  } finally {
    await act(async () => { root.unmount() })
    dom.window.close()
    Object.assign(globals, previous)
  }
})

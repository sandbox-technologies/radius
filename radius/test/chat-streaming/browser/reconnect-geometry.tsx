/// <reference types="vite/client" />
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import type { AgentRunEntry } from '@inspector/chat-core'
import { ChatScrollableTranscript } from '../../../../packages/chat-ui/src/shells/ChatScrollableTranscript'
import { SystemNoticeView } from '../../../../packages/chat-ui/src/components/SystemNoticeView'
import {
  buildChatTurnLayoutPlan,
} from '../../../../packages/chat-ui/src/shells/chatTurnDeterministicLayout'
import '../../../src/renderer/shared/styles/browser-shell.css'

const root = createRoot(document.getElementById('root')!)
const selector = (part: string) => `[data-streaming-style-part="worked-disclosure-${part}"]`

async function measure(mode: 'active' | 'collapsed', width: number) {
  const run: AgentRunEntry = {
    key: 'run', runId: 'run', turnIndex: 0,
    items: [1, 2, 3, 4].map((attempt) => ({
      kind: 'system', key: `reconnect-${attempt}`, runId: 'run', level: 'info',
      display: 'status', presentation: 'reconnecting',
      // Exercise truncation as well as the usual short retry label.
      message: attempt === 2 ? 'Reconnecting to the provider… '.repeat(12) : `Reconnecting… ${attempt}/5`,
    })),
  }
  const layout = buildChatTurnLayoutPlan([run], width)
  flushSync(() => root.render(
    <div key={`${mode}-${width}`} style={{ width, height: 600, display: 'flex', flexDirection: 'column' }}>
      <ChatScrollableTranscript
        userMessageEntries={[{ key: 'user', turnIndex: 0, messageIndex: 0, text: 'Retry', sentAt: 1 }]}
        agentRunEntries={[run]}
        renderUserMessage={() => null}
        renderAgentItem={(item) => item.kind === 'system' ? <SystemNoticeView item={item} /> : null}
        visualStyle="inline-start"
        isStreaming={mode === 'active'}
        suppressEmptyState
      />
    </div>,
  ))
  await document.fonts.ready
  // Let the transcript's layout effects and ResizeObservers settle.
  for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame)
  const rows = [...document.querySelectorAll<HTMLElement>(selector('pinned'))]
  const lines = rows.map((row) => row.querySelector<HTMLElement>(
    '[data-streaming-style-part="reconnecting-status"]',
  ) ?? row.firstElementChild!.firstElementChild as HTMLElement)
  return {
    mode, width,
    title: document.querySelector(selector('title'))?.textContent ?? null,
    expanded: document.querySelector(selector('button'))?.getAttribute('aria-expanded'),
    expectedHeights: layout.blocks.flatMap((block) => block.workSegmentHeights ?? []),
    rowHeights: rows.map((row) => row.getBoundingClientRect().height),
    lineHeights: lines.map((line) => line.getBoundingClientRect().height),
    gaps: lines.map((line, index) => line.getBoundingClientRect().top
      - (index === 0 ? rows[index].previousElementSibling! : lines[index - 1]).getBoundingClientRect().bottom),
  }
}

// Electron awaits this promise; the same fixture can also be opened in a browser.
Object.assign(window, {
  reconnectGeometryResults: (async () => {
    const results: Awaited<ReturnType<typeof measure>>[] = []
    for (const width of [320, 640]) {
      for (const mode of ['active', 'collapsed'] as const) {
        results.push(await measure(mode, width))
      }
    }
    return results
  })(),
})

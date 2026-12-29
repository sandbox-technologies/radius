// @vitest-environment jsdom

import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { ToolItem } from '@inspector/chat-core'

import { CappedPre } from '../../tools/CappedPre'
import { BashLsTool } from '../../tools/BashLs/Container'
import { ContextUsageIndicator, ContextUsageIndicatorMini } from '../ContextUsageIndicator'

const MB = 1024 * 1024

describe('size and token labels move to the next unit instead of showing 1024 or 1000', () => {
  it('Show full output', () => {
    const label = (length: number) => renderToStaticMarkup(
      <CappedPre text={'x'.repeat(length)} capOptions={{ thresholdChars: 10, headChars: 4, tailChars: 4 }} />,
    )
    expect(label(1023)).toContain('Show full output (1023 B)')
    expect(label(1024)).toContain('Show full output (1 KB)')
    expect(label(MB - 600)).toContain('Show full output (1023 KB)')
    expect(label(MB - 1)).toContain('Show full output (1.0 MB)')
    expect(label(MB)).toContain('Show full output (1.0 MB)')
  })

  it('context usage tokens', () => {
    const state = (tokensUsed: number) => ({
      tokensUsed,
      tokenLimit: 1_000_000,
      percentageRemaining: 100 - tokensUsed / 10_000,
      source: 'provider' as const,
    })
    const full = renderToStaticMarkup(<ContextUsageIndicator contextState={state(999_600)} />)
    expect(full).toContain('1.0m / 1.0m tokens')
    expect(full).not.toContain('1000k')
    expect(renderToStaticMarkup(<ContextUsageIndicator contextState={state(999_400)} />)).toContain('999k / 1.0m tokens')
    expect(renderToStaticMarkup(<ContextUsageIndicatorMini contextState={state(999_600)} />)).not.toContain('1000k')
  })

  it('ls -l sizes', () => {
    const item: ToolItem = {
      kind: 'tool', key: 'ls', runId: 'run', callId: 'ls',
      label: 'Command', status: 'completed', toolName: 'Bash',
    }
    const row = (size: number, name: string) => `-rw-r--r--  1 me  staff  ${size} Dec 25 10:30 ${name}`
    const stdout = [
      row(1023, 'a.txt'),
      row(MB - 1, 'b.bin'),
      row(1024 * MB - 1, 'c.iso'),
    ].join('\n')
    const html = renderToStaticMarkup(
      <BashLsTool item={item} payload={{ args: { command: 'ls -l' }, result: { success: { stdout } } }} />,
    )
    expect(html).toContain('>1023B<')
    expect(html).toContain('>1.0M<')
    expect(html).toContain('>1.0G<')
    expect(html).not.toContain('1024K')
    expect(html).not.toContain('1024.0M')
  })
})

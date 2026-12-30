// @vitest-environment jsdom

import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { ToolItem } from '@inspector/chat-core'
vi.mock('@lobehub/icons', () => ({ Claude: () => null }))
vi.mock('../brandMarks', () => ({ brandMarkFor: () => () => null }))

import { CodexReadTool } from '../CodexRead/Container'
import { ToolHostProvider } from '../ToolHostContext'
import { CodexSearchTool } from '../CodexSearch/Container'
import { CodexLsTool } from '../CodexLs/Container'
import { BashLsTool } from '../BashLs/Container'
import { FindTool } from '../Find/Container'
import { SharedInterleavedExploreView } from '../../agent-items/SharedInterleavedExploreView'
import { StandaloneCommandRow } from '../../agent-items/StandaloneCommandRow'
import { isBashFindCommand, isBashLsCommand } from '../helpers'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const item: ToolItem = {
  kind: 'tool', key: 'command', runId: 'run', callId: 'command',
  label: 'Command', status: 'completed', toolName: 'CodexCommandExec',
}

it('reads output only when a completed read displays its line count', async () => {
  const container = document.createElement('div')
  const root = createRoot(container)
  const read = vi.fn(() => 'first\nsecond')
  const render = (command: string, status: ToolItem['status']) => act(async () => root.render(
    <ToolHostProvider value={{ isGlobalStreaming: true, pendingMcpToolCalls: [], approvalMode: 'run_everything' }}>
      <CodexReadTool item={{ ...item, status }} payload={{ args: { command }, get streamingOutput() { return read() } }} />
    </ToolHostProvider>,
  ))
  try {
    await render('cat example.txt', 'streaming')
    await render('head -n 2 example.txt', 'completed')
    expect(read).not.toHaveBeenCalled()
    await render('cat example.txt', 'completed')
    expect(read).toHaveBeenCalled()
    expect(container.textContent).toContain('2 lines')
  } finally {
    await act(async () => root.unmount())
  }
})

const cases = [
  { name: 'read', Tool: CodexReadTool, command: 'cat example.txt', early: 'EARLY\n', late: 'LATE\n', summary: '2 lines', fallback: '1 line' },
  { name: 'search', Tool: CodexSearchTool, command: 'rg -n needle .', early: 'early.ts:1:needle\n', late: 'late.ts:2:needle\n', summary: '2 matches in 2 files', fallback: '1 match in 1 file' },
  { name: 'list', Tool: CodexLsTool, command: 'ls .', early: 'early.ts\n', late: 'late.ts\n', summary: '2 files', fallback: '1 file' },
]

it('shows file artwork on successful find results and distinguishes folders from extensionless files in listings', async () => {
  const container = document.createElement('div')
  const root = createRoot(container)
  const iconKinds = () => Array.from(container.querySelectorAll('[data-chat-path-icon]'), icon =>
    icon.getAttribute('data-chat-path-icon'))
  try {
    await act(async () => root.render(
      <FindTool item={item} payload={{ result: { success: { stdout: './src/App.tsx\n' } } }} />,
    ))
    expect(container.textContent).toContain('App.tsx')
    expect(iconKinds()).toEqual(['file'])
    const fileNames = ['LICENSE', 'build@', 'notes=', '100%']
    const stdout = ['src/', ...fileNames].join('\n')
    await act(async () => root.render(
      <CodexLsTool item={item} payload={{ args: { command: 'ls -F .' }, result: { success: { stdout } } }} />,
    ))
    const renderedNames = Array.from(container.querySelectorAll('[data-chat-path-icon]'), icon =>
      icon.nextElementSibling?.textContent)
    expect(renderedNames).toEqual(['src', ...fileNames])
    expect(iconKinds()).toEqual(['folder', 'file', 'file', 'file', 'file'])
  } finally {
    await act(async () => root.unmount())
  }
})

it('names the directory Codex reported instead of re-reading flags, quotes or pipes', async () => {
  const container = document.createElement('div')
  const root = createRoot(container)
  const render = (args: Record<string, unknown>) => act(async () => root.render(
    <CodexLsTool item={item} payload={{ args, result: { success: { stdout: 'a.ts\nb.ts\n' } } }} />,
  ))
  try {
    await render({ command: 'ls -l --color=never src', path: 'src' })
    expect(container.textContent).toContain('2 files in src')
    await render({ command: 'ls -la "My Folder"', path: 'My Folder' })
    expect(container.textContent).toContain('2 files in My Folder')
    await render({ command: 'ls -la docs | head -20', path: 'docs' })
    expect(container.textContent).toContain('2 files in docs')
    // Without a reported path the command is still read as before.
    await render({ command: 'ls -la lib' })
    expect(container.textContent).toContain('2 files in lib')
  } finally {
    await act(async () => root.unmount())
  }
})

it('Claude child shell rows render retained text results and error messages', async () => {
  const container = document.createElement('div')
  const root = createRoot(container)
  const child = { ...item, toolName: 'Bash' }
  try {
    await act(async () => root.render(<StandaloneCommandRow item={{ ...child, payload: { args: { command: 'run-child' }, result: { success: { text: 'CHILD_OUTPUT' } } } }} isStreaming={false} />))
    await act(async () => (container.querySelector('button') as HTMLButtonElement).click())
    expect(container.textContent).toContain('CHILD_OUTPUT')
    expect(container.textContent).not.toContain('No output')
    await act(async () => root.render(<StandaloneCommandRow item={{ ...child, status: 'failed', payload: { args: { command: 'missing-command' }, result: { error: { message: 'COMMAND_NOT_FOUND' } } } }} isStreaming={false} />))
    expect(container.textContent).toContain('COMMAND_NOT_FOUND')
    await act(async () => root.render(<BashLsTool item={child} payload={{ args: { command: 'ls .' }, result: { success: { text: 'first.ts\nsecond.ts\n' } } }} />))
    expect(container.textContent).toContain('2 files')
  } finally { await act(async () => root.unmount()) }
})

it('the grouped child transcript exposes Claude output when its command is expanded', async () => {
  const container = document.createElement('div')
  const root = createRoot(container)
  const child: ToolItem = { ...item, toolName: 'Bash', tool: { kind: 'terminal', protocol: 'bash', isExploreLike: false, command: 'run-child' },
    payload: { args: { command: 'run-child' }, result: { success: { text: 'CAPTURED_CHILD_STDOUT' } } } }
  try {
    await act(async () => root.render(<SharedInterleavedExploreView item={{ kind: 'interleaved-explore', key: 'group', runId: 'run', items: [child], isActive: false }} isStreaming={false} />))
    await act(async () => (container.querySelector('button') as HTMLButtonElement).click())
    const disclosure = container.querySelector('[data-streaming-style-part="interleaved-command-title"]') as HTMLButtonElement | null
    if (disclosure) await act(async () => disclosure.click())
    expect(container.textContent).toContain('CAPTURED_CHILD_STDOUT')
    expect(container.textContent).not.toContain('No output')
  } finally { await act(async () => root.unmount()) }
})

for (const { name, Tool, command, early, late, summary, fallback } of cases) {
  it(`${name} uses the completed aggregate when the stream missed the prefix`, async () => {
    const container = document.createElement('div')
    const root = createRoot(container)
    try {
      await act(async () => root.render(<Tool item={item} payload={{ args: { command }, streamingOutput: late, result: { success: { command, stdout: early + late } } }} />))
      expect(container.textContent).toContain(summary)
      // Interrupted/legacy streams without a final aggregate still retain output.
      await act(async () => root.render(<Tool item={item} payload={{ args: { command }, streamingOutput: late }} />))
      expect(container.textContent).toContain(fallback)
      // An authoritative empty result must not resurrect stale streamed rows.
      await act(async () => root.render(<Tool item={item} payload={{ args: { command }, streamingOutput: late, result: { success: { command, stdout: '' } } }} />))
      expect(container.textContent).not.toContain(fallback)
    } finally {
      act(() => root.unmount())
    }
  })
}

it.each([
  ['head -n 50 src/app.ts', 'Readapp.tslines 1-50'],
  ["/bin/zsh -lc 'tail -n 20 logs/server.log'", 'Readserver.log'],
  ["nl -ba src/app.ts | sed -n '1,120p'", 'Readapp.tslines 1-120'],
  ["sed -n '1,40p' a.ts && sed -n '1,40p' b.ts", 'Reada.tslines 1-40'],
  ['head -c 200 notes.md', 'Readnotes.md1 line'],
  ["sed -n -e '5,9p' src/util.ts", 'Readutil.tslines 5-9'],
  ['cat README.md', 'ReadREADME.md1 line'],
  ["sed -n '1p;2p' src/app.ts", 'Readapp.ts1 line'],
  ['command cat README.md', 'ReadREADME.md1 line'],
  ['env LC_ALL=C cat README.md', 'ReadREADME.md1 line'],
  ['cat < README.md', 'ReadREADME.md1 line'],
  ['head --lines 20 README.md', 'ReadREADME.mdlines 1-20'],
  ['cat README.md 2>/dev/null', 'ReadREADME.md1 line'],
  ["cat <<'EOF'\nhello\nEOF", 'Readfile1 line'],
])('read card names the file for %s', async (command, label) => {
  const container = document.createElement('div')
  const root = createRoot(container)
  try {
    await act(async () => root.render(
      <CodexReadTool item={item} payload={{ args: { command }, result: { success: { command, stdout: 'one line' } } }} />,
    ))
    expect(container.textContent).toBe(label)
  } finally {
    act(() => root.unmount())
  }
})

it('read card uses the path codex sends before parsing the command', async () => {
  const container = document.createElement('div')
  const root = createRoot(container)
  const args = { command: "sed -n '1,40p' \"$(git ls-files | head -1)\"", path: '/repo/src/app.ts' }
  try {
    await act(async () => root.render(
      <CodexReadTool item={item} payload={{ args, result: { success: { stdout: 'one line' } } }} />,
    ))
    expect(container.textContent).toBe('Readapp.tslines 1-40')
  } finally {
    act(() => root.unmount())
  }
})

it('search card uses the query codex sends before parsing the command', async () => {
  const container = document.createElement('div')
  const root = createRoot(container)
  const args = { command: 'rg -n "$(cat pattern.txt)" src', query: 'needle' }
  try {
    await act(async () => root.render(
      <CodexSearchTool item={item} payload={{ args, result: { success: { stdout: 'src/a.ts:1:needle\n' } } }} />,
    ))
    expect(container.textContent).toContain('"needle"')
  } finally {
    act(() => root.unmount())
  }
})

const withCommand = (command: string) => ({ args: { command } })

it('sends piped, chained and redirected ls commands to the plain command row', () => {
  for (const command of [
    'ls | wc -l',
    'ls -la src | head -20',
    'ls src && cat package.json',
    'ls src || echo missing',
    'ls src; npm test',
    'ls src > files.txt',
    'ls src &> files.txt',
    'ls src >&2',
    'ls src &',
    "bash -lc 'ls | wc -l'",
  ]) expect(isBashLsCommand(withCommand(command)), command).toBe(false)
})

it('keeps plain ls commands, including ones that only silence stderr', () => {
  for (const command of [
    'ls',
    'ls -la src',
    'ls src 2>/dev/null',
    'ls src 2>&1',
    'ls "a|b"',
    "ls 'x && y'",
    "bash -lc 'ls -la src'",
  ]) expect(isBashLsCommand(withCommand(command)), command).toBe(true)
})

it('applies the same listing rule to find', () => {
  expect(isBashFindCommand(withCommand("find . -name '*.ts' | xargs wc -l"))).toBe(false)
  expect(isBashFindCommand(withCommand('find . -name x && echo done'))).toBe(false)
  expect(isBashFindCommand(withCommand("find . -name '*.ts'"))).toBe(true)
  expect(isBashFindCommand(withCommand("find . -name '*.ts' 2>/dev/null"))).toBe(true)
})

it('names the listed directory, not a stderr redirect or the shell wrapper', async () => {
  const container = document.createElement('div')
  const root = createRoot(container)
  const render = (command: string) => act(async () => root.render(
    <BashLsTool item={{ ...item, toolName: 'Bash' }} payload={{ args: { command }, result: { success: { text: 'a.ts\nb.ts\n' } } }} />,
  ))
  try {
    for (const command of ['ls 2>/dev/null src', 'ls 2> /dev/null src', "bash -lc 'ls -la src'"]) {
      await render(command)
      expect(container.textContent, command).toContain('2 files in src')
    }
  } finally {
    await act(async () => root.unmount())
  }
})

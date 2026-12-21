import { describe, expect, it, vi } from 'vitest'
import { BookOpenText, Globe, Layers, LayoutGrid, Pencil, Search, SquareTerminal } from 'lucide-react'
import { filePatchFromPayload, type ToolItem } from '@inspector/chat-core'
import { getBrowserHarnessTranscriptTitle } from '@inspector/chat-core/agent/browser-harness'

vi.mock('@lobehub/icons', () => ({ Claude: () => null }))

import {
  generateExploreSummary,
  getCompactNestedToolLabel,
  getExploreToolCategory,
  getLastExploreToolIcon,
  getMcpSummary,
  getSearchDetailLabel,
  isMcpToolItem,
} from '../exploreEventModel'
import { __sharedInterleavedExploreViewTest } from '../SharedInterleavedExploreView'

function tool(overrides: Partial<ToolItem>): ToolItem {
  return {
    kind: 'tool',
    key: overrides.callId ?? 'tool-1',
    runId: 'run-1',
    callId: overrides.callId ?? 'call-1',
    label: '',
    status: 'completed',
    ...overrides,
  }
}

describe('explore event model', () => {
  it('generates stable summary grammar for all compact categories', () => {
    const items = [
      tool({ callId: 'read', label: 'Read package.json', tool: { kind: 'read', protocol: 'native', isExploreLike: true } }),
      tool({ callId: 'edit', label: 'Edited src/app.tsx', tool: { kind: 'edit', protocol: 'native', isExploreLike: true } }),
      tool({ callId: 'skill', toolName: 'skill', label: 'Ran skill' }),
      tool({ callId: 'ls', label: 'Listed files', tool: { kind: 'ls', protocol: 'native', isExploreLike: true } }),
      tool({ callId: 'search', label: 'Searched for "mcp"', tool: { kind: 'grep', protocol: 'native', isExploreLike: true } }),
      tool({ callId: 'command', label: 'Ran node -v', tool: { kind: 'terminal', protocol: 'bash', isExploreLike: true } }),
      tool({ callId: 'fetch', label: 'Fetched docs', toolName: 'WebFetch' }),
      tool({ callId: 'mcp', toolName: 'CodexMcpTool', label: 'search:openaiDeveloperDocs', tool: { kind: 'unknown', protocol: 'mcp', isExploreLike: true, mcp: { serverId: 'openaiDeveloperDocs', toolName: 'search' } } }),
      tool({ callId: 'generic', label: 'Checked status' }),
    ]

    expect(generateExploreSummary(items)).toBe(
      '1 file, 1 file edit, 1 skill, 1 directory, 1 search, 1 command, 1 fetch, 1 MCP tool, and 1 action',
    )
  })

  it('normalizes compact subevent labels to completed grammar', () => {
    expect(getCompactNestedToolLabel(tool({
      label: 'Search for "scrollbarGutter"',
      toolName: 'CodexWebSearch',
      tool: { kind: 'search', protocol: 'web', isExploreLike: true },
    }))).toBe('Searched for "scrollbarGutter"')

    expect(getCompactNestedToolLabel(tool({
      label: 'Run: node -v',
      tool: { kind: 'terminal', protocol: 'bash', isExploreLike: true },
    }))).toBe('Ran node -v')

    expect(getCompactNestedToolLabel(tool({
      label: 'Searching',
      toolName: 'CodexWebSearch',
      payload: { args: { query: 'MCP docs' } },
      tool: { kind: 'search', protocol: 'web', isExploreLike: true },
    }))).toBe('Searched web for "MCP docs"')
  })

  it('normalizes generic search labels before they are combined with active verbs', () => {
    expect(getSearchDetailLabel(tool({
      label: 'Searching',
      tool: { kind: 'search', protocol: 'web', isExploreLike: true },
    }), 'Searching', 'web')).toBe('web')

    expect(getSearchDetailLabel(tool({
      label: 'Searching',
      payload: { args: { query: 'chat event labels' } },
      tool: { kind: 'search', protocol: 'web', isExploreLike: true },
    }), 'Searching', 'web')).toBe('web for chat event labels')

    expect(getSearchDetailLabel(tool({
      label: 'Searching',
      tool: { kind: 'grep', protocol: 'native', isExploreLike: true },
    }), 'Searching', 'workspace')).toBe('workspace')

    expect(getSearchDetailLabel(tool({
      label: 'Searching for plan mode',
      tool: { kind: 'grep', protocol: 'native', isExploreLike: true },
    }), 'Searching for plan mode', 'workspace')).toBe('for plan mode')
  })

  it('hides Claude ToolSearch bookkeeping from summaries and detail rows', () => {
    const toolSearch = tool({
      callId: 'tool-search',
      toolName: 'ToolSearch',
      label: 'Ran tool',
      payload: {
        args: { query: 'select:mcp__radius_browser__browser_claim_tab' },
        result: { success: { text: '' } },
      },
      tool: { kind: 'unknown', protocol: 'native', isExploreLike: false },
    })

    expect(generateExploreSummary([toolSearch])).toBe('')
    expect(__sharedInterleavedExploreViewTest.buildWorkModel([toolSearch]).details).toEqual([])
  })

  it('selects the last subevent icon from the current category', () => {
    expect(getLastExploreToolIcon([tool({ label: 'Searched for "x"', tool: { kind: 'grep', protocol: 'native', isExploreLike: true } })])).toBe(Search)
    expect(getLastExploreToolIcon([tool({ label: 'Searched web for "x"', tool: { kind: 'search', protocol: 'web', isExploreLike: true } })])).toBe(Globe)
    expect(getLastExploreToolIcon([tool({ label: 'Ran node -v', tool: { kind: 'terminal', protocol: 'bash', isExploreLike: true } })])).toBe(SquareTerminal)
    expect(getLastExploreToolIcon([tool({ label: 'Edited file', tool: { kind: 'edit', protocol: 'native', isExploreLike: true } })])).toBe(Pencil)
    expect(getLastExploreToolIcon([tool({ label: 'Fetched docs', toolName: 'WebFetch' })])).toBe(Globe)
    expect(getLastExploreToolIcon([tool({ toolName: 'skill', label: 'Ran skill' })])).toBe(Layers)
    expect(getLastExploreToolIcon([tool({ label: 'Checked status' })])).toBe(LayoutGrid)
  })

  it('shows the exact WebFetch page with a globe icon without repeating the fetch verb', () => {
    const model = __sharedInterleavedExploreViewTest.buildWorkModel([
      tool({
        callId: 'workos-identity-linking',
        toolName: 'WebFetch',
        label: 'Fetching page',
        status: 'started',
        payload: {
          args: {
            url: 'https://workos.com/docs/user-management/identity-linking?source=radius#automatic-linking',
          },
          streamingOutput: 'Fetching',
        },
        tool: { kind: 'browser', protocol: 'native', isExploreLike: true },
      }),
    ])

    expect(model.details).toHaveLength(1)
    expect(model.details[0]).toMatchObject({
      verb: 'fetched',
      label: 'workos.com/docs/user-management/identity-linking',
      isRunning: true,
    })
    expect(__sharedInterleavedExploreViewTest.detailTitle(model.details[0], true)).toBe(
      'Fetching workos.com/docs/user-management/identity-linking',
    )
    expect(__sharedInterleavedExploreViewTest.detailTitle(model.details[0], false)).toBe(
      'Fetched workos.com/docs/user-management/identity-linking',
    )
    expect(__sharedInterleavedExploreViewTest.activityIconForDetail(model.details[0])).toBe(Globe)
    expect(__sharedInterleavedExploreViewTest.activityIconForWorkModel(model, model.details[0], true)).toBe(Globe)
    expect(__sharedInterleavedExploreViewTest.activityIconForWorkModel(model, model.details[0], false)).toBe(Globe)
  })

  it('detects MCP-only headings without needing repeated subevent icons', () => {
    const mcpTool = tool({
      toolName: 'CodexMcpTool',
      label: 'search:openaiDeveloperDocs',
      tool: {
        kind: 'unknown',
        protocol: 'mcp',
        isExploreLike: true,
        mcp: { serverId: 'openaiDeveloperDocs', toolName: 'search' },
      },
    })

    expect(isMcpToolItem(mcpTool)).toBe(true)
    expect(getExploreToolCategory(mcpTool)).toBe('mcp')
    expect(getMcpSummary([mcpTool])).toBe('Openai Developer Docs')
  })

  it('keeps started MCP tools visible before output arrives', () => {
    const startedMcpTool = tool({
      callId: 'computer-use-state',
      toolName: 'CodexMcpTool',
      label: 'get_app_state:computer_use',
      status: 'started',
      payload: {
        args: {
          server: 'computer_use',
          name: 'get_app_state',
          app: 'Radius',
        },
      },
      tool: {
        kind: 'unknown',
        protocol: 'mcp',
        isExploreLike: true,
        mcp: { serverId: 'computer_use', toolName: 'get_app_state' },
      },
    })
    const model = __sharedInterleavedExploreViewTest.buildWorkModel([startedMcpTool])

    expect(model.details).toMatchObject([
      {
        verb: 'called',
        label: 'get_app_state:computer_use',
        isRunning: true,
      },
    ])
    expect(__sharedInterleavedExploreViewTest.generateWorkSummary(model)).toBe('Calling 1 tool')
    expect(__sharedInterleavedExploreViewTest.activityIconForDetail(model.details[0])).toBe(Layers)
    expect(__sharedInterleavedExploreViewTest.activityIconForWorkModel(model, model.details[0], true)).toBe(Layers)
  })

  it('summarizes browser harness failures as harness actions instead of fetched pages or commands', () => {
    const model = __sharedInterleavedExploreViewTest.buildWorkModel([
      tool({
        callId: 'browser-observe',
        toolName: 'browser_observe',
        label: 'Observing browser',
        status: 'cancelled',
        tool: { kind: 'unknown', protocol: 'native', isExploreLike: false },
        payload: { result: { error: 'Cannot use tool' } },
      }),
      tool({
        callId: 'browser-run',
        toolName: 'browser_run',
        label: 'Using the browser',
        status: 'cancelled',
        tool: { kind: 'unknown', protocol: 'native', isExploreLike: false },
        payload: { result: { error: 'Cannot use tool' } },
      }),
    ])

    expect(__sharedInterleavedExploreViewTest.generateWorkSummary(model)).toBe('Used the browser')
  })

  it('shows started browser harness calls before args or output arrive', () => {
    const model = __sharedInterleavedExploreViewTest.buildWorkModel([
      tool({
        callId: 'browser-observe',
        toolName: 'browser_observe',
        label: 'Observing browser',
        status: 'started',
        tool: { kind: 'unknown', protocol: 'native', isExploreLike: false },
      }),
      tool({
        callId: 'browser-run',
        toolName: 'browser_run',
        label: 'Using the browser',
        status: 'started',
        tool: { kind: 'unknown', protocol: 'native', isExploreLike: false },
      }),
    ])

    expect(model.details).toMatchObject([
      {
        verb: 'called',
        label: 'browser observation',
        isRunning: true,
      },
      {
        verb: 'called',
        label: 'browser',
        isRunning: true,
      },
    ])
    expect(__sharedInterleavedExploreViewTest.generateWorkSummary(model)).toBe('Using the browser')
  })

  it('keeps browser harness code and payload inspectable for expanded rows', () => {
    const item = tool({
      callId: 'browser-run',
      toolName: 'browser_run',
      label: 'Using the browser',
      status: 'completed',
      payload: {
        args: {
          code: 'return fetch("https://rdap.org/domain/radiusbrowser.com").then((r) => r.status)',
        },
        result: {
          success: {
            content: [{ type: 'text', text: '404' }],
            details: { status: 404 },
          },
        },
      },
    })

    const payload = __sharedInterleavedExploreViewTest.browserHarnessPayloadView(item)

    expect(payload.code).toContain('rdap.org/domain/radiusbrowser.com')
    expect(payload.visibleJson).toContain('"toolName": "browser_run"')
    expect(payload.visibleJson).toContain('[shown in JavaScript block')
    expect(payload.copyText).toContain('rdap.org/domain/radiusbrowser.com')
    expect(payload.copyText).toContain('"status": 404')
  })

  it('keeps a single completed browser harness row expandable even when its label matches the summary', () => {
    const model = __sharedInterleavedExploreViewTest.buildWorkModel([
      tool({
        callId: 'browser-run',
        toolName: 'browser_run',
        label: 'Using the browser',
        status: 'completed',
        payload: {
          args: {
            code: "return document.body?.innerText || ''",
          },
          result: {
            success: {
              content: [{ type: 'text', text: 'visible text' }],
              details: { ok: true },
            },
          },
        },
      }),
    ])

    expect(__sharedInterleavedExploreViewTest.generateWorkSummary(model)).toBe('Used the browser')
    expect(__sharedInterleavedExploreViewTest.hasOnlyRedundantSingleDetail(
      model,
      'Used the browser',
      false,
    )).toBe(false)
  })

  it('summarizes browser harness work by resolved target', () => {
    const item = tool({
      callId: 'browser-run',
      toolName: 'browser_run',
      label: 'Using the browser',
      status: 'completed',
      payload: {
        args: {
          code: "return document.body?.innerText || ''",
        },
        result: {
          success: {
            content: [{ type: 'text', text: 'visible text' }],
            details: {
              tab: {
                id: 7,
                webContentsId: 7,
                targetId: 'wc:7',
                browserTabId: '12',
                url: 'https://x.com/home',
                title: 'X',
              },
            },
          },
        },
      },
    })
    const model = __sharedInterleavedExploreViewTest.buildWorkModel([item])

    expect(__sharedInterleavedExploreViewTest.generateWorkSummary(model)).toBe('Interacted with x.com')
    expect(getBrowserHarnessTranscriptTitle(item.toolName, item.status, item.payload)).toBe('Interacted with x.com')
    expect(getBrowserHarnessTranscriptTitle('browser_navigate', 'started', {
      args: { url: 'https://www.x.com/explore' },
    })).toBe('Navigating to x.com')
  })

  it('prefers and normalizes the model-authored browser_run title', () => {
    const payload = {
      args: {
        title: '  Read   assignment\nrequirements  ',
        code: 'return document.title',
      },
      result: {
        success: {
          details: {
            tab: { url: 'https://canvas.example.edu/courses/1', title: 'Assignment' },
          },
        },
      },
    }
    expect(getBrowserHarnessTranscriptTitle('browser_run', 'completed', payload)).toBe('Read assignment requirements')

    const longTitle = 'x'.repeat(100)
    expect(getBrowserHarnessTranscriptTitle('browser_run', 'completed', {
      args: { title: longTitle },
    })).toBe(`${'x'.repeat(79)}…`)
  })

  it('labels Radius core chat extension targets by title instead of extension id', () => {
    const item = tool({
      callId: 'browser-run-chat',
      toolName: 'browser_run',
      label: 'Using the browser',
      status: 'completed',
      payload: {
        args: {
          code: "return document.title",
        },
        result: {
          success: {
            content: [{ type: 'text', text: 'Chat' }],
            details: {
              tab: {
                id: 9,
                webContentsId: 9,
                targetId: 'wc:9',
                browserTabId: '3',
                url: 'chrome-extension://ipfpagldkkhnhogkiickbhfhealnoimd/pages/chat/index.html?id=chat%3Aabc',
                title: 'Chat',
              },
            },
          },
        },
      },
    })
    const model = __sharedInterleavedExploreViewTest.buildWorkModel([item])

    expect(__sharedInterleavedExploreViewTest.generateWorkSummary(model)).toBe('Interacted with Chat')
    expect(getBrowserHarnessTranscriptTitle(item.toolName, item.status, item.payload)).toBe('Interacted with Chat')
  })

  it('opens a single rich file edit directly into its diff panel', () => {
    const diff = [
      'diff --git a/src/app.tsx b/src/app.tsx',
      '--- a/src/app.tsx',
      '+++ b/src/app.tsx',
      '@@ -1 +1 @@',
      '-old',
      '+new',
    ].join('\n')
    const model = __sharedInterleavedExploreViewTest.buildWorkModel([
      tool({
        callId: 'edit-rich',
        toolName: 'edit',
        label: 'Editing src/app.tsx',
        payload: {
          args: { path: 'src/app.tsx' },
          result: {
            success: {
              files: [filePatchFromPayload({
                path: 'src/app.tsx',
                content: [{ type: 'text', text: 'Successfully replaced 1 block in src/app.tsx.' }],
                details: {
                  diff,
                  beforeFullFileContent: 'old\n',
                  afterFullFileContent: 'new\n',
                },
              })],
            },
          },
        },
        tool: { kind: 'edit', protocol: 'native', isExploreLike: true },
      }),
    ])

    expect(model.details).toMatchObject([
      {
        verb: 'edited',
        filePath: 'src/app.tsx',
        fileName: 'app.tsx',
        plus: 1,
        minus: 1,
      },
    ])
    expect(__sharedInterleavedExploreViewTest.shouldRenderFileChangeDisclosure(model.details[0])).toBe(true)
    expect(__sharedInterleavedExploreViewTest.getDirectFileChangeDetail(model)).toBe(model.details[0])
    expect(__sharedInterleavedExploreViewTest.expandedFileChangeTitle(model.details[0])).toBe('Edited app.tsx +1 -1')
    expect(__sharedInterleavedExploreViewTest.hasOnlyRedundantSingleDetail(
      model,
      'Edited app.tsx +1 -1',
      false,
    )).toBe(false)
  })

  it('treats Pi numbered details.diff edits as rich expandable file changes', () => {
    const diff = [
      '     ...',
      '  36   ariaLabel?: string',
      '- 37   /** Current mode, accepted for compatibility; styling stays pink across modes. */',
      '+ 37   /** Current mode, accepted for compatibility; styling stays purple across modes. */',
      '     ...',
      '-221     "!bg-pink-500 hover:!bg-pink-600 !text-white !shadow-none"',
      '+221     "!bg-purple-500 hover:!bg-purple-600 !text-white !shadow-none"',
      '     ...',
    ].join('\n')
    const model = __sharedInterleavedExploreViewTest.buildWorkModel([
      tool({
        callId: 'edit-numbered',
        toolName: 'edit',
        label: 'Editing src/renderer/features/agents/components/agent-send-button.tsx',
        payload: {
          args: { path: 'src/renderer/features/agents/components/agent-send-button.tsx' },
          result: {
            success: {
              files: [filePatchFromPayload({
                path: 'src/renderer/features/agents/components/agent-send-button.tsx',
                content: [{ type: 'text', text: 'Successfully replaced 2 block(s) in src/renderer/features/agents/components/agent-send-button.tsx.' }],
                details: {
                  diff,
                  firstChangedLine: 37,
                },
              })],
            },
          },
        },
        tool: { kind: 'edit', protocol: 'native', isExploreLike: true },
      }),
    ])

    expect(model.details).toMatchObject([
      {
        verb: 'edited',
        filePath: 'src/renderer/features/agents/components/agent-send-button.tsx',
        fileName: 'agent-send-button.tsx',
        plus: 2,
        minus: 2,
      },
    ])
    expect(__sharedInterleavedExploreViewTest.shouldRenderFileChangeDisclosure(model.details[0])).toBe(true)
    expect(__sharedInterleavedExploreViewTest.getDirectFileChangeDetail(model)).toBe(model.details[0])
  })

  it('only underlines file links on direct filename hover', () => {
    const className = __sharedInterleavedExploreViewTest.fileLinkClassName

    expect(className).toContain('hover:underline')
    expect(className).toContain('focus-visible:underline')
    expect(className).not.toContain('group-hover')
  })

  it('keeps status-only writes as a single non-expandable file row', () => {
    const model = __sharedInterleavedExploreViewTest.buildWorkModel([
      tool({
        callId: 'write-status-only',
        toolName: 'write',
        label: 'Writing src/generated/pi-fixture.ts',
        payload: {
          args: {
            path: 'src/generated/pi-fixture.ts',
            content: "export const source = 'pi-editing-events'\n",
          },
          result: {
            success: {
              content: [{
                type: 'text',
                text: 'Successfully wrote 44 bytes to src/generated/pi-fixture.ts',
              }],
            },
          },
          streamingOutput: 'Successfully wrote 44 bytes to src/generated/pi-fixture.ts',
        },
        tool: { kind: 'write', protocol: 'native', isExploreLike: true },
      }),
    ])

    expect(model.details).toMatchObject([
      {
        verb: 'created',
        fileName: 'pi-fixture.ts',
      },
    ])
    expect(__sharedInterleavedExploreViewTest.shouldRenderFileChangeDisclosure(model.details[0])).toBe(false)
    expect(__sharedInterleavedExploreViewTest.getDirectFileChangeDetail(model)).toBeNull()
    expect(__sharedInterleavedExploreViewTest.hasOnlyRedundantSingleDetail(
      model,
      'Created pi-fixture.ts',
      false,
    )).toBe(true)
  })

  it('uses a generic created file title for expanded single rich writes', () => {
    const model = __sharedInterleavedExploreViewTest.buildWorkModel([
      tool({
        callId: 'write-rich-new-file',
        toolName: 'write',
        label: 'Writing src/generated/new-fixture.ts',
        payload: {
          args: {
            path: 'src/generated/new-fixture.ts',
            content: "export const source = 'created-file'\n",
          },
          result: {
            success: {
              files: [filePatchFromPayload({
                path: 'src/generated/new-fixture.ts',
                newFile: true,
                diffString: [
                  'diff --git a/src/generated/new-fixture.ts b/src/generated/new-fixture.ts',
                  '--- /dev/null',
                  '+++ b/src/generated/new-fixture.ts',
                  '@@ -0,0 +1 @@',
                  "+export const source = 'created-file'",
                ].join('\n'),
                afterFullFileContent: "export const source = 'created-file'\n",
              })],
            },
          },
        },
        tool: { kind: 'write', protocol: 'native', isExploreLike: true },
      }),
    ])

    expect(model.details).toMatchObject([
      {
        verb: 'created',
        fileName: 'new-fixture.ts',
        plus: 1,
      },
    ])
    expect(__sharedInterleavedExploreViewTest.shouldRenderFileChangeDisclosure(model.details[0])).toBe(true)
    expect(__sharedInterleavedExploreViewTest.getDirectFileChangeDetail(model)).toBe(model.details[0])
    expect(__sharedInterleavedExploreViewTest.expandedFileChangeTitle(model.details[0])).toBe('Created new-fixture.ts +1 -0')
  })

  it('honors canonical modify kind while a patch still carries content-like args', () => {
    const model = __sharedInterleavedExploreViewTest.buildWorkModel([
      tool({
        callId: 'codex-live-modify',
        toolName: 'CodexApplyPatch',
        label: 'Applying patch',
        status: 'streaming',
        payload: {
          args: {
            path: 'index.html',
            content: '<main>replacement</main>',
          },
          result: {
            success: {
              path: 'index.html',
              kind: 'modify',
              newFile: true,
              diffString: '@@ -1 +1 @@\n-old\n+new',
              linesAdded: 83,
              linesRemoved: 67,
            },
          },
        },
        tool: { kind: 'edit', protocol: 'native', isExploreLike: false },
      }),
    ])

    expect(model.details[0]).toMatchObject({
      verb: 'edited',
      fileName: 'index.html',
      plus: 83,
      minus: 67,
      isRunning: true,
    })
    expect(__sharedInterleavedExploreViewTest.expandedFileChangeTitle(model.details[0], true))
      .toBe('Editing index.html +83 -67')
  })

  it('does not treat edit success status text as file contents', () => {
    const model = __sharedInterleavedExploreViewTest.buildWorkModel([
      tool({
        callId: 'edit-status-only',
        toolName: 'edit',
        label: 'Editing src/renderer/features/agents/components/agent-send-button.tsx',
        payload: {
          args: { path: 'src/renderer/features/agents/components/agent-send-button.tsx' },
          result: {
            success: {
              content: [{
                type: 'text',
                text: 'Successfully replaced 2 block(s) in src/renderer/features/agents/components/agent-send-button.tsx',
              }],
            },
          },
          streamingOutput: 'Successfully replaced 2 block(s) in src/renderer/features/agents/components/agent-send-button.tsx',
        },
        tool: { kind: 'edit', protocol: 'native', isExploreLike: true },
      }),
    ])

    expect(model.details).toMatchObject([
      {
        verb: 'edited',
        fileName: 'agent-send-button.tsx',
      },
    ])
    expect(model.details[0].plus).toBeUndefined()
    expect(model.details[0].minus).toBeUndefined()
    expect(__sharedInterleavedExploreViewTest.shouldRenderFileChangeDisclosure(model.details[0])).toBe(false)
    expect(__sharedInterleavedExploreViewTest.getDirectFileChangeDetail(model)).toBeNull()
    expect(__sharedInterleavedExploreViewTest.hasOnlyRedundantSingleDetail(
      model,
      'Edited agent-send-button.tsx',
      false,
    )).toBe(true)
  })

  it('keeps sed reads in the command detail lane', () => {
    const command = "sed -n '1,120p' radius/src/renderer/features/tabs/components/tabs-bar.tsx"
    const model = __sharedInterleavedExploreViewTest.buildWorkModel([
      tool({
        callId: 'sed-read',
        toolName: 'Read',
        label: 'Reading tabs-bar.tsx:1-120',
        payload: {
          args: { command },
          result: {
            success: {
              command,
              stdout: 'file contents',
              stderr: '',
              exitCode: 0,
            },
          },
        },
        tool: { kind: 'read', protocol: 'bash', isExploreLike: true, command },
      }),
    ])

    expect(model.details).toMatchObject([
      {
        verb: 'ran',
        label: command,
      },
    ])
    expect(__sharedInterleavedExploreViewTest.shouldRenderCommandShellDisclosure(model.details[0])).toBe(true)
    expect(__sharedInterleavedExploreViewTest.generateWorkSummary(model)).toBe('Ran 1 command')
  })

  it('keeps list-only shell exploration expandable with command metadata', () => {
    const command = 'ls -la packages/chat-ui/src'
    const model = __sharedInterleavedExploreViewTest.buildWorkModel([
      tool({
        callId: 'list-files',
        toolName: 'CodexCommandExec',
        label: 'Listed files',
        payload: {
          args: { command },
          result: {
            success: {
              command,
              stdout: 'agent-items\nhelpers\ntools\n',
              stderr: '',
              exitCode: 0,
            },
          },
        },
        tool: { kind: 'terminal', protocol: 'bash', isExploreLike: true, command },
      }),
    ])

    expect(model.details).toMatchObject([
      {
        verb: 'listed',
        label: 'files',
      },
    ])
    expect(__sharedInterleavedExploreViewTest.generateWorkSummary(model)).toBe('Listed files')
    expect(__sharedInterleavedExploreViewTest.hasOnlyRedundantSingleDetail(
      model,
      'Listed files',
      false,
    )).toBe(false)
    expect(__sharedInterleavedExploreViewTest.getDirectCommandShellDetail(model)).toMatchObject({
      verb: 'listed',
      label: 'files',
    })
    expect(__sharedInterleavedExploreViewTest.shouldRenderCommandShellDisclosure(model.details[0])).toBe(true)
    expect(__sharedInterleavedExploreViewTest.commandOutputFromTool(model.details[0].tool!)).toMatchObject({
      command,
      output: 'agent-items\nhelpers\ntools\n',
      exitCode: 0,
      hasError: false,
    })
  })

  it('drops empty tool-content envelopes from shell command output', () => {
    const command = 'pnpm dlx postcss-cli input.css -o output.css'
    const model = __sharedInterleavedExploreViewTest.buildWorkModel([
      tool({
        callId: 'empty-content-output',
        toolName: 'CodexCommandExec',
        label: `Ran ${command}`,
        payload: {
          args: { command },
          result: {
            success: {
              command,
              stdout: '{\n  "content": []\n}',
              stderr: { content: [] },
              exitCode: 0,
            },
          },
        },
        tool: { kind: 'terminal', protocol: 'bash', isExploreLike: true, command },
      }),
    ])

    expect(__sharedInterleavedExploreViewTest.commandOutputFromTool(model.details[0].tool!)).toMatchObject({
      command,
      output: '',
      exitCode: 0,
      hasError: false,
    })
  })

  it('prefers final tool content over noisy shell streaming output', () => {
    const command = "printf 'Terminal test OK\\n'; pwd; date; uname -srm; ls | head -10"
    const finalOutput = [
      'Terminal test OK',
      '/Users/dev/sample-app',
      'Mon Jan 01 12:00:00 UTC 2026',
      'Darwin 24.0.0 arm64',
      'AGENTS.md',
      'CONTRIBUTING.md',
      'LICENSE',
      'README.md',
      'assets',
      'build',
      'package.json',
      'src',
      '',
    ].join('\n')
    const model = __sharedInterleavedExploreViewTest.buildWorkModel([
      tool({
        callId: 'bash-content-streaming-output',
        toolName: 'bash',
        label: 'Reading -10',
        payload: {
          args: { command, timeout: 10 },
          result: {
            success: {
              content: [{ type: 'text', text: finalOutput }],
            },
          },
          streamingOutput: `{\n  "content": []\n}${finalOutput}Terminal test OK\n/Users/dev/sample-app`,
        },
        tool: { kind: 'terminal', protocol: 'bash', isExploreLike: false },
      }),
    ])

    expect(__sharedInterleavedExploreViewTest.commandOutputFromTool(model.details[0].tool!)).toMatchObject({
      command,
      output: finalOutput,
    })
  })

  it('preserves real JSON printed by shell commands', () => {
    const command = 'node -e "console.log(JSON.stringify({ name: \\"inspector\\" }))"'
    const model = __sharedInterleavedExploreViewTest.buildWorkModel([
      tool({
        callId: 'json-output',
        toolName: 'CodexCommandExec',
        label: `Ran ${command}`,
        payload: {
          args: { command },
          result: {
            success: {
              command,
              stdout: '{ "name": "inspector" }',
              stderr: '',
              exitCode: 0,
            },
          },
        },
        tool: { kind: 'terminal', protocol: 'bash', isExploreLike: true, command },
      }),
    ])

    expect(__sharedInterleavedExploreViewTest.commandOutputFromTool(model.details[0].tool!)).toMatchObject({
      output: '{ "name": "inspector" }',
    })
  })

  it('summarizes memory file reads without exposing implementation filenames', () => {
    const model = __sharedInterleavedExploreViewTest.buildWorkModel([
      tool({
        callId: 'memory-read',
        toolName: 'Read',
        label: 'Read 2026-06-04T06-30-41-000Z-chat-ui-edit-rows.md',
        payload: {
          args: {
            path: '/Users/test/.codex/memories/rollout_summaries/2026-06-04T06-30-41-000Z-chat-ui-edit-rows.md',
          },
        },
        tool: { kind: 'read', protocol: 'native', isExploreLike: true },
      }),
    ])

    expect(model.details).toMatchObject([
      {
        verb: 'explored',
        label: 'memory',
        isMemoryRead: true,
      },
    ])
    expect(__sharedInterleavedExploreViewTest.shouldRenderCommandShellDisclosure(model.details[0])).toBe(false)
    expect(__sharedInterleavedExploreViewTest.hasOnlyRedundantSingleDetail(
      model,
      'Read memory',
      false,
    )).toBe(false)
    expect(__sharedInterleavedExploreViewTest.activityIconForDetail(model.details[0])).toBe(BookOpenText)
    expect(__sharedInterleavedExploreViewTest.activityIconForWorkModel(model, model.details[0], false)).toBe(BookOpenText)
    expect(__sharedInterleavedExploreViewTest.generateWorkSummary(model)).toBe('Read memory')
  })

  it('keeps memory sed reads in the memory detail lane', () => {
    const command = "sed -n '1,120p' /Users/test/.codex/memories/MEMORY.md"
    const model = __sharedInterleavedExploreViewTest.buildWorkModel([
      tool({
        callId: 'memory-sed-read',
        toolName: 'Bash',
        label: 'Reading MEMORY.md:1-120',
        payload: {
          args: { command },
          result: {
            success: {
              command,
              stdout: 'memory contents',
              stderr: '',
              exitCode: 0,
            },
          },
        },
        tool: { kind: 'terminal', protocol: 'bash', isExploreLike: true, command },
      }),
    ])

    expect(model.details).toMatchObject([
      {
        verb: 'explored',
        label: 'memory',
        isMemoryRead: true,
      },
    ])
    expect(__sharedInterleavedExploreViewTest.shouldRenderCommandShellDisclosure(model.details[0])).toBe(false)
    expect(__sharedInterleavedExploreViewTest.activityIconForDetail(model.details[0])).toBe(BookOpenText)
    expect(__sharedInterleavedExploreViewTest.activityIconForWorkModel(model, model.details[0], true)).toBe(BookOpenText)
    expect(__sharedInterleavedExploreViewTest.generateWorkSummary(model)).toBe('Read memory')
  })

  it('extracts failed memory read content from error result fields', () => {
    const errorCases: Array<[string, Record<string, unknown>, string]> = [
      ['content', { content: [{ type: 'text', text: 'content failure' }] }, 'content failure'],
      ['output', { output: 'output failure' }, 'output failure'],
      ['text', { text: 'text failure' }, 'text failure'],
      ['message', { message: 'message failure' }, 'message failure'],
    ]

    for (const [field, error, expected] of errorCases) {
      expect(__sharedInterleavedExploreViewTest.memoryReadContentFromTool(tool({
        callId: `memory-error-${field}`,
        toolName: 'Read',
        label: 'Read memory',
        payload: {
          args: {
            path: '/Users/test/.codex/memories/MEMORY.md',
          },
          result: { error },
        },
        tool: { kind: 'read', protocol: 'native', isExploreLike: true },
      }))).toBe(expected)
    }
  })

  it('redacts browser screenshot image data, typed text, and clipboard text in expanded rows', () => {
    const screenshot = tool({
      callId: 'browser-screenshot',
      toolName: 'browser_screenshot',
      label: 'Taking browser screenshot',
      status: 'completed',
      payload: {
        args: {},
        result: {
          success: {
            content: [
              { type: 'text', text: '{ "ok": true, "image": { "data": "[image data omitted]" } }' },
              { type: 'image', mimeType: 'image/png', data: 'YWJjZGVm' },
            ],
            details: {
              ok: true,
              width: 10,
              height: 10,
              image: { mimeType: 'image/png', data: 'YWJjZGVm' },
            },
          },
        },
      },
    })
    const typeItem = tool({
      callId: 'browser-type',
      toolName: 'browser_type',
      label: 'Typing in browser',
      status: 'completed',
      payload: {
        args: { text: 'sensitive text' },
        result: { success: { ok: true, charCount: 14 } },
      },
    })
    const clipboardWrite = tool({
      callId: 'browser-clipboard-write',
      toolName: 'browser_clipboard_write_text',
      label: 'Writing browser clipboard',
      status: 'completed',
      payload: {
        args: { text: 'clipboard secret' },
        result: { success: { ok: true, charCount: 16 } },
      },
    })
    const clipboardRead = tool({
      callId: 'browser-clipboard-read',
      toolName: 'browser_clipboard_read_text',
      label: 'Reading browser clipboard',
      status: 'completed',
      payload: {
        args: {},
        result: { success: { ok: true, text: 'clipboard secret', charCount: 16 } },
      },
    })
    const richClipboard = tool({
      callId: 'browser-clipboard-rich',
      toolName: 'browser_clipboard_read',
      label: 'Reading browser clipboard',
      status: 'completed',
      payload: {
        args: {},
        result: {
          success: {
            ok: true,
            itemCount: 1,
            items: [{ entries: [{ mime_type: 'text/plain', text: 'clipboard secret' }, { mimeType: 'image/png', base64: 'YWJjZGVm' }] }],
          },
        },
      },
    })

    const screenshotPayload = __sharedInterleavedExploreViewTest.browserHarnessPayloadView(screenshot)
    const typePayload = __sharedInterleavedExploreViewTest.browserHarnessPayloadView(typeItem)
    const clipboardWritePayload = __sharedInterleavedExploreViewTest.browserHarnessPayloadView(clipboardWrite)
    const clipboardReadPayload = __sharedInterleavedExploreViewTest.browserHarnessPayloadView(clipboardRead)
    const richClipboardPayload = __sharedInterleavedExploreViewTest.browserHarnessPayloadView(richClipboard)

    expect(screenshotPayload.visibleJson).toContain('[image data omitted]')
    expect(screenshotPayload.copyText).toContain('[image data omitted]')
    expect(screenshotPayload.visibleJson).not.toContain('YWJjZGVm')
    expect(screenshotPayload.copyText).not.toContain('YWJjZGVm')
    expect(typePayload.visibleJson).toContain('[redacted 14 chars]')
    expect(typePayload.copyText).toContain('[redacted 14 chars]')
    expect(typePayload.visibleJson).not.toContain('sensitive text')
    expect(typePayload.copyText).not.toContain('sensitive text')
    expect(clipboardWritePayload.visibleJson).toContain('[redacted 16 chars]')
    expect(clipboardWritePayload.copyText).not.toContain('clipboard secret')
    expect(clipboardReadPayload.visibleJson).toContain('[clipboard text omitted 16 chars]')
    expect(clipboardReadPayload.copyText).toContain('[clipboard text omitted 16 chars]')
    expect(clipboardReadPayload.visibleJson).not.toContain('clipboard secret')
    expect(clipboardReadPayload.copyText).not.toContain('clipboard secret')
    expect(richClipboardPayload.visibleJson).toContain('[clipboard text omitted 16 chars]')
    expect(richClipboardPayload.visibleJson).toContain('[base64 data omitted]')
    expect(richClipboardPayload.visibleJson).not.toContain('clipboard secret')
    expect(richClipboardPayload.visibleJson).not.toContain('YWJjZGVm')
  })
})

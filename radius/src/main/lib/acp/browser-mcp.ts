import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { ToolCallUpdate } from '@agentclientprotocol/sdk'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'

import { toRadiusBrowserHarnessContext } from '@main/lib/agent-runtime/browser-harness-context.ts'
import type { RuntimeAgentTurnStartInput } from '@main/lib/agent-runtime/extensions/types.ts'
import { createRadiusBrowserToolDefinitions } from '@main/lib/browser-use/definitions.ts'
import { browserToolMcpDescription, mcpCallToolResultFromToolResult } from '@main/lib/browser-use/mcp-result.ts'

const SERVER_NAME = 'radius_browser'

const TOOL_PREFIX = `mcp__${SERVER_NAME}__`

/** The Radius browser tool a call names: `mcp__radius_browser__<tool>`, or `{ server, tool, arguments }` as its input. */
export function radiusBrowserToolCall(call: ToolCallUpdate | undefined): { tool: string; args: unknown } | undefined {
  const { name, rawInput } = call ?? {}
  if (name?.startsWith(TOOL_PREFIX)) return { tool: name.slice(TOOL_PREFIX.length), args: rawInput }
  if (!rawInput || typeof rawInput !== 'object') return undefined
  const { server, tool, arguments: args } = rawInput as Record<string, unknown>
  return server === SERVER_NAME && typeof tool === 'string' ? { tool, args } : undefined
}

function browserDefinitions(input: RuntimeAgentTurnStartInput) {
  return createRadiusBrowserToolDefinitions(toRadiusBrowserHarnessContext(input.request, input.browserHarnessControlLease), {
    rpc: input.browserHarnessRpc,
  })
}

export async function startAcpBrowserMcp(input: RuntimeAgentTurnStartInput) {
  let definitions = browserDefinitions(input)
  const mcp = new Server({ name: SERVER_NAME, version: '1' }, { capabilities: { tools: {} } })
  const lifetime = new AbortController()
  let turnLifetime = new AbortController()
  mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: definitions.map((tool) => ({
      name: tool.name,
      description: browserToolMcpDescription(tool),
      inputSchema: { ...tool.parameters, type: 'object' as const },
      // Claude otherwise has to search for a tool before it can call it.
      _meta: { 'anthropic/alwaysLoad': true },
    })),
  }))
  mcp.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const definition = definitions.find((tool) => tool.name === params.name)
    const signal = AbortSignal.any([lifetime.signal, turnLifetime.signal])
    if (!definition || signal.aborted) {
      return { isError: true, content: [{ type: 'text', text: 'Radius browser tool is unavailable.' }] }
    }
    const args = definition.prepareArguments(params.arguments ?? {})
    return mcpCallToolResultFromToolResult(await definition.execute(randomUUID(), args, signal))
  })
  const path = '/' + randomUUID()
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: randomUUID,
    enableJsonResponse: true,
  })
  let host: string | undefined
  const http = createServer((request, response) => {
    if (request.url !== path || request.headers.origin || request.headers.host !== host) {
      response.writeHead(404).end()
      return
    }
    void transport.handleRequest(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(500)
      response.end()
    })
  })
  await mcp.connect(transport)
  try {
    await new Promise<void>((resolve, reject) => {
      http.once('error', reject)
      http.listen(0, '127.0.0.1', () => {
        http.off('error', reject)
        resolve()
      })
    })
    const address = http.address()
    if (!address || typeof address === 'string') throw new Error('Radius could not start the browser MCP server.')
    host = `127.0.0.1:${address.port}`
    return {
      server: { type: 'http' as const, name: SERVER_NAME, url: `http://${host}${path}`, headers: [] },
      attach(nextInput: RuntimeAgentTurnStartInput) {
        turnLifetime.abort()
        turnLifetime = new AbortController()
        definitions = browserDefinitions(nextInput)
      },
      detach() { turnLifetime.abort() },
      async close() {
        lifetime.abort()
        http.close()
        http.closeAllConnections()
        await mcp.close()
      },
    }
  } catch (error) {
    http.close()
    await mcp.close()
    throw error
  }
}

export type AcpBrowserMcp = Awaited<ReturnType<typeof startAcpBrowserMcp>>

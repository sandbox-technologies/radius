import assert from 'node:assert/strict'
import { fileURLToPath, URL } from 'node:url'
import test from 'node:test'
import { runtimeImportGraph } from '../../scripts/lib/runtime-import-graph.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
test('main boot cannot statically import agent, SDK/catalog, Git or browser-import implementations', () => {
  const graph = runtimeImportGraph(root + 'src/main/index.ts', root + 'tsconfig.node.json')
  assert(graph.files.size > 100, 'Audit must follow the actual main dependency graph')
  for (const [file, chain] of graph.files) {
    assert(!file.endsWith('/main/features/cloud-agents/cloud-vm-controller.ts'), graph.format(chain))
    assert(!file.endsWith('/main/features/workspaces/add-project-ipc.ts'), graph.format(chain))
    assert(!file.endsWith('/main/features/workspaces/add-project-dialog.ts'), graph.format(chain))
    assert(!file.endsWith('/main/browser-runtime/window-group-creation.ts'), graph.format(chain))
    assert(!file.endsWith('/main/browser-runtime/window-tab-creation.ts'), graph.format(chain))
    assert(!file.endsWith('/main/browser-runtime/window-workspace-attachment.ts'), graph.format(chain))
    assert(!file.endsWith('/main/browser-runtime/window-workspace-detachment.ts'), graph.format(chain))
    assert(!file.endsWith('/main/browser-runtime/window-workspace-policy.ts'), graph.format(chain))
    assert(!file.endsWith('/main/browser-runtime/window-workspace-creation.ts'), graph.format(chain))
    assert(!file.endsWith('/main/browser-runtime/window-worktree-creation.ts'), graph.format(chain))
    assert(!file.endsWith('/main/browser-runtime/window-warm-surface.ts'), graph.format(chain))
    assert(!file.endsWith('/main/browser-runtime/window-newtab-policy.ts'), graph.format(chain))
    assert(!file.endsWith('/shared/internal-pages/newtab-presentation-policy.ts'), graph.format(chain))
    assert(!file.endsWith('/shared/chat/browser-shell-runtime-provider-data.ts'), graph.format(chain))
    assert(!file.endsWith('/main/features/worktrees/worktree-ipc.ts'), graph.format(chain))
    assert(!file.endsWith('/main/browser-runtime/window-tab-metadata.ts'), graph.format(chain))
    assert(!file.endsWith('/main/lib/chat/chat-turn-service.ts'), graph.format(chain))
    assert(!file.endsWith('/main/lib/replay/replay-proxy.ts'), graph.format(chain))
    assert(!file.endsWith('/main/lib/replay/replay-fingerprint.ts'), graph.format(chain))
    assert(!file.endsWith('/main/lib/codex/codex-bridge-runner.ts'), graph.format(chain))
    assert(!file.endsWith('/browser-harness/rpc/browser-harness-rpc-server.ts'), graph.format(chain))
    assert(!file.endsWith('/browser-harness/rpc/browser-harness-service.ts'), graph.format(chain))
    assert(!file.endsWith('/main/radiusd/commands.ts'), graph.format(chain))
    for (const implementation of ['project-git-ipc.ts', 'project-git.ts', 'branch-diff.ts', 'turn-diff.ts']) {
      assert(!file.endsWith('/main/lib/project-git/' + implementation), graph.format(chain))
    }
    for (const implementation of ['browser-import-dialog.ts', 'browser-import-orchestrator.ts', 'browser-secret-import.ts']) {
      assert(!file.endsWith('/profiles/import/' + implementation), graph.format(chain))
    }
  }
  for (const [name, chain] of graph.external) {
    assert(!['ws', 'isomorphic-git', '@earendil-works/pi-ai/models', '@anthropic-ai/claude-agent-sdk',
      '@workos-inc/node', '@sentry/electron/main'].includes(name), graph.format(chain) + ' -> ' + name)
  }
})

test('resolving a restored tab icon requires no model catalogs', () => {
  const graph = runtimeImportGraph(root + 'src/shared/chat/runtime-model-icon.ts', root + 'tsconfig.node.json')
  for (const [file, chain] of graph.files) {
    assert(!file.endsWith('-model-catalog.ts'), graph.format(chain))
  }
  for (const [name, chain] of graph.external) {
    assert(!name.endsWith('/models'), graph.format(chain))
  }
})

import {
  agentHarnessManifestSourceLabel as codexAgentHarnessManifestSourceLabel,
  agentHarnessManifestYaml as codexAgentHarnessManifestYaml,
} from './codex/manifest.generated.ts'
import {
  agentHarnessManifestSourceLabel as cursorAgentHarnessManifestSourceLabel,
  agentHarnessManifestYaml as cursorAgentHarnessManifestYaml,
} from './cursor/manifest.generated.ts'
import {
  agentHarnessSettingsConfigSourceLabel as codexAgentHarnessSettingsConfigSourceLabel,
  agentHarnessSettingsConfigToml as codexAgentHarnessSettingsConfigToml,
} from './codex/config.generated.ts'
import { claudeCodeAgentHarnessExtensionModule } from './claude-code/index.ts'
import {
  agentHarnessManifestSourceLabel as claudeCodeAgentHarnessManifestSourceLabel,
  agentHarnessManifestYaml as claudeCodeAgentHarnessManifestYaml,
} from './claude-code/manifest.generated.ts'
import {
  agentHarnessSettingsConfigSourceLabel as claudeCodeAgentHarnessSettingsConfigSourceLabel,
  agentHarnessSettingsConfigToml as claudeCodeAgentHarnessSettingsConfigToml,
} from './claude-code/config.generated.ts'
import {
  agentHarnessSettingsConfigSourceLabel as cursorAgentHarnessSettingsConfigSourceLabel,
  agentHarnessSettingsConfigToml as cursorAgentHarnessSettingsConfigToml,
} from './cursor/config.generated.ts'
import { antigravityAgentHarnessExtensionModule } from './antigravity/index.ts'
import {
  agentHarnessManifestSourceLabel as antigravityAgentHarnessManifestSourceLabel,
  agentHarnessManifestYaml as antigravityAgentHarnessManifestYaml,
} from './antigravity/manifest.generated.ts'
import {
  agentHarnessSettingsConfigSourceLabel as antigravityAgentHarnessSettingsConfigSourceLabel,
  agentHarnessSettingsConfigToml as antigravityAgentHarnessSettingsConfigToml,
} from './antigravity/config.generated.ts'
import { kimiAgentHarnessExtensionModule } from './kimi/index.ts'
import {
  agentHarnessManifestSourceLabel as kimiAgentHarnessManifestSourceLabel,
  agentHarnessManifestYaml as kimiAgentHarnessManifestYaml,
} from './kimi/manifest.generated.ts'
import {
  agentHarnessSettingsConfigSourceLabel as kimiAgentHarnessSettingsConfigSourceLabel,
  agentHarnessSettingsConfigToml as kimiAgentHarnessSettingsConfigToml,
} from './kimi/config.generated.ts'
import { piAcpAgentHarnessExtensionModule } from './pi-acp/index.ts'
import {
  agentHarnessManifestSourceLabel as piAcpAgentHarnessManifestSourceLabel,
  agentHarnessManifestYaml as piAcpAgentHarnessManifestYaml,
} from './pi-acp/manifest.generated.ts'
import {
  agentHarnessSettingsConfigSourceLabel as piAcpAgentHarnessSettingsConfigSourceLabel,
  agentHarnessSettingsConfigToml as piAcpAgentHarnessSettingsConfigToml,
} from './pi-acp/config.generated.ts'

import { createCodexBridgeModelCatalog } from '@shared/codex/codex-bridge-model-catalog'
import { createCursorAgentModelCatalog } from '@shared/cursor/cursor-agent-model-catalog'
import type { BundledAgentHarnessExtensionDefinition } from '@main/lib/agent-runtime/extensions/plugin-types.ts'
import type { AgentHarnessSettingsConfigSource } from '@shared/agent-runtime/harness-settings-catalog.ts'

const antigravitySupported = process.platform === 'darwin' && (process.arch === 'arm64' || process.arch === 'x64')

export const BUNDLED_AGENT_HARNESS_EXTENSIONS: readonly BundledAgentHarnessExtensionDefinition[] = [
  {
    manifestYaml: codexAgentHarnessManifestYaml,
    sourceLabel: codexAgentHarnessManifestSourceLabel,
    modelCatalog: (input = {}) => createCodexBridgeModelCatalog(input.preferences),
  },
  {
    manifestYaml: claudeCodeAgentHarnessManifestYaml,
    module: claudeCodeAgentHarnessExtensionModule,
    sourceLabel: claudeCodeAgentHarnessManifestSourceLabel,
  },
  ...(antigravitySupported ? [{
    manifestYaml: antigravityAgentHarnessManifestYaml,
    module: antigravityAgentHarnessExtensionModule,
    sourceLabel: antigravityAgentHarnessManifestSourceLabel,
  }] : []),
  {
    manifestYaml: cursorAgentHarnessManifestYaml,
    sourceLabel: cursorAgentHarnessManifestSourceLabel,
    modelCatalog: (input = {}) => createCursorAgentModelCatalog(input.preferences),
  },
  {
    manifestYaml: kimiAgentHarnessManifestYaml,
    module: kimiAgentHarnessExtensionModule,
    sourceLabel: kimiAgentHarnessManifestSourceLabel,
  },
  {
    manifestYaml: piAcpAgentHarnessManifestYaml,
    module: piAcpAgentHarnessExtensionModule,
    sourceLabel: piAcpAgentHarnessManifestSourceLabel,
  },
]

export const BUNDLED_AGENT_HARNESS_SETTINGS_CONFIGS: readonly AgentHarnessSettingsConfigSource[] = [
  {
    toml: codexAgentHarnessSettingsConfigToml,
    sourceLabel: codexAgentHarnessSettingsConfigSourceLabel,
  },
  {
    toml: claudeCodeAgentHarnessSettingsConfigToml,
    sourceLabel: claudeCodeAgentHarnessSettingsConfigSourceLabel,
  },
  ...(antigravitySupported ? [{
    toml: antigravityAgentHarnessSettingsConfigToml,
    sourceLabel: antigravityAgentHarnessSettingsConfigSourceLabel,
  }] : []),
  {
    toml: cursorAgentHarnessSettingsConfigToml,
    sourceLabel: cursorAgentHarnessSettingsConfigSourceLabel,
  },
  {
    toml: kimiAgentHarnessSettingsConfigToml,
    sourceLabel: kimiAgentHarnessSettingsConfigSourceLabel,
  },
  {
    toml: piAcpAgentHarnessSettingsConfigToml,
    sourceLabel: piAcpAgentHarnessSettingsConfigSourceLabel,
  },
]

import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

import type { MentionContextDescriptor } from '@inspector/contracts'
import type {
  BrowserShellSkillConfig,
  BrowserShellSkillSource,
  BrowserShellSkillsGetResponse,
  BrowserShellSkillsLoadResponse,
} from '@shared/skills/contracts'
import {
  radiusBrowserHome,
  radiusBrowserStatePath,
} from '../persistence/radius-browser-state.ts'
import {
  BUNDLED_RADIUS_PRODUCT_SKILL_IDS,
  getDefaultSkillPaths,
  getDefaultSkillRoots,
  isBrowserHarnessSiteSkillId,
  isBundledFallbackSkillId,
  seedBundledDefaultSkills,
} from './default-skills.ts'
import {
  parseSkillFrontmatter,
  stripSkillFrontmatter,
} from './skill-frontmatter.ts'

export {
  getDefaultSkillPaths,
  stripSkillFrontmatter,
}

type SkillsState = {
  enabled?: Record<string, boolean>
}

type SkillSource = {
  skillsDir: string
  kind: BrowserShellSkillSource
  readOnly?: boolean
}

type SkillRead = {
  skill: BrowserShellSkillConfig
  content: string
}

type SkillsRegistry = {
  skills: BrowserShellSkillConfig[]
  byId: Map<string, SkillRead>
}

type SkillsCacheEntry = {
  key: string
  expiresAt: number
  registry?: SkillsRegistry
  promise?: Promise<SkillsRegistry>
}

const DEFAULT_SKILLS_CACHE_TTL_MS = 10_000
// Historical bundled site-skill hashes let us hide previously seeded copies
// without suppressing unrelated custom skills that share the same id.
const BUNDLED_BROWSER_HARNESS_SITE_SKILL_SHA256: Record<string, ReadonlySet<string>> = {
  github: new Set([
    '018a1638a9250cfe53d5bbff7a6786625ecf6430f79f0ea9d87dda4e61fac547',
  ]),
  linear: new Set([
    'a769c075585faea340283233dbcded85f8f69d03777b7791caef0f22ccb2ec60',
  ]),
  figma: new Set([
    '7f3880181e628adc33680e1a20fe96d95e493dd6ec5590eafbeb3d0b79356cad',
    '54dbd50073d5c8d8ae11c03b8d9eec68541ec44df6cae8906eebf8f5d972157e',
    'de9a55600844c32572d7290383bc7c032bef2ac0bc65c4b2f083a35eadbb4737',
    '9783ea75aa2fd85cfd8d0699549237f7106b079b50a03334ad8f170a0313d5bf',
    '78f942f3db20682294269958d37131b236a5f085eec28c05a63e2e380e85037e',
    '2439b1c79c42fc448876407d45df9b1e8babb81a5dadf1c4cf164ece2c2b5d37',
    'f02b892504dd430e6db2e8bafe65b7977eff728654faf3dac2203f2133a261e4',
    'b2f43f69f9dabc27a24f6ee72f3fd36cbd5f87c352bc001542675cbaf8b1beb6',
    '9cdfec697cadbdb13ae698f4cb1c5de4ae054023279255522652a1f508d5c3c3',
  ]),
}

let skillsCache: SkillsCacheEntry | null = null
let skillHintCache: { expiresAt: number; value?: string; promise?: Promise<string> } | null = null
const bundledBrowserHarnessSiteSkillContentCache = new Map<string, Promise<string | null>>()

type SkillsChangeListener = () => void

const skillsChangeListeners = new Set<SkillsChangeListener>()

/**
 * Subscribe to skills-registry change notifications. Fired any time a
 * mutation source (settings UI toggling skill state, future "Import
 * skills" actions) signals that consumers should refresh. The IPC layer
 * fans this out to every renderer via
 * {@link SKILLS_CHANGED_CHANNEL}; renderers can also subscribe directly
 * from other main-process modules if they need to react in-process.
 */
export function onSkillsChanged(listener: SkillsChangeListener): () => void {
  skillsChangeListeners.add(listener)
  return () => {
    skillsChangeListeners.delete(listener)
  }
}

/**
 * Notify every subscriber that the skills registry has changed. Also
 * invalidates the in-process cache so the next `loadEnabledSkills()` call
 * re-reads from disk. Safe to call when no listeners are registered.
 */
export function emitSkillsChanged(): void {
  invalidateSkillsCache()
  for (const listener of skillsChangeListeners) {
    try {
      listener()
    } catch (error) {
      console.warn('[skills-service] change listener threw', error)
    }
  }
}

export function getRadiusSkillsDir(): string {
  return process.env.BROWSER_SHELL_RADIUS_SKILLS_DIR?.trim() || join(radiusBrowserHome(), 'skills')
}

export function getUserCodexHome(): string {
  return process.env.BROWSER_SHELL_USER_CODEX_HOME?.trim()
    || process.env.CODEX_HOME?.trim()
    || join(homedir(), '.codex')
}

export function getUserCodexSkillsDir(): string {
  return process.env.BROWSER_SHELL_CODEX_SKILLS_DIR?.trim() || join(getUserCodexHome(), 'skills')
}

export function getSkillsStatePath(): string {
  return radiusBrowserStatePath('skills-state.json')
}

export function invalidateSkillsCache(): void {
  skillsCache = null
  skillHintCache = null
  bundledBrowserHarnessSiteSkillContentCache.clear()
}

async function readJsonFile<T>(filePath: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(filePath, 'utf8')) as T
  } catch {
    return fallback
  }
}

async function loadSkillsState(): Promise<SkillsState> {
  return readJsonFile<SkillsState>(getSkillsStatePath(), { enabled: {} })
}

function getSkillSources(): SkillSource[] {
  const seen = new Set<string>()
  const sources: SkillSource[] = [
    { skillsDir: getRadiusSkillsDir(), kind: 'radius-user' },
    ...getDefaultSkillRoots()
      .map((skillsDir): SkillSource => ({ skillsDir, kind: 'radius-bundled', readOnly: true })),
    { skillsDir: getUserCodexSkillsDir(), kind: 'codex' },
  ]
  return sources.filter((source) => {
    if (seen.has(source.skillsDir)) return false
    seen.add(source.skillsDir)
    return true
  })
}

function uniquePaths(paths: string[]): string[] {
  return Array.from(new Set(paths.map((item) => resolve(item))))
}

function getSkillsCacheKey(sources = getSkillSources()): string {
  return [
    getSkillsStatePath(),
    ...sources.map((source) => source.skillsDir),
  ].join('\0')
}

async function readSkillFromDir(
  skillId: string,
  source: SkillSource,
  state?: SkillsState,
): Promise<SkillRead | null> {
  const skillsDir = source.skillsDir
  const skillDir = join(skillsDir, skillId)
  const skillPath = join(skillDir, 'SKILL.md')
  let content = ''
  try {
    content = await readFile(skillPath, 'utf8')
  } catch {
    return null
  }

  const frontmatter = parseSkillFrontmatter(content)
  if (!frontmatter?.name || !frontmatter.description) return null

  const enabled = frontmatter.system === true || state?.enabled?.[skillId] !== false
  return {
    skill: {
      id: skillId,
      name: frontmatter.name,
      description: frontmatter.description,
      enabled,
      path: skillDir,
      source: source.kind,
      readOnly: source.readOnly,
      author: frontmatter.author,
      version: frontmatter.version,
      hidden: frontmatter.hidden,
      system: frontmatter.system,
      toolsets: frontmatter.toolsets,
      tools: frontmatter.tools,
    },
    content,
  }
}

function getBundledBrowserHarnessSiteSkillPath(skillId: string): string | undefined {
  return getDefaultSkillPaths().find((candidate) => candidate.split(/[\\/]/).at(-2) === skillId)
}

function readBundledBrowserHarnessSiteSkillContent(skillId: string): Promise<string | null> {
  const cached = bundledBrowserHarnessSiteSkillContentCache.get(skillId)
  if (cached) return cached

  const pending = (async () => {
    const skillPath = getBundledBrowserHarnessSiteSkillPath(skillId)
    if (!skillPath) return null
    try {
      return await readFile(skillPath, 'utf8')
    } catch {
      return null
    }
  })()
  bundledBrowserHarnessSiteSkillContentCache.set(skillId, pending)
  return pending
}

function isKnownBundledBrowserHarnessSiteSkillContent(read: SkillRead): boolean {
  const hashes = BUNDLED_BROWSER_HARNESS_SITE_SKILL_SHA256[read.skill.id]
  if (!hashes) return false
  return hashes.has(createHash('sha256').update(read.content).digest('hex'))
}

async function isLegacyRadiusBrowserHarnessSiteSkillCopy(
  read: SkillRead,
  source: SkillSource,
): Promise<boolean> {
  if (!isBrowserHarnessSiteSkillId(read.skill.id)) return false
  if (source.kind !== 'radius-user') return false

  const bundledContent = await readBundledBrowserHarnessSiteSkillContent(read.skill.id)
  return (bundledContent !== null && read.content === bundledContent)
    || isKnownBundledBrowserHarnessSiteSkillContent(read)
}

function isRadiusBundledFallbackSkill(
  read: SkillRead,
  source: SkillSource,
): boolean {
  return source.kind === 'radius-bundled' && isBundledFallbackSkillId(read.skill.id)
}

function isVisibleSkill(skill: BrowserShellSkillConfig): boolean {
  return !skill.hidden && !skill.system
}

function shouldAutoLoadSkillPath(skill: BrowserShellSkillConfig): boolean {
  return !(skill.source === 'radius-bundled' && isBrowserHarnessSiteSkillId(skill.id))
}

async function loadSkillsRegistryUncached(): Promise<SkillsRegistry> {
  const sources = getSkillSources()
  await seedBundledDefaultSkills(getRadiusSkillsDir())
  await Promise.all(sources
    .filter((source) => !source.readOnly)
    .map((source) => mkdir(source.skillsDir, { recursive: true })))
  const state = await loadSkillsState()
  const byId = new Map<string, SkillRead>()
  const skills: BrowserShellSkillConfig[] = []
  const bundledFallbackSkills: SkillRead[] = []

  for (const source of sources) {
    let entries
    try {
      entries = await readdir(source.skillsDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || byId.has(entry.name)) continue
      const read = await readSkillFromDir(entry.name, source, state)
      if (read?.skill.enabled) {
        if (await isLegacyRadiusBrowserHarnessSiteSkillCopy(read, source)) continue
        if (isRadiusBundledFallbackSkill(read, source)) {
          bundledFallbackSkills.push(read)
          continue
        }
        byId.set(read.skill.id, read)
        if (isVisibleSkill(read.skill)) {
          skills.push(read.skill)
        }
      }
    }
  }

  for (const read of bundledFallbackSkills) {
    if (byId.has(read.skill.id)) continue
    byId.set(read.skill.id, read)
    if (isVisibleSkill(read.skill)) {
      skills.push(read.skill)
    }
  }

  skills.sort((a, b) => a.name.localeCompare(b.name))
  return { skills, byId }
}

async function loadSkillsRegistry(): Promise<SkillsRegistry> {
  const key = getSkillsCacheKey()
  const now = Date.now()
  if (skillsCache?.key === key) {
    if (skillsCache.registry && skillsCache.expiresAt > now) {
      return skillsCache.registry
    }
    if (skillsCache.promise) return skillsCache.promise
  }

  const pending = loadSkillsRegistryUncached()
  const entry: SkillsCacheEntry = {
    key,
    expiresAt: now + DEFAULT_SKILLS_CACHE_TTL_MS,
    promise: pending,
  }
  skillsCache = entry

  try {
    const registry = await pending
    if (skillsCache === entry) {
      skillsCache = {
        key,
        expiresAt: Date.now() + DEFAULT_SKILLS_CACHE_TTL_MS,
        registry,
      }
    }
    return registry
  } catch (error) {
    if (skillsCache === entry) skillsCache = null
    throw error
  }
}

export async function loadEnabledSkills(): Promise<BrowserShellSkillsLoadResponse> {
  try {
    const registry = await loadSkillsRegistry()
    return { success: true, skills: registry.skills }
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export async function getSkill(skillId: string): Promise<BrowserShellSkillsGetResponse> {
  try {
    const registry = await loadSkillsRegistry()
    const read = registry.byId.get(skillId)
    if (!read) {
      return { success: false, error: `Skill not found: ${skillId}` }
    }
    return { success: true, skill: read.skill, content: read.content }
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) }
  }
}

function skillIdFromMention(mention: MentionContextDescriptor): string {
  return (mention.commandId || mention.id || mention.label || '').trim().replace(/^\/+/, '')
}

/**
 * Resolve renderer-authored skill sentinels to trusted on-disk SKILL.md paths.
 * The renderer sends only a skill id; main owns the registry lookup so a
 * compromised renderer cannot smuggle an arbitrary filesystem path into a
 * provider-native skill input.
 */
export async function resolveSkillMentionPaths(
  mentionContexts: readonly MentionContextDescriptor[] | undefined,
): Promise<MentionContextDescriptor[] | undefined> {
  if (!mentionContexts?.some((mention) => mention.kind === 'skill' || mention.path === 'skill')) {
    return mentionContexts ? [...mentionContexts] : undefined
  }

  return Promise.all(mentionContexts.map(async (mention) => {
    if (mention.kind !== 'skill' && mention.path !== 'skill') return mention

    const skillId = skillIdFromMention(mention)
    if (!skillId) throw new Error('Selected skill is missing an id.')
    const result = await getSkill(skillId)
    if (!result.success || !result.skill?.enabled) {
      throw new Error(`Selected skill is unavailable or disabled: ${skillId}`)
    }
    return {
      ...mention,
      kind: 'skill' as const,
      path: join(result.skill.path, 'SKILL.md'),
    }
  }))
}

export async function loadEnabledSkillPaths(): Promise<string[]> {
  const registry = await loadSkillsRegistry()
  return uniquePaths(registry.skills
    .filter(shouldAutoLoadSkillPath)
    .map((skill) => join(skill.path, 'SKILL.md')))
}

export interface RadiusProductSkillRuntimeContext {
  skillPaths: string[]
  claudePluginPaths: string[]
}

/**
 * Resolve the effective enabled Radius product skills for native harness skill
 * discovery. This intentionally uses the same registry as the settings UI and
 * explicit skill mentions, so disabled skills stay disabled and user skills
 * can shadow bundled defaults.
 */
export async function loadRadiusProductSkillRuntimeContext(): Promise<RadiusProductSkillRuntimeContext> {
  const registry = await loadSkillsRegistry()
  const skillPaths: string[] = []
  const claudePluginPaths: string[] = []

  for (const skillId of BUNDLED_RADIUS_PRODUCT_SKILL_IDS) {
    const read = registry.byId.get(skillId)
    if (!read?.skill.enabled) continue

    skillPaths.push(join(read.skill.path, 'SKILL.md'))
    if (existsSync(join(read.skill.path, '.claude-plugin', 'plugin.json'))) {
      claudePluginPaths.push(read.skill.path)
    }
  }

  return {
    skillPaths: uniquePaths(skillPaths),
    claudePluginPaths: uniquePaths(claudePluginPaths),
  }
}

export async function generateSkillHint(): Promise<string> {
  const now = Date.now()
  if (skillHintCache && skillHintCache.expiresAt > now) {
    if (skillHintCache.value !== undefined) return skillHintCache.value
    if (skillHintCache.promise) return skillHintCache.promise
  }

  const expiresAt = now + DEFAULT_SKILLS_CACHE_TTL_MS
  const promise = buildSkillHint().then((value) => {
    skillHintCache = { expiresAt, value }
    return value
  }).catch((error) => {
    skillHintCache = null
    throw error
  })
  skillHintCache = { expiresAt, promise }
  return promise
}

async function buildSkillHint(): Promise<string> {
  const loaded = await loadEnabledSkills()
  const skills = loaded.skills ?? []
  if (!loaded.success || skills.length === 0) return ''

  const entries = skills.map((skill) => [
    `- **${skill.name}**: ${skill.description}`,
    `  Path: \`${join(skill.path, 'SKILL.md')}\``,
  ].join('\n'))

  return [
    '## Available Skills',
    '',
    'You have access to the following skills that extend your capabilities:',
    '',
    entries.join('\n\n'),
    '',
    'To use a skill, read its SKILL.md file at the path shown above. The file contains detailed instructions for that skill workflow.',
  ].join('\n')
}

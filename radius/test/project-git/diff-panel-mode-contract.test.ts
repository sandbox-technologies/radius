import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

function readSourceTree(directory: string): string {
  const chunks: string[] = []

  function collectSources(currentDirectory: string): void {
    for (const entry of readdirSync(currentDirectory).sort()) {
      const fullPath = join(currentDirectory, entry)
      if (statSync(fullPath).isDirectory()) {
        collectSources(fullPath)
      } else if (entry.endsWith('.mm')) {
        chunks.push(readFileSync(fullPath, 'utf8'))
      }
    }
  }

  collectSources(directory)
  return chunks.join('\n')
}

const PANEL_SOURCE = readFileSync(
  join(process.cwd(), 'src/renderer/features/project-git/diff/components/project-git-diff-panel.tsx'),
  'utf8',
)
const PANEL_CONSTANTS_SOURCE = readFileSync(
  join(process.cwd(), 'src/renderer/features/project-git/diff/lib/project-git-diff-panel-constants.ts'),
  'utf8',
)
const PANEL_CONTROLS_SOURCE = readFileSync(
  join(process.cwd(), 'src/renderer/features/project-git/diff/components/project-git-diff-panel-controls.tsx'),
  'utf8',
)
const PANEL_DATA_HOOK_SOURCE = readFileSync(
  join(process.cwd(), 'src/renderer/features/project-git/diff/hooks/use-project-git-diff-data.ts'),
  'utf8',
)
const PANEL_DATA_STATE_SOURCE = readFileSync(
  join(process.cwd(), 'src/renderer/features/project-git/diff/lib/project-git-diff-data-state.ts'),
  'utf8',
)
const PANEL_DATA_SOURCE = `${PANEL_DATA_HOOK_SOURCE}\n${PANEL_DATA_STATE_SOURCE}`
const PANEL_FILE_SECTION_COMPONENT_SOURCE = readFileSync(
  join(process.cwd(), 'src/renderer/features/project-git/diff/components/project-git-diff-file-section.tsx'),
  'utf8',
)
const PANEL_FILE_HEADER_SOURCE = readFileSync(
  join(process.cwd(), 'src/renderer/features/project-git/diff/components/project-git-diff-file-header.tsx'),
  'utf8',
)
const PANEL_FILE_TREE_COMPONENT_SOURCE = readFileSync(
  join(process.cwd(), 'src/renderer/features/project-git/diff/components/project-git-diff-file-tree.tsx'),
  'utf8',
)
const PANEL_FILE_NAME_SOURCE = readFileSync(
  join(process.cwd(), 'src/renderer/features/project-git/diff/lib/project-git-file-name.ts'),
  'utf8',
)
const PANEL_PLACEHOLDER_SOURCE = readFileSync(
  join(process.cwd(), 'src/renderer/features/project-git/diff/components/project-git-diff-placeholder.tsx'),
  'utf8',
)
const PANEL_FILE_SECTION_SOURCE = [
  PANEL_FILE_SECTION_COMPONENT_SOURCE,
  PANEL_FILE_HEADER_SOURCE,
  PANEL_PLACEHOLDER_SOURCE,
].join('\n')
const VIRTUAL_LIST_SOURCE = readFileSync(
  join(process.cwd(), 'src/renderer/features/project-git/diff/components/project-git-virtual-list.tsx'),
  'utf8',
)
const ROW_HEIGHT_SOURCE = readFileSync(
  join(process.cwd(), 'src/renderer/features/project-git/diff/lib/project-git-diff-row-height.ts'),
  'utf8',
)
const PANEL_TYPES_SOURCE = readFileSync(
  join(process.cwd(), 'src/renderer/features/project-git/diff/lib/project-git-diff-panel-types.ts'),
  'utf8',
)
const DIFF_INTERNAL_PAGE_SOURCE = readFileSync(
  join(process.cwd(), 'src/renderer/internal-pages/diffs/main.tsx'),
  'utf8',
)
const PANEL_FILE_TREE_LIB_SOURCE = readFileSync(
  join(process.cwd(), 'src/renderer/features/project-git/diff/lib/project-git-diff-file-tree.ts'),
  'utf8',
)
const PANEL_RENDERING_SOURCE = readFileSync(
  join(process.cwd(), 'src/renderer/features/project-git/diff/lib/project-git-diff-rendering.ts'),
  'utf8',
)
const PANEL_EDITOR_SOURCE = readFileSync(
  join(process.cwd(), 'src/renderer/features/project-git/diff/hooks/use-project-git-preferred-editor.ts'),
  'utf8',
)
const BRANCH_DIFF_SOURCE = readFileSync(
  join(process.cwd(), 'src/main/lib/project-git/branch-diff.ts'),
  'utf8',
)
const CONTRACTS_SOURCE = readFileSync(
  join(process.cwd(), 'src/shared/project-git/contracts.ts'),
  'utf8',
)
const PROJECT_GIT_IPC_SOURCE = readFileSync(
  join(process.cwd(), 'src/main/lib/project-git/project-git-ipc.ts'),
  'utf8',
)
const PROJECT_GIT_BACKGROUND_SOURCE = readFileSync(
  join(process.cwd(), 'src/main/lib/project-git/project-git-background.ts'),
  'utf8',
)
const PROJECT_GIT_WORKER_SOURCE = readFileSync(
  join(process.cwd(), 'src/main/lib/project-git/project-git-worker.ts'),
  'utf8',
)
const PROJECT_GIT_PREWARM_SOURCE = readFileSync(
  join(process.cwd(), 'src/renderer/features/project-git/diff/hooks/use-project-git-diff-prewarm.ts'),
  'utf8',
)
const PRELOAD_SOURCE = readFileSync(
  join(process.cwd(), 'src/preload/lib/browser-shell.ts'),
  'utf8',
)
const GLOBAL_SOURCE = readFileSync(
  join(process.cwd(), 'src/renderer/global.d.ts'),
  'utf8',
)
const BROWSER_SHELL_STYLES_SOURCE = readFileSync(
  join(process.cwd(), 'src/renderer/shared/styles/browser-shell.css'),
  'utf8',
)
const SETTINGS_STORE_SOURCE = readFileSync(
  join(process.cwd(), 'src/main/features/settings/settings-preferences-store.ts'),
  'utf8',
)
const SETTINGS_SNAPSHOT_SOURCE = readFileSync(
  join(process.cwd(), 'src/main/features/settings/settings-snapshot-builder.ts'),
  'utf8',
)
const NATIVE_SETTINGS_SOURCE = readSourceTree(join(process.cwd(), 'native/macos-settings/src'))
const ELECTRON_VITE_SOURCE = readFileSync(
  join(process.cwd(), 'electron.vite.config.ts'),
  'utf8',
)
const RADIUS_CORE_CAPABILITIES_SOURCE = readFileSync(
  join(process.cwd(), 'src/shared/radius-core-surfaces/capabilities.ts'),
  'utf8',
)
const CORONA_API_SOURCE = readFileSync(
  join(process.cwd(), 'src/shared/radius-core-surfaces/corona-api.ts'),
  'utf8',
)
const BROWSER_SHELL_SHIM_SOURCE = readFileSync(
  join(process.cwd(), 'src/renderer/features/radius-core-surfaces/browser-shell-shim.ts'),
  'utf8',
)

test('diff panel enables staged and unstaged scope options', () => {
  assert.match(PANEL_CONTROLS_SOURCE, /\{ value: 'staged', label: 'Staged' \}/)
  assert.match(PANEL_CONTROLS_SOURCE, /\{ value: 'unstaged', label: 'Unstaged' \}/)
  assert.match(PANEL_CONTROLS_SOURCE, /\{ value: 'last-turn', label: 'Last turn' \}/)
  assert.match(PANEL_CONTROLS_SOURCE, /enabled=\{option\.value !== 'last-turn' \|\| turnAvailable\}/)
  assert.match(PANEL_CONTROLS_SOURCE, /const activeValue: ProjectGitDiffScopeValue = turnActive \? 'last-turn' : mode/)
})

test('last-turn diff panel can fall back to Pi summary files', () => {
  assert.match(PANEL_TYPES_SOURCE, /turnFiles\?: ProjectGitDiffTurnFile\[\]/)
  assert.match(PANEL_SOURCE, /useProjectGitDiffData\(\{[\s\S]*projectPath,[\s\S]*turnId,[\s\S]*turnFiles,[\s\S]*onInitialContentReady,[\s\S]*\}\)/)
  assert.match(PANEL_DATA_HOOK_SOURCE, /normalizeTurnFallbackFiles\(turnFiles, projectPath\)/)
  assert.match(PANEL_DATA_HOOK_SOURCE, /fileProjectPath && fileProjectPath !== targetProjectPath/)
  assert.match(PANEL_DATA_HOOK_SOURCE, /const path = normalizeTurnFilePath\(file\.path, targetProjectPath\)\s+if \(!path\) return \[\]/)
  assert.match(PANEL_DATA_HOOK_SOURCE, /const hasJournalTurnIdentity = Boolean\(inputConversationId && inputTurnId\)/)
  assert.match(PANEL_DATA_HOOK_SOURCE, /const turnFallbackActive = !hasJournalTurnIdentity &&/)
  assert.match(PANEL_DATA_HOOK_SOURCE, /turnId: hasJournalTurnIdentity \? inputTurnId : null/)
  assert.match(PANEL_DATA_HOOK_SOURCE, /conversationId: target\.conversationId \?\? ''/)
  assert.match(PANEL_DATA_HOOK_SOURCE, /response\.errorType !== 'turn-not-found'/)
  assert.match(PANEL_DATA_HOOK_SOURCE, /mergeTurnEnumerateWithFallback\(target, response, turnFallbackFilesRef\.current\)/)
  assert.match(PANEL_DATA_HOOK_SOURCE, /void loadDiff\(\)[\s\S]*\}, \[loadDiff, normalizedTurnFallbackSignature\]\)/)
  assert.doesNotMatch(PANEL_DATA_HOOK_SOURCE, /clearPendingAutomaticLoadCommits,[\s\S]*normalizedTurnFallbackFiles,[\s\S]*projectPath,[\s\S]*requestedTarget/)
  assert.match(PANEL_DATA_HOOK_SOURCE, /fallbackFileResponse\(target\.projectPath, fallback, file\.mode \?\? target\.mode\)/)
  assert.match(PANEL_DATA_HOOK_SOURCE, /window\.browserShell\.projectGit\.turnDiffFiles/)
  assert.match(PANEL_DATA_HOOK_SOURCE, /file\.firstChangedLine/)
  assert.match(PANEL_DATA_HOOK_SOURCE, /@@ -\$\{firstChangedLine\}/)
  assert.match(PANEL_TYPES_SOURCE, /ProjectGitDiffMode \| 'last-turn'/)
  assert.match(PANEL_SOURCE, /if \(isTurnDiff\) \{[\s\S]*onSelectionChange\(\{ mode: 'last-turn', baseBranch: null \}\)/)
  assert.match(DIFF_INTERNAL_PAGE_SOURCE, /selection\.mode === 'last-turn' \? null : selection\.mode/)
  assert.match(DIFF_INTERNAL_PAGE_SOURCE, /selection\.mode === 'last-turn' \? null : selection\.baseBranch/)
})

test('diff renderer cleanup keeps orchestration split from state, header, and placeholder helpers', () => {
  assert.match(PANEL_DATA_HOOK_SOURCE, /from '\.\.\/lib\/project-git-diff-data-state'/)
  assert.match(PANEL_DATA_STATE_SOURCE, /export function createDiffTarget/)
  assert.match(PANEL_DATA_STATE_SOURCE, /export function commitSummarySuccess/)
  assert.match(PANEL_DATA_STATE_SOURCE, /export async function loadFileEntry/)
  assert.match(PANEL_FILE_SECTION_COMPONENT_SOURCE, /from '\.\/project-git-diff-file-header'/)
  assert.match(PANEL_FILE_SECTION_COMPONENT_SOURCE, /from '\.\/project-git-diff-placeholder'/)
  assert.match(PANEL_FILE_HEADER_SOURCE, /data-inspector-diff-header-action/)
  assert.match(PANEL_FILE_HEADER_SOURCE, /onKeyDown=\{\(event\) => event\.stopPropagation\(\)\}/)
  assert.match(PANEL_PLACEHOLDER_SOURCE, /export function DiffFilePlaceholderBody/)
})

test('diff panel sends selected mode through enumerate and file requests', () => {
  assert.match(PANEL_DATA_SOURCE, /const requestedTarget = React\.useMemo/)
  assert.match(PANEL_DATA_SOURCE, /mode: target\.mode/)
  assert.match(PANEL_SOURCE, /mode=\{selectedDiffMode\}/)
  assert.match(PANEL_DATA_SOURCE, /currentBlobOid: pending\.target\.currentBlobOid/)
  assert.match(PANEL_DATA_SOURCE, /branchDiffFiles/)
})

test('diff panel hides branch selector outside branch mode', () => {
  assert.match(PANEL_SOURCE, /selectedDiffMode === 'branch' \?/)
  assert.match(PANEL_SOURCE, /<BranchCompareSelector/)
  assert.match(PANEL_SOURCE, /className="flex h-8 shrink-0 items-center pb-1 pl-3\.5 pr-2"/)
  assert.doesNotMatch(PANEL_SOURCE, /DiffComparisonSummary/)
})

test('branch comparison uses status metadata before the first branch summary loads', () => {
  assert.match(PANEL_TYPES_SOURCE, /export type BranchOptionsState = \{[\s\S]*currentBranch: string \| null[\s\S]*defaultBranch: string \| null/)
  assert.match(PANEL_DATA_SOURCE, /currentBranch: response\.currentBranch/)
  assert.match(PANEL_DATA_SOURCE, /defaultBranch: response\.defaultBranch/)
  assert.match(PANEL_SOURCE, /const currentBranchFromOptions = React\.useMemo/)
  assert.match(PANEL_SOURCE, /branchOptionsState\.branches\.find\(\(branch\) => branch\.isCurrent\)\?\.name/)
  assert.match(PANEL_SOURCE, /const displayedCurrentBranch = showSelectedTargetContent/)
  assert.match(PANEL_SOURCE, /const displayedBaseBranch = selectedBaseBranch/)
  assert.match(PANEL_SOURCE, /currentBranch=\{displayedCurrentBranch\}/)
  assert.match(PANEL_SOURCE, /baseBranch=\{displayedBaseBranch\}/)
  assert.doesNotMatch(PANEL_SOURCE, /currentBranch=\{showSelectedTargetContent \? state\.currentBranch : null\}/)
  assert.doesNotMatch(PANEL_SOURCE, /baseBranch=\{selectedBaseBranch \?\? \(showSelectedTargetContent \? state\.baseBranch : null\)\}/)
})

test('diff panel renders headers before loading expensive file bodies', () => {
  assert.match(PANEL_CONSTANTS_SOURCE, /export const PROJECT_GIT_DIFF_RENDERED_FILE_PAGE_SIZE = 50/)
  assert.match(PANEL_DATA_SOURCE, /const AUTO_RELOAD_DIFF_PANEL = import\.meta\.env\.VITE_INSPECTOR_PROJECT_GIT_AUTO_RELOAD === '1'/)
  assert.match(PANEL_DATA_SOURCE, /const autoLoadFileIndexes = selectAutoLoadFileIndexes\(files\)/)
  assert.match(PANEL_DATA_SOURCE, /shouldAutoLoadBody: autoLoadFileIndexes\.has\(fileIndex\)/)
  assert.match(PANEL_DATA_SOURCE, /traceProjectGit\('load:headers-ready'/)
  assert.match(PANEL_DATA_SOURCE, /commitSummarySuccess\(current, target, targetKey, response, requestId\)/)
  assert.match(PANEL_DATA_SOURCE, /function createSummarySnapshot/)
  assert.doesNotMatch(PANEL_DATA_SOURCE, /hydrateInitialFileEntries/)
  assert.doesNotMatch(PANEL_DATA_SOURCE, /INITIAL_FILE_BODY_HYDRATION_LIMIT/)
  assert.doesNotMatch(PANEL_DATA_SOURCE, /preloadInitialFileEntries/)
  assert.match(PANEL_DATA_SOURCE, /onInitialContentReady/)
  assert.match(PANEL_DATA_SOURCE, /window\.requestAnimationFrame/)
})

test('diff panel auto-load policy reveals only bounded small file bodies', () => {
  assert.match(PANEL_DATA_SOURCE, /const AUTO_LOAD_MAX_FILES_PER_RENDERED_PAGE = 10/)
  assert.match(PANEL_DATA_SOURCE, /const AUTO_LOAD_MAX_CHANGED_LINES_PER_RENDERED_PAGE = 400/)
  assert.match(PANEL_DATA_SOURCE, /const AUTO_LOAD_MAX_CHANGED_LINES_PER_FILE = 120/)
  assert.match(PANEL_DATA_SOURCE, /const MEDIUM_DIFF_CHANGED_LINE_LIMIT = 400/)
  assert.match(PANEL_DATA_SOURCE, /const CODEX_LARGE_DIFF_FILE_COUNT_LIMIT = 128/)
  assert.match(PANEL_DATA_SOURCE, /const CODEX_LARGE_DIFF_CHANGED_LINE_LIMIT = 9_000/)
  assert.match(PANEL_DATA_SOURCE, /const CODEX_LARGE_DIFF_CHANGED_BYTE_LIMIT = 12 \* 1024 \* 1024/)
  assert.match(PANEL_DATA_SOURCE, /const CODEX_HARD_FILE_CHANGED_LINE_LIMIT = 15_000/)
  assert.match(PANEL_DATA_SOURCE, /const CODEX_HARD_FILE_CHANGED_BYTE_LIMIT = 3 \* 1024 \* 1024/)
  assert.match(PANEL_DATA_SOURCE, /const CODEX_HARD_FILE_MAX_CHANGED_LINE_BYTE_LIMIT = 1024 \* 1024/)
  assert.match(PANEL_DATA_SOURCE, /const AUTO_LOAD_MAX_CONTENT_BYTES = 160 \* 1024/)
  assert.match(PANEL_DATA_SOURCE, /const AUTO_LOAD_MAX_CONCURRENT_FILE_BODIES = AUTO_LOAD_MAX_FILES_PER_RENDERED_PAGE/)
  assert.match(PANEL_DATA_SOURCE, /function selectAutoLoadFileIndexes/)
  assert.match(PANEL_DATA_SOURCE, /pageStartIndex \+= PROJECT_GIT_DIFF_RENDERED_FILE_PAGE_SIZE/)
  assert.match(PANEL_DATA_SOURCE, /selectedFileCount >= AUTO_LOAD_MAX_FILES_PER_RENDERED_PAGE/)
  assert.match(PANEL_DATA_SOURCE, /selectedChangedLines \+ changedLines > AUTO_LOAD_MAX_CHANGED_LINES_PER_RENDERED_PAGE/)
  assert.match(PANEL_DATA_SOURCE, /function isAutoLoadCandidate/)
  assert.match(PANEL_DATA_SOURCE, /getChangedLineCount\(file\) <= AUTO_LOAD_MAX_CHANGED_LINES_PER_FILE/)
  assert.match(PANEL_DATA_SOURCE, /return \{ kind: 'pending' \}/)
  assert.match(PANEL_DATA_SOURCE, /return \{ kind: 'deferred', reason: 'manual-load', canLoad: true \}/)
  assert.doesNotMatch(PANEL_DATA_SOURCE, /HEADERS_ONLY_FILE_LIMIT/)
  assert.doesNotMatch(PANEL_DATA_SOURCE, /LOW_RISK_AUTO_LOAD_FILE_LIMIT/)
})

test('project git summary fills normal unknown line stats with Codex-style bounds', () => {
  assert.match(BRANCH_DIFF_SOURCE, /const SUMMARY_UNKNOWN_RENDER_FILE_MAX_BYTES = 3 \* 1024 \* 1024/)
  assert.match(BRANCH_DIFF_SOURCE, /const SUMMARY_UNKNOWN_TEXT_STATS_MAX_BYTES = 12 \* 1024 \* 1024/)
  assert.match(BRANCH_DIFF_SOURCE, /const SUMMARY_UNKNOWN_TOTAL_MAX_BYTES = 12 \* 1024 \* 1024/)
  assert.match(BRANCH_DIFF_SOURCE, /const SUMMARY_UNKNOWN_MAX_CHANGED_LINE_BYTES = 1024 \* 1024/)
  assert.match(BRANCH_DIFF_SOURCE, /enumerateNativeWorkdirDiffAgainstRef\(dir, baseCommitOid, scopePrefix, options\)/)
  assert.match(BRANCH_DIFF_SOURCE, /function addBoundedUnknownLineStats/)
  assert.match(BRANCH_DIFF_SOURCE, /function measureUnknownEntryForSummary/)
  assert.match(BRANCH_DIFF_SOURCE, /function isFolderOnlyDiffEntry/)
  assert.match(BRANCH_DIFF_SOURCE, /if \(isFolderOnlyDiffEntry\(entry\)\) return \[\]/)
  assert.match(BRANCH_DIFF_SOURCE, /additions: lineStats\.lineCount/)
  assert.match(BRANCH_DIFF_SOURCE, /const tooLarge = changedBytes > SUMMARY_UNKNOWN_RENDER_FILE_MAX_BYTES/)
  assert.match(BRANCH_DIFF_SOURCE, /renderBlockReason: 'directory'/)
  assert.match(BRANCH_DIFF_SOURCE, /renderBlockReason: tooLarge \? 'hard-file-limit' : undefined/)
  assert.match(CONTRACTS_SOURCE, /renderBlockReason\?: 'directory' \| 'hard-file-limit'/)
  assert.match(CONTRACTS_SOURCE, /False only when line counts are intentionally deferred because summary inspection was unsafe\./)
})

test('diff panel queues automatic body loads and size-checks before rendering', () => {
  assert.match(PANEL_DATA_SOURCE, /const FILE_BODY_BATCH_DELAY_MS = 16/)
  assert.match(PANEL_DATA_SOURCE, /fileBodyBatchRef/)
  assert.match(PANEL_DATA_SOURCE, /function makeFileBodyBatchKey/)
  assert.match(PANEL_DATA_SOURCE, /autoLoadQueueRef/)
  assert.match(PANEL_DATA_SOURCE, /autoLoadActiveKeysRef/)
  assert.match(PANEL_SOURCE, /onVisibleRangeChange=\{handleVisibleRangeChange\}/)
  assert.match(PANEL_SOURCE, /entry\.load\.kind === 'pending' \|\| entry\.load\.kind === 'refreshing'/)
  assert.match(PANEL_SOURCE, /requestFileLoad\(entry\.key\)/)
  assert.match(PANEL_DATA_SOURCE, /autoLoadActiveKeysRef\.current\.size < AUTO_LOAD_MAX_CONCURRENT_FILE_BODIES/)
  assert.match(PANEL_DATA_SOURCE, /requestBatchedFileBody\(loadTarget, target\)/)
  assert.match(PANEL_DATA_SOURCE, /window\.browserShell\.projectGit\.branchDiffFiles/)
  assert.match(PANEL_DATA_SOURCE, /options\.automatic && patchBytes > AUTO_LOAD_MAX_CONTENT_BYTES/)
  assert.match(PANEL_DATA_SOURCE, /options\.automatic && loadedBytes > AUTO_LOAD_MAX_CONTENT_BYTES/)
  assert.match(PANEL_DATA_SOURCE, /reason: 'content-size'/)
  assert.match(PANEL_DATA_SOURCE, /kind: 'too-large'/)
  assert.match(PANEL_DATA_SOURCE, /function createSummaryBlockedLoadState/)
  assert.match(PANEL_DATA_SOURCE, /reason: 'directory'/)
  assert.match(PANEL_DATA_SOURCE, /title: 'Folder not shown'/)
  assert.match(PANEL_DATA_SOURCE, /function createHardFileLimitLoadState/)
  assert.match(PANEL_DATA_SOURCE, /function getHardFileLimitMessage/)
  assert.match(PANEL_DATA_SOURCE, /function formatBytes/)
  assert.match(PANEL_DATA_SOURCE, /isHardFileLimitExceeded/)
})

test('diff panel keeps file keys unique when the running main process has older summary data', () => {
  assert.match(PANEL_DATA_SOURCE, /function makeFileEntryRevision/)
  assert.match(PANEL_DATA_SOURCE, /file\.revision \?\?/)
  assert.match(PANEL_DATA_SOURCE, /file\.path/)
  assert.match(PANEL_DATA_SOURCE, /file\.baseBlobOid \?\? 'null'/)
  assert.match(PANEL_DATA_SOURCE, /file\.currentBlobOid \?\? 'null'/)
})

test('diff panel body batcher falls back when the new batch preload is not available', () => {
  assert.match(PANEL_DATA_SOURCE, /typeof window\.browserShell\.projectGit\.branchDiffFiles === 'function'/)
  assert.match(PANEL_DATA_SOURCE, /window\.browserShell\.projectGit\.branchDiffFile/)
  assert.match(PANEL_DATA_SOURCE, /pendingRequests\.forEach\(\(pending\) => pending\.reject\(normalizedError\)\)/)
})

test('diff panel keeps body rendering stable across automatic loads and cached targets', () => {
  assert.match(PANEL_DATA_SOURCE, /bodiesByRevisionKey/)
  assert.match(PANEL_DATA_SOURCE, /revisionBodyKey/)
  assert.match(PANEL_TYPES_SOURCE, /bodyMetadata: FileDiffMetadata \| null/)
  assert.match(PANEL_DATA_SOURCE, /function makeRevisionBodyKey/)
  assert.match(PANEL_DATA_SOURCE, /function canReuseRevisionBody/)
  assert.match(PANEL_DATA_SOURCE, /function isReusableBodyLoad/)
  assert.match(PANEL_DATA_SOURCE, /function getBodyMetadata\(load: FileLoadState\): FileDiffMetadata \| null/)
  assert.match(PANEL_DATA_SOURCE, /bodyMetadata: getBodyMetadata\(load\)/)
  assert.match(PANEL_DATA_SOURCE, /function clearTransientBodySnapshots/)
  assert.match(PANEL_DATA_SOURCE, /snapshot\.load\.kind === 'loading'/)
  assert.match(PANEL_DATA_SOURCE, /pendingAutomaticLoadCommitsRef/)
  assert.match(PANEL_DATA_SOURCE, /queueAutomaticLoadCommit/)
  assert.match(PANEL_DATA_SOURCE, /window\.requestAnimationFrame\(flushPendingAutomaticLoadCommits\)/)
  assert.match(PANEL_DATA_SOURCE, /if \(!automatic && target\.load\.kind !== 'refreshing'\)/)
  assert.match(PANEL_DATA_SOURCE, /function updateFileLoads\(state: DiffPanelState, updates: FileLoadUpdate\[\]\)/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /const bodyMetadata = entry\.bodyMetadata/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /const renderedMetadata = React\.useMemo/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /bodyMetadata \?\? placeholderMetadata\(entry\)/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /const DIFF_FILE_STYLE = \{/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /display: 'block'/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /className="block w-full min-w-0"/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /fileDiff=\{renderedMetadata\}/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /const diffOptions = React\.useMemo/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /\.\.\.DIFF_OPTIONS/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /themeType,/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /options=\{diffOptions\}/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /const renderedBodyIdentity = bodyMetadata \? getRenderedBodyIdentity\(entry, bodyMetadata\) : null/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /const shouldShowPlaceholderBody = !collapsed && !hasRenderedBody/)
  assert.doesNotMatch(PANEL_FILE_SECTION_SOURCE, /paintedBodyIdentity/)
  assert.doesNotMatch(PANEL_FILE_SECTION_SOURCE, /plainRenderedBodyIdentity/)
  assert.doesNotMatch(PANEL_FILE_SECTION_SOURCE, /paintReserveHeight/)
  assert.doesNotMatch(PANEL_FILE_SECTION_SOURCE, /DIFF_BODY_PAINT/)
  assert.doesNotMatch(PANEL_FILE_SECTION_SOURCE, /markRenderedBodyPainted/)
  assert.doesNotMatch(PANEL_FILE_SECTION_SOURCE, /isRenderedDiffBodyPainted/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /className="relative w-full min-w-0"/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /VirtualizerContext\.Provider value=\{undefined\}/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /key=\{`\$\{hasRenderedBody \? 'plain' : 'virtual'\}:/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /\{shouldShowPlaceholderBody \? \(/)
  assert.doesNotMatch(PANEL_FILE_SECTION_SOURCE, /shouldShowPaintReserveOverlay/)
  assert.doesNotMatch(PANEL_FILE_SECTION_SOURCE, /DiffBodyPaintOverlay/)
  // Rows live in pre-reserved slots in the panel's own virtual list; the old
  // per-row scroll-preservation machinery must stay deleted.
  assert.doesNotMatch(PANEL_FILE_SECTION_SOURCE, /usePreserveScrollAnchorOnLoadChange/)
  assert.doesNotMatch(PANEL_FILE_SECTION_SOURCE, /preserveScrollOnBodyReady/)
  assert.doesNotMatch(PANEL_FILE_SECTION_SOURCE, /findScrollParent/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /cacheKey: `project-git-placeholder:\$\{entry\.key\}`/)
  assert.doesNotMatch(PANEL_FILE_SECTION_SOURCE, /function DiffFileBody/)
  assert.doesNotMatch(PANEL_FILE_SECTION_SOURCE, /project-git-placeholder:\$\{entry\.key\}:\$\{entry\.load\.kind\}/)
})

test('diff panel positions scroll by exact arithmetic through the virtual list', () => {
  assert.match(PANEL_SOURCE, /const scrollTargetIdentity = `\$\{state\.loadedTarget\?\.kind \?\? 'project'\}/)
  assert.match(PANEL_SOURCE, /previousScrollTargetIdentityRef/)
  assert.match(PANEL_SOURCE, /listRef\.current\?\.scrollToIndex\(selectedFileIndex\)/)
  assert.match(PANEL_SOURCE, /listRef\.current\?\.scrollToTop\(\)/)
  // Deterministic row heights: estimates come from hunk metadata before any
  // row renders, and the list self-corrects from measurements with exact
  // scroll anchoring instead of timers, double-rAF, or overflow-anchor hacks.
  assert.match(PANEL_SOURCE, /import \{ estimateDiffRowHeight \} from '\.\.\/lib\/project-git-diff-row-height'/)
  assert.match(ROW_HEIGHT_SOURCE, /export function estimateDiffRowHeight\(entry: FileEntry, collapsed = false\): number/)
  assert.match(ROW_HEIGHT_SOURCE, /source: 'collapsed'/)
  assert.match(ROW_HEIGHT_SOURCE, /height: DIFF_ROW_HEADER_HEIGHT/)
  // Loaded rows count per-hunk patch lines plus one separator per collapsed
  // gap — never the file-level unifiedLineCount, which also counts every
  // unchanged line hidden inside the gaps.
  assert.match(ROW_HEIGHT_SOURCE, /patchLineCount \+= hunk\.unifiedLineCount/)
  assert.match(ROW_HEIGHT_SOURCE, /if \(hunk\.collapsedBefore > 0\) separatorCount \+= 1/)
  assert.doesNotMatch(ROW_HEIGHT_SOURCE, /metadata\.unifiedLineCount/)
  // Unloaded auto-loading rows reserve space from enumerate line stats so the
  // scrollbar approximates the full diff from the first frame.
  assert.match(ROW_HEIGHT_SOURCE, /entry\.hasLineStats && willLoadBodyWithoutUserAction\(entry\.load\)/)
  assert.match(ROW_HEIGHT_SOURCE, /entry\.additions \+ entry\.deletions/)
  assert.doesNotMatch(PANEL_SOURCE, /INITIAL_SCROLL_PRESERVATION_SUPPRESSION_MS/)
  assert.doesNotMatch(PANEL_SOURCE, /suppressInitialScrollPreservation/)
  assert.doesNotMatch(PANEL_SOURCE, /overflowAnchor/)
  assert.doesNotMatch(PANEL_SOURCE, /requestAnimationFrame/)
  assert.doesNotMatch(PANEL_SOURCE, /scrollDiffPanelToTop/)
  assert.doesNotMatch(PANEL_SOURCE, /scrollIntoView/)
  assert.match(VIRTUAL_LIST_SOURCE, /export function computeRowOffsets/)
  assert.match(VIRTUAL_LIST_SOURCE, /export function findRowIndexAt/)
  assert.match(VIRTUAL_LIST_SOURCE, /export function findVisibleRange/)
  assert.match(VIRTUAL_LIST_SOURCE, /export function createVirtualListLayout/)
  assert.match(VIRTUAL_LIST_SOURCE, /const layout = React\.useMemo/)
  assert.match(VIRTUAL_LIST_SOURCE, /\}, \[measurementVersion, rows\]\)/)
  assert.match(VIRTUAL_LIST_SOURCE, /export function resolveAnchoredScrollTop/)
  assert.match(VIRTUAL_LIST_SOURCE, /resolveAnchoredScrollTop\(previous\.layout, layout, previous\.scrollTop\)/)
  assert.match(VIRTUAL_LIST_SOURCE, /container\.scrollTop = target/)
  assert.doesNotMatch(VIRTUAL_LIST_SOURCE, /const \[scrollTop, setScrollTop\]/)
  assert.doesNotMatch(VIRTUAL_LIST_SOURCE, /setScrollTop\(/)
  assert.doesNotMatch(VIRTUAL_LIST_SOURCE, /rowKeys\.indexOf/)
  assert.match(VIRTUAL_LIST_SOURCE, /publishVisibleRange\(nextScrollTop, viewportHeightRef\.current\)/)
  assert.match(VIRTUAL_LIST_SOURCE, /export const VirtualList = React\.memo\(VirtualListImpl\)/)
  assert.match(VIRTUAL_LIST_SOURCE, /new ResizeObserver/)
  assert.match(VIRTUAL_LIST_SOURCE, /export function shouldRecordMeasuredHeight/)
  assert.match(VIRTUAL_LIST_SOURCE, /if \(!shouldRecordMeasuredHeight\(known, estimated, measuredHeight\)\) continue/)
  assert.match(VIRTUAL_LIST_SOURCE, /data-virtual-row-key/)
  // Content transitions (placeholder -> skeleton -> body) invalidate stale
  // measurements pre-paint so rows below move down in the same frame.
  assert.match(VIRTUAL_LIST_SOURCE, /export function dropStaleMeasurements/)
  assert.match(VIRTUAL_LIST_SOURCE, /measurementIdentity/)
  assert.match(VIRTUAL_LIST_SOURCE, /dropStaleMeasurements\(rows, previousMeasurementsRef\.current, measuredHeightsRef\.current\)/)
})

test('diff panel uses path-summary watcher refreshes without blanking cached rows', () => {
  assert.match(PANEL_DATA_SOURCE, /const AUTO_RELOAD_DIFF_PANEL = import\.meta\.env\.VITE_INSPECTOR_PROJECT_GIT_AUTO_RELOAD === '1'/)
  assert.match(PANEL_DATA_SOURCE, /useProjectGitAutoReload\(\{/)
  assert.match(PANEL_DATA_SOURCE, /enabled: AUTO_RELOAD_DIFF_PANEL\s*&&/)
  assert.match(PANEL_DATA_SOURCE, /patchSummaryRef/)
  assert.match(PANEL_DATA_SOURCE, /branchDiffPathSummary/)
  assert.match(PANEL_DATA_SOURCE, /patchSummarySuccess/)
  assert.match(PANEL_DATA_SOURCE, /clearSummaryRefresh/)
  assert.match(PANEL_SOURCE, /aria-label="Refresh diffs"/)
})

test('diff panel renders rows only from the selected target summary cache', () => {
  assert.match(PANEL_DATA_SOURCE, /export function useProjectGitDiffData/)
  assert.match(PANEL_DATA_SOURCE, /summariesByTargetKey/)
  assert.match(PANEL_DATA_SOURCE, /bodiesByTargetKey/)
  assert.match(PANEL_DATA_SOURCE, /loadingSummaryKeys/)
  assert.match(PANEL_DATA_SOURCE, /const SUMMARY_CACHE_MAX_TARGETS = 6/)
  assert.match(PANEL_DATA_SOURCE, /function makeTargetKey\(target: DiffTarget\)/)
  assert.match(PANEL_DATA_SOURCE, /function makeExactBodyKey/)
  assert.match(PANEL_DATA_SOURCE, /function makeBodyFamilyKey/)
  assert.match(PANEL_DATA_SOURCE, /kind: 'refreshing'/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /entry\.bodyMetadata/)
  assert.match(PANEL_SOURCE, /entry\.load\.kind === 'pending' \|\| entry\.load\.kind === 'refreshing'/)
  assert.match(PANEL_DATA_SOURCE, /function beginLoadingState\(current: DiffPanelState, target: DiffTarget, requestId: number\)/)
  assert.match(PANEL_DATA_SOURCE, /return syncSelectedTargetState\(next, target, targetKey\)/)
  assert.match(PANEL_DATA_SOURCE, /Boolean\(state\.summariesByTargetKey\[requestedTargetKey\]\)/)
  assert.doesNotMatch(PANEL_DATA_SOURCE, /setState\(\(current\) => \(\{ \.\.\.current, loading: true, error: null \}\)\)/)
  assert.match(PANEL_DATA_SOURCE, /requestId !== requestIdRef\.current \|\| !diffTargetsEqual\(target, requestedTargetRef\.current\)/)
  assert.match(PANEL_SOURCE, /\(\) => hasLoadedSelectedTarget \? state\.files : \[\]/)
  assert.match(PANEL_SOURCE, /useDiffHeaderTotals\(selectedTargetFiles\)/)
  assert.match(PANEL_SOURCE, /const showLoadingState = !showSelectedTargetContent/)
  assert.match(PANEL_SOURCE, /selectedTargetFiles\.length === 0/)
  assert.match(PANEL_SOURCE, /<RefreshCw className=\{state\.loading \? 'size-3\.5 animate-spin' : 'size-3\.5'\}/)
})

test('diff panel uses the centered status treatment for loading and empty states', () => {
  assert.match(PANEL_SOURCE, /showLoadingState \? \(\s*<DiffPanelStatusMessage\s*title="Loading diffs"/)
  assert.match(PANEL_SOURCE, /function EmptyDiffState/)
  assert.match(PANEL_SOURCE, /<DiffPanelStatusMessage\s*title=\{copy\.title\}\s*subtitle=\{copy\.subtitle\}/)
  assert.match(PANEL_SOURCE, /function DiffPanelStatusMessage/)
  assert.match(PANEL_SOURCE, /absolute inset-0 flex min-h-0 flex-col items-center justify-center/)
  assert.doesNotMatch(PANEL_SOURCE, /px-3 py-3 text-xs text-neutral-500[^\\n]*Loading diffs/)
})

test('diff panel virtualizes all file rows and uses the file tree as the whole-diff index', () => {
  assert.match(PANEL_CONSTANTS_SOURCE, /export const PROJECT_GIT_DIFF_RENDERED_FILE_PAGE_SIZE = 50/)
  assert.match(PANEL_SOURCE, /import \{ WorkerPoolContextProvider \} from '@pierre\/diffs\/react'/)
  assert.match(PANEL_SOURCE, /import \{ Folders, RefreshCw \} from 'lucide-react'/)
  assert.doesNotMatch(PANEL_SOURCE, /Close diff viewer/)
  assert.doesNotMatch(PANEL_SOURCE, /<X className="size-4"/)
  assert.match(PANEL_SOURCE, /import \{ ProjectGitDiffFileTree \} from '\.\/project-git-diff-file-tree'/)
  assert.match(
    PANEL_SOURCE,
    /className="browser-shell-diff-panel relative flex h-full w-full min-w-0 flex-col overflow-hidden"/,
    'diff panel should fill a resized drawer instead of leaving blank drawer surface to the right',
  )
  assert.match(PANEL_SOURCE, /overflow-x-hidden overflow-y-scroll/)
  assert.doesNotMatch(PANEL_SOURCE, /overflow-x-auto overflow-y-scroll/)
  // Every changed file row goes through the existing exact-height virtual list:
  // no paging, no Pierre outer Virtualizer, no "Load 50 more diffs" footer.
  assert.match(PANEL_SOURCE, /selectedFileKeysByTargetKey/)
  assert.match(PANEL_SOURCE, /fileTreeOpenByTargetKey/)
  assert.doesNotMatch(PANEL_TYPES_SOURCE, /onClose: \(\) => void/)
  assert.doesNotMatch(PANEL_SOURCE, /onClose/)
  assert.match(PANEL_SOURCE, /const hasFileTree = showSelectedTargetContent && selectedTargetFiles\.length > 0 && Boolean\(collapseTargetKey\)/)
  assert.match(PANEL_SOURCE, /const canOpenFileTree = hasFileTree && \(contentGridWidthPx <= 0 \|\| activeFileTreeMaxWidth > 0\)/)
  assert.match(PANEL_SOURCE, /const fileTreeOpen = canOpenFileTree && collapseTargetKey/)
  assert.match(PANEL_SOURCE, /fileTreeOpenByTargetKey\[collapseTargetKey\] \?\? false/)
  assert.match(PANEL_SOURCE, /\[collapseTargetKey\]: !\(current\[collapseTargetKey\] \?\? false\)/)
  assert.match(PANEL_SOURCE, /const toggleFileTree = React\.useCallback/)
  assert.match(PANEL_SOURCE, /if \(!collapseTargetKey \|\| !canOpenFileTree\) return/)
  assert.match(PANEL_SOURCE, /data-project-git-diff-file-tree-toggle/)
  assert.match(PANEL_SOURCE, /aria-pressed=\{fileTreeOpen\}/)
  assert.match(PANEL_SOURCE, /bg-neutral-100 text-neutral-950 hover:bg-neutral-200/)
  assert.match(PANEL_SOURCE, /text-neutral-700 hover:bg-neutral-100 hover:text-neutral-950/)
  assert.match(PANEL_SOURCE, /<Folders className="size-4" strokeWidth=\{2\} \/>/)
  assert.match(PANEL_SOURCE, /const selectedFileIndex = React\.useMemo/)
  assert.match(PANEL_SOURCE, /const renderedTargetFiles = selectedTargetFiles/)
  assert.doesNotMatch(PANEL_SOURCE, /selectedFileEntry \? \[selectedFileEntry\] : selectedTargetFiles\.slice\(0, 1\)/)
  assert.match(PANEL_SOURCE, /const selectFileFromTree = React\.useCallback/)
  assert.match(PANEL_SOURCE, /requestFileLoad\(fileKey\)/)
  assert.match(PANEL_SOURCE, /<VirtualList\s+ref=\{listRef\}/)
  assert.match(PANEL_SOURCE, /rows=\{listRows\}/)
  assert.match(PANEL_SOURCE, /renderRow=\{renderListRow\}/)
  assert.match(PANEL_SOURCE, /className=\{DIFF_SCROLLER_CLASS_NAME\}/)
  assert.match(PANEL_SOURCE, /import \{ flushSync \} from 'react-dom'/)
  assert.match(PANEL_SOURCE, /import \{ useColResizeCursor \} from '@renderer\/shared\/hooks\/use-col-resize-cursor'/)
  assert.match(PANEL_SOURCE, /import \{ useDragHandle \} from '@renderer\/shared\/hooks\/use-drag-handle'/)
  assert.match(PANEL_SOURCE, /const DEFAULT_PROJECT_GIT_DIFF_FILE_TREE_WIDTH_PX = 300/)
  assert.match(PANEL_SOURCE, /const MIN_PROJECT_GIT_DIFF_FILE_TREE_WIDTH_PX = 220/)
  assert.match(PANEL_SOURCE, /const MAX_PROJECT_GIT_DIFF_FILE_TREE_WIDTH_PX = 520/)
  assert.match(PANEL_SOURCE, /const MIN_PROJECT_GIT_DIFF_LIST_WIDTH_PX = 280/)
  assert.match(PANEL_SOURCE, /const \[contentGridWidthPx, setContentGridWidthPx\] = React\.useState\(0\)/)
  assert.match(PANEL_SOURCE, /const \[fileTreeWidthByTargetKey, setFileTreeWidthByTargetKey\] = React\.useState/)
  assert.match(PANEL_SOURCE, /const activeFileTreeMinWidth = React\.useMemo/)
  assert.match(PANEL_SOURCE, /contentGridWidthPx - MIN_PROJECT_GIT_DIFF_LIST_WIDTH_PX/)
  assert.match(PANEL_SOURCE, /const clampFileTreeWidth = React\.useCallback/)
  assert.match(PANEL_SOURCE, /new ResizeObserver\(updateWidth\)/)
  assert.match(PANEL_SOURCE, /resizeObserver\.observe\(grid\)/)
  assert.match(PANEL_SOURCE, /useDragHandle\(\{[\s\S]*axis: 'x'[\s\S]*direction: 'inverted'[\s\S]*getCurrentValue: \(\) => activeFileTreeWidthPx/)
  assert.match(PANEL_SOURCE, /flushSync\(\(\) => \{[\s\S]*setFileTreeWidthByTargetKey/)
  assert.match(PANEL_SOURCE, /clamp: clampFileTreeWidth/)
  assert.match(PANEL_SOURCE, /disabled: !fileTreeOpen \|\| !collapseTargetKey/)
  assert.match(PANEL_SOURCE, /disabled=\{!canOpenFileTree\}/)
  assert.match(PANEL_SOURCE, /useColResizeCursor\(isResizingFileTree \|\| \(fileTreeOpen && isFileTreeResizeHandleHovered\)\)/)
  assert.match(PANEL_SOURCE, /document\.body\.style\.userSelect = 'none'/)
  assert.match(PANEL_SOURCE, /\['--project-git-diff-file-tree-width' as string\]: `\$\{activeFileTreeWidthPx\}px`/)
  assert.match(PANEL_SOURCE, /transition: isResizingFileTree[\s\S]*\? 'none'/)
  assert.match(PANEL_SOURCE, /'browser-shell-diff-content-grid relative h-full min-h-0 min-w-0'/)
  assert.match(PANEL_SOURCE, /\? 'browser-shell-diff-content-grid--with-tree'/)
  assert.match(PANEL_SOURCE, /: 'browser-shell-diff-content-grid--single'/)
  assert.match(PANEL_SOURCE, /style=\{diffContentGridStyle\}/)
  assert.match(PANEL_SOURCE, /className="relative h-full min-h-0 min-w-0 overflow-hidden bg-white dark:bg-neutral-950"/)
  assert.match(PANEL_SOURCE, /\{fileTreeOpen && collapseTargetKey \? \(/)
  assert.match(PANEL_SOURCE, /<ProjectGitDiffFileTree/)
  assert.match(PANEL_SOURCE, /files=\{selectedTargetFiles\}/)
  assert.match(PANEL_SOURCE, /data-project-git-diff-file-tree-resize-handle/)
  assert.match(PANEL_SOURCE, /role="separator"/)
  assert.match(PANEL_SOURCE, /aria-label="Resize changed files"/)
  assert.match(PANEL_SOURCE, /aria-valuenow=\{activeFileTreeWidthPx\}/)
  assert.match(PANEL_SOURCE, /right: `calc\(\$\{activeFileTreeWidthPx\}px - 8px\)`/)
  assert.match(PANEL_SOURCE, /data-project-git-diff-file-tree-resize-affordance/)
  assert.match(PANEL_SOURCE, /right: `calc\(\$\{activeFileTreeWidthPx\}px - 2px\)`/)
  assert.match(BROWSER_SHELL_STYLES_SOURCE, /\.browser-shell-diff-content-grid \{[\s\S]*?display: grid;[\s\S]*?\}/)
  assert.match(BROWSER_SHELL_STYLES_SOURCE, /\.browser-shell-diff-content-grid--single \{[\s\S]*?grid-template-columns: minmax\(0, 1fr\);/)
  assert.match(BROWSER_SHELL_STYLES_SOURCE, /\.browser-shell-diff-content-grid--with-tree \{[\s\S]*?grid-template-columns: minmax\(0, 1fr\) var\(--project-git-diff-file-tree-width, 300px\);/)
  assert.doesNotMatch(BROWSER_SHELL_STYLES_SOURCE, /grid-template-columns: minmax\(0, 1fr\) minmax\(220px, 300px\);/)
  assert.doesNotMatch(BROWSER_SHELL_STYLES_SOURCE, /\.browser-shell-diff-file-tree-panel \{[\s\S]*?display: none;/)
  assert.match(PANEL_FILE_TREE_COMPONENT_SOURCE, /import \{ getSetiIconData \} from '@inspector\/chat-ui\/agent-items\/seti-file-icon'/)
  assert.match(PANEL_FILE_TREE_COMPONENT_SOURCE, /buildProjectGitDiffFileTree\(files\)/)
  assert.match(PANEL_FILE_TREE_COMPONENT_SOURCE, /filterProjectGitDiffFileTree\(tree, filterText\)/)
  assert.match(PANEL_FILE_TREE_COMPONENT_SOURCE, /flattenProjectGitDiffFileTree/)
  assert.match(PANEL_FILE_TREE_COMPONENT_SOURCE, /scrollSelectedFileIntoView/)
  assert.match(PANEL_FILE_TREE_COMPONENT_SOURCE, /selectedVisibleNodeIndex/)
  assert.match(PANEL_FILE_TREE_COMPONENT_SOURCE, /list\.scrollToIndex\(selectedVisibleNodeIndex, \{ align: 'center' \}\)/)
  assert.match(VIRTUAL_LIST_SOURCE, /scrollToIndex: \(index: number, options: \{ align\?: 'start' \| 'center' \} = \{\}\)/)
  assert.match(VIRTUAL_LIST_SOURCE, /options\.align === 'center'/)
  assert.match(PANEL_FILE_TREE_COMPONENT_SOURCE, /const \[collapsedDirectoryState, setCollapsedDirectoryState\] = React\.useState/)
  assert.match(PANEL_FILE_TREE_COMPONENT_SOURCE, /retainedExpandedDirectoryPathsRef/)
  assert.match(PANEL_FILE_TREE_COMPONENT_SOURCE, /directoryState\.selectedAncestorPaths/)
  assert.match(PANEL_FILE_TREE_COMPONENT_SOURCE, /applyProjectGitDiffRetainedExpandedDirectoryPaths/)
  assert.match(PANEL_FILE_TREE_COMPONENT_SOURCE, /onToggleDirectory=\{toggleDirectory\}/)
  assert.match(PANEL_FILE_TREE_COMPONENT_SOURCE, /const expanded = !collapsedDirectoryPaths\.has\(node\.path\)/)
  assert.match(PANEL_FILE_TREE_COMPONENT_SOURCE, /aria-expanded=\{expanded\}/)
  assert.match(PANEL_FILE_TREE_COMPONENT_SOURCE, /onClick=\{\(\) => onToggleDirectory\(node\.path\)\}/)
  assert.match(PANEL_FILE_TREE_COMPONENT_SOURCE, /nextFilterText \? EMPTY_COLLAPSED_DIRECTORY_PATHS : defaultCollapsedDirectoryPaths/)
  assert.doesNotMatch(PANEL_FILE_TREE_COMPONENT_SOURCE, /forceExpanded/)
  assert.match(PANEL_FILE_TREE_COMPONENT_SOURCE, /const \{ component: Icon, colorClass \} = getSetiIconData\(node\.path\)/)
  assert.match(PANEL_FILE_TREE_COMPONENT_SOURCE, /<Icon className=\{colorClass\} fontSize="19px" \/>/)
  assert.doesNotMatch(PANEL_FILE_TREE_COMPONENT_SOURCE, /ring-1 ring-blue-200/)
  assert.match(PANEL_FILE_TREE_COMPONENT_SOURCE, /'text-neutral-500 dark:text-neutral-500'/)
  assert.match(PANEL_FILE_TREE_COMPONENT_SOURCE, /splitFileNameForExtensionTruncation\(name\)/)
  assert.match(PANEL_FILE_TREE_COMPONENT_SOURCE, /data-project-git-diff-file-tree-row/)
  assert.match(PANEL_FILE_TREE_COMPONENT_SOURCE, /data-project-git-diff-file-name/)
  assert.match(PANEL_FILE_TREE_COMPONENT_SOURCE, /data-project-git-diff-truncate-container=\{mode\}/)
  assert.match(PANEL_FILE_TREE_COMPONENT_SOURCE, /data-project-git-diff-truncate-marker="">\.\.\.<\/span>/)
  assert.match(PANEL_FILE_TREE_COMPONENT_SOURCE, /browser-shell-diff-file-name-extension/)
  assert.doesNotMatch(PANEL_FILE_TREE_COMPONENT_SOURCE, /marker=\{false\}/)
  assert.doesNotMatch(PANEL_FILE_TREE_COMPONENT_SOURCE, /data-project-git-diff-truncate-marker-spacer/)
  assert.match(PANEL_FILE_NAME_SOURCE, /stem: name\.slice\(0, dotIndex \+ 1\)/)
  assert.match(PANEL_FILE_NAME_SOURCE, /extension: name\.slice\(dotIndex \+ 1\)/)
  assert.doesNotMatch(PANEL_FILE_NAME_SOURCE, /extension: name\.slice\(dotIndex\)/)
  assert.match(PANEL_FILE_TREE_COMPONENT_SOURCE, /data-project-git-diff-truncate-segment-priority="2"/)
  assert.match(PANEL_FILE_TREE_COMPONENT_SOURCE, /data-project-git-diff-truncate-segment-priority="1"/)
  assert.doesNotMatch(PANEL_FILE_TREE_COMPONENT_SOURCE, /getBoundingClientRect/)
  assert.doesNotMatch(PANEL_FILE_TREE_COMPONENT_SOURCE, /measurementElement/)
  assert.doesNotMatch(PANEL_FILE_TREE_COMPONENT_SOURCE, /displayParts/)
  assert.match(BROWSER_SHELL_STYLES_SOURCE, /@container project-git-diff-file-name-measure \(height > 1lh\)/)
  assert.match(BROWSER_SHELL_STYLES_SOURCE, /--project-git-diff-file-name-marker-fade-width: 3px;/)
  assert.match(BROWSER_SHELL_STYLES_SOURCE, /\.browser-shell-diff-file-name-extension \{[\s\S]*?line-height: var\(--project-git-diff-file-name-line-height\);/)
  assert.match(BROWSER_SHELL_STYLES_SOURCE, /line-height: var\(--project-git-diff-file-name-line-height\);/)
  assert.match(BROWSER_SHELL_STYLES_SOURCE, /mask-image: linear-gradient/)
  assert.match(BROWSER_SHELL_STYLES_SOURCE, /grid-template-columns: minmax\(0, max-content\) 0;/)
  assert.match(BROWSER_SHELL_STYLES_SOURCE, /grid-template-columns: 0 minmax\(0, max-content\) auto;/)
  assert.doesNotMatch(PANEL_FILE_TREE_COMPONENT_SOURCE, /function getFileTypeBadge/)
  assert.match(PANEL_FILE_TREE_COMPONENT_SOURCE, /<VirtualList/)
  assert.match(PANEL_FILE_TREE_COMPONENT_SOURCE, /placeholder="Filter files\.\.\."/)
  assert.match(PANEL_FILE_TREE_LIB_SOURCE, /export function normalizeDiffFileTreePath/)
  assert.match(PANEL_FILE_TREE_LIB_SOURCE, /const directoriesByPath = new Map/)
  assert.match(PANEL_FILE_TREE_LIB_SOURCE, /function filterDirectory/)
  assert.match(PANEL_FILE_TREE_LIB_SOURCE, /function sortDirectoryChildren/)
  assert.doesNotMatch(PANEL_SOURCE, /renderedFileLimit/)
  assert.doesNotMatch(PANEL_SOURCE, /LoadMoreDiffFiles/)
  assert.doesNotMatch(PANEL_SOURCE, /useSharedViewportFileLoader/)
  assert.doesNotMatch(PANEL_SOURCE, /hiddenFileCount/)
  assert.doesNotMatch(PANEL_SOURCE, /<Virtualizer/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /className="relative w-full min-w-0"/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /className="block w-full min-w-0"/)
  assert.match(PANEL_SOURCE, /state\.loadedTarget\?\.projectPath/)
  assert.match(PANEL_SOURCE, /state\.loadedTarget\?\.mode/)
  assert.match(PANEL_SOURCE, /state\.loadedTarget\?\.baseBranch/)
})

test('project-git enumerate path normalizes diff ordering before caching', () => {
  assert.match(BRANCH_DIFF_SOURCE, /function sortEnumeratedFiles/)
  assert.match(BRANCH_DIFF_SOURCE, /case 'modified':\s*return 0/)
  assert.match(BRANCH_DIFF_SOURCE, /case 'added':\s*return 1/)
  assert.match(BRANCH_DIFF_SOURCE, /case 'deleted':\s*return 2/)
  assert.match(BRANCH_DIFF_SOURCE, /localeCompare\(right\.replace/)
  assert.match(BRANCH_DIFF_SOURCE, /const files: ProjectGitBranchDiffEnumerateFile\[\] = sortEnumeratedFiles/)
  assert.match(BRANCH_DIFF_SOURCE, /revision: makeFileRevision/)
  assert.match(BRANCH_DIFF_SOURCE, /setEnumerateCache\(cacheKey, response\)/)
})

test('project-git exposes a batched file-body IPC while preserving single-file API', () => {
  assert.match(CONTRACTS_SOURCE, /PROJECT_GIT_BRANCH_DIFF_FILES_CHANNEL/)
  assert.match(CONTRACTS_SOURCE, /ProjectGitBranchDiffFilesRequest/)
  assert.match(CONTRACTS_SOURCE, /ProjectGitBranchDiffFilesResponse/)
  assert.match(PROJECT_GIT_IPC_SOURCE, /PROJECT_GIT_BRANCH_DIFF_FILES_CHANNEL/)
  assert.match(PROJECT_GIT_IPC_SOURCE, /readBranchDiffFiles/)
  assert.match(PRELOAD_SOURCE, /branchDiffFiles/)
  assert.match(GLOBAL_SOURCE, /branchDiffFiles/)
  assert.match(BRANCH_DIFF_SOURCE, /export async function readBranchDiffFiles/)
  assert.match(BRANCH_DIFF_SOURCE, /FILE_BODY_BATCH_CONCURRENCY = 4/)
  assert.match(BRANCH_DIFF_SOURCE, /readBranchDiffFile\(.*readBranchDiffFiles/s)
})

test('project-git enumerate is cancellable and runs in a utility process', () => {
  assert.match(CONTRACTS_SOURCE, /PROJECT_GIT_BRANCH_DIFF_CANCEL_CHANNEL/)
  assert.match(CONTRACTS_SOURCE, /ProjectGitBranchDiffCancelRequest/)
  assert.match(CONTRACTS_SOURCE, /ProjectGitBranchDiffCancelResponse/)
  assert.match(CONTRACTS_SOURCE, /diff-too-large/)
  assert.match(CONTRACTS_SOURCE, /diff-cancelled/)
  assert.match(CONTRACTS_SOURCE, /diff-timeout/)
  assert.match(CONTRACTS_SOURCE, /diff-worker-unavailable/)
  assert.match(PRELOAD_SOURCE, /branchDiffCancel/)
  assert.match(GLOBAL_SOURCE, /branchDiffCancel/)
  assert.match(RADIUS_CORE_CAPABILITIES_SOURCE, /projectGit\.branchDiffCancel/)
  assert.match(CORONA_API_SOURCE, /branchDiffCancel: 'projectGit\.branchDiffCancel'/)
  assert.match(BROWSER_SHELL_SHIM_SOURCE, /projectGit\.branchDiffCancel/)
  assert.match(PROJECT_GIT_IPC_SOURCE, /PROJECT_GIT_BRANCH_DIFF_CANCEL_CHANNEL/)
  assert.match(PROJECT_GIT_IPC_SOURCE, /enumerateBranchDiffInBackground/)
  assert.match(PROJECT_GIT_IPC_SOURCE, /summarizeBranchDiffPathsInBackground/)
  assert.match(PROJECT_GIT_BACKGROUND_SOURCE, /utilityProcess\.fork/)
  assert.match(PROJECT_GIT_BACKGROUND_SOURCE, /PROJECT_GIT_WORKER_TIMEOUT_MS = 20_000/)
  assert.match(PROJECT_GIT_BACKGROUND_SOURCE, /cancelBranchDiffInBackground/)
  assert.match(PROJECT_GIT_WORKER_SOURCE, /enumerateBranchDiff/)
  assert.match(ELECTRON_VITE_SOURCE, /'project-git-worker'/)
})

test('project-git prewarm uses cheap cancellable enumeration', () => {
  assert.match(PROJECT_GIT_PREWARM_SOURCE, /includeHunkStats:\s*false/)
  assert.match(PROJECT_GIT_PREWARM_SOURCE, /branchDiffCancel/)
  assert.match(PANEL_DATA_HOOK_SOURCE, /branchDiffCancel/)
  assert.match(PANEL_DATA_HOOK_SOURCE, /includeHunkStats:\s*false/)
})

test('project-git exposes incremental path-summary IPC for cached diff rows', () => {
  assert.match(CONTRACTS_SOURCE, /PROJECT_GIT_BRANCH_DIFF_PATH_SUMMARY_CHANNEL/)
  assert.match(CONTRACTS_SOURCE, /ProjectGitBranchDiffPathSummaryRequest/)
  assert.match(CONTRACTS_SOURCE, /ProjectGitBranchDiffPathSummaryResponse/)
  assert.match(CONTRACTS_SOURCE, /removedPaths: string\[\]/)
  assert.match(PROJECT_GIT_IPC_SOURCE, /PROJECT_GIT_BRANCH_DIFF_PATH_SUMMARY_CHANNEL/)
  assert.match(PROJECT_GIT_IPC_SOURCE, /summarizeBranchDiffPaths/)
  assert.match(PRELOAD_SOURCE, /branchDiffPathSummary/)
  assert.match(GLOBAL_SOURCE, /branchDiffPathSummary/)
  assert.match(BRANCH_DIFF_SOURCE, /export async function summarizeBranchDiffPaths/)
  assert.match(BRANCH_DIFF_SOURCE, /removedPaths/)
})

test('diff panel memoizes file rows so one row update does not rerender every visible row', () => {
  assert.match(PANEL_FILE_SECTION_SOURCE, /export const DiffFileSection = React\.memo/)
  // Row props must be stable references: the load callback comes straight
  // from the hook and the row renderer is memoized in the panel.
  assert.match(PANEL_SOURCE, /onRequestLoad=\{requestFileLoad\}/)
  assert.match(PANEL_SOURCE, /onToggleCollapsed=\{toggleFileCollapsed\}/)
  assert.match(PANEL_SOURCE, /const renderListRow = React\.useCallback/)
  assert.doesNotMatch(PANEL_SOURCE, /onRequestLoad=\{\(\) =>/)
})

test('diff panel collapses file rows without mounting expensive diff bodies', () => {
  assert.match(PANEL_SOURCE, /collapsedFileKeysByTargetKey/)
  assert.match(PANEL_SOURCE, /estimatedHeight: estimateDiffRowHeight\(entry, collapsedFileKeys\.has\(entry\.key\)\)/)
  assert.match(PANEL_SOURCE, /measurementIdentity: getDiffFileMeasurementIdentity\(entry, collapsedFileKeys\.has\(entry\.key\)\)/)
  assert.match(PANEL_SOURCE, /if \(collapsedFileKeys\.has\(entry\.key\)\) continue/)
  assert.match(PANEL_FILE_SECTION_COMPONENT_SOURCE, /collapsed: boolean/)
  assert.match(PANEL_FILE_SECTION_COMPONENT_SOURCE, /const renderedMetadata = React\.useMemo<FileDiffMetadata \| null>/)
  assert.match(PANEL_FILE_SECTION_COMPONENT_SOURCE, /\(\) => collapsed \? null : bodyMetadata \?\? placeholderMetadata\(entry\)/)
  assert.match(PANEL_FILE_SECTION_COMPONENT_SOURCE, /const shouldShowPlaceholderBody = !collapsed && !hasRenderedBody/)
  assert.match(PANEL_FILE_SECTION_COMPONENT_SOURCE, /data-project-git-diff-collapsed=\{collapsed \? 'true' : undefined\}/)
  assert.match(PANEL_FILE_HEADER_SOURCE, /ChevronDown/)
  assert.match(PANEL_FILE_HEADER_SOURCE, /transition-transform duration-150 ease-out/)
  assert.match(PANEL_FILE_HEADER_SOURCE, /collapsed \? '-rotate-90' : 'rotate-0'/)
  assert.match(PANEL_FILE_HEADER_SOURCE, /function CollapseDiffButton/)
  assert.match(PANEL_FILE_HEADER_SOURCE, /onClick=\{\(event\) => \{[\s\S]*onToggleCollapsed\(\)/)
  assert.match(PANEL_FILE_HEADER_SOURCE, /aria-expanded=\{!collapsed\}/)
  assert.match(PANEL_FILE_HEADER_SOURCE, /title=\{collapsed \? 'Expand diff' : 'Collapse diff'\}/)
  assert.match(PANEL_FILE_HEADER_SOURCE, /onOpenFileViewer/)
})

test('diff panel toolbar keeps action controls out of the totals lane', () => {
  assert.match(PANEL_SOURCE, /grid h-\[37px\] shrink-0 grid-cols-\[minmax\(0,1fr\)_auto\]/)
  assert.match(PANEL_SOURCE, /grid min-w-0 grid-cols-\[auto_minmax\(0,1fr\)\] items-center text-\[13px\]/)
  assert.match(PANEL_SOURCE, /data-project-git-diff-toolbar-totals/)
  assert.match(PANEL_SOURCE, /ml-2 flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap tabular-nums/)
  assert.match(PANEL_SOURCE, /data-project-git-diff-toolbar-actions/)
  assert.match(PANEL_SOURCE, /className="flex shrink-0 items-center"/)
  assert.doesNotMatch(PANEL_SOURCE, /ml-2 flex shrink-0 items-center gap-1/)
  assert.doesNotMatch(
    PANEL_SOURCE,
    /grid min-w-0 grid-cols-\[auto_minmax\(0,1fr\)\] items-center overflow-hidden/,
    'the toolbar lane must not clip the staged/unstaged dropdown menu',
  )
})

test('diff panel placeholder headers keep Pierre chrome with one line-stat source', () => {
  assert.match(PANEL_FILE_SECTION_SOURCE, /<FileDiff/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /placeholderMetadata\(entry\)/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /fileDiff=\{renderedMetadata\}/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /hasLineStats=\{entry\.hasLineStats\}/)
  assert.match(PANEL_FILE_HEADER_SOURCE, /hasLineStats \? \(/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /case 'manual-load':\s*return 'Diff body paused\.'/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /case 'content-size':\s*return 'Diff content is larger than the automatic preview limit\.'/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /entry\.load\.title \?\? 'Diff too large'/)
  assert.match(PANEL_FILE_HEADER_SOURCE, /className="min-w-0 shrink truncate rounded-sm text-left text-sm leading-5 text-neutral-900 \[direction:rtl\] hover:underline focus-visible:underline/)
  assert.match(PANEL_FILE_HEADER_SOURCE, /title=\{`Open \$\{filePath\} in file viewer`\}[\s\S]*\{filePath\}/)
  assert.match(PANEL_FILE_HEADER_SOURCE, /\+\{additions\}/)
  assert.match(PANEL_FILE_HEADER_SOURCE, /-\{deletions\}/)
  // The header renders outside Pierre (it must paint with the placeholder,
  // not after Pierre's async first render); Pierre's own header is hidden.
  assert.doesNotMatch(PANEL_FILE_SECTION_SOURCE, /renderCustomHeader/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /<div className="sticky top-0 z-\[3\]">\s*<ProjectGitDiffFileHeader/)
  assert.doesNotMatch(PANEL_FILE_SECTION_SOURCE, /disableWorkerPool/)
  assert.doesNotMatch(PANEL_FILE_SECTION_SOURCE, /data-inspector-diff-placeholder-header/)
  assert.doesNotMatch(PANEL_FILE_SECTION_SOURCE, /new IntersectionObserver/)
  assert.match(PANEL_RENDERING_SOURCE, /\[data-diffs-header\] \{[\s\S]*?display: none;/)
  assert.doesNotMatch(PANEL_RENDERING_SOURCE, /direction: rtl/)
  assert.doesNotMatch(PANEL_FILE_SECTION_SOURCE, /function PlaceholderHeader/)
  assert.doesNotMatch(PANEL_FILE_SECTION_SOURCE, /function LineStats/)
  assert.doesNotMatch(PANEL_FILE_SECTION_SOURCE, /showCounts/)
})

test('diff panel frames expanded diff bodies without boxing collapsed rows', () => {
  assert.match(PANEL_RENDERING_SOURCE, /\[data-code\] \{/)
  assert.match(PANEL_RENDERING_SOURCE, /box-sizing: border-box/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /className="border-y border-neutral-200 bg-white text-\[11px\] dark:border-neutral-800 dark:bg-\[#181818\]"/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /themeType: DiffThemeType/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /backgroundColor: themeType === 'dark' \? '#181818' : '#ffffff'/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /borderColor: themeType === 'dark' \? '#262626' : '#e5e5e5'/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /themeType=\{themeType\}/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /style=\{placeholderSurfaceStyle\}/)
  assert.doesNotMatch(PANEL_FILE_SECTION_SOURCE, /background: 'var\(--diffs-bg, #fff\)'/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /\{shouldShowPlaceholderBody \? \(/)
  assert.doesNotMatch(PANEL_FILE_SECTION_SOURCE, /className="border-b"/)
})

test('diff panel reserves skeleton body height for automatic and active manual loads', () => {
  assert.match(PANEL_FILE_SECTION_SOURCE, /const DIFF_PLACEHOLDER_MIN_BODY_HEIGHT = 103/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /function estimatePlaceholderBodyHeight\(entry: FileEntry\): number/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /if \(!shouldReservePlaceholderBodyHeight\(entry\)\) return DIFF_PLACEHOLDER_MIN_BODY_HEIGHT/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /if \(!entry\.hasLineStats\) return DIFF_PLACEHOLDER_MIN_BODY_HEIGHT/)
  // The skeleton is a fixed-height clipped box at the exact body height the
  // virtual list reserved (minus the wrapper border), so loading rows always
  // measure what was reserved.
  assert.match(PANEL_FILE_SECTION_SOURCE, /estimateAutoLoadDiffBodyHeight\(entry\) - DIFF_PLACEHOLDER_BORDER_HEIGHT/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /style=\{\{ height: reservedBodyHeight \}\}/)
  assert.doesNotMatch(PANEL_FILE_SECTION_SOURCE, /DIFF_PLACEHOLDER_MAX_RESERVED_BODY_HEIGHT/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /const reservedBodyHeight = estimatePlaceholderBodyHeight\(entry\)/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /style=\{\{ minHeight: reservedBodyHeight \}\}/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /<DiffCodeSkeleton entry=\{entry\} reservedBodyHeight=\{reservedBodyHeight\} \/>/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /function LoadingDiffBody/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /const reservedBodyHeight = estimatePlaceholderBodyHeight\(entry\)/)
  assert.doesNotMatch(PANEL_FILE_SECTION_SOURCE, /absolute inset-0 flex flex-col items-center justify-center/)
  assert.doesNotMatch(PANEL_FILE_SECTION_SOURCE, />Loading\.\.\.</)
  assert.doesNotMatch(PANEL_FILE_SECTION_SOURCE, /'Loading diff\.'/)
  assert.doesNotMatch(PANEL_FILE_SECTION_SOURCE, /estimatePlaceholderBodyHeight\(entry, true\)/)
  assert.doesNotMatch(PANEL_FILE_SECTION_SOURCE, /function DiffBodyPaintOverlay/)
  assert.doesNotMatch(PANEL_FILE_SECTION_SOURCE, /pointer-events-none absolute inset-x-0 bottom-0 z-\[1\] overflow-hidden/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /function DiffCodeSkeleton/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /function DiffCodeSkeletonRow/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /function getCodeSkeletonRowCount/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /function getCodeSkeletonTone/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /<DiffPlaceholderFrame entry=\{entry\}>/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /function shouldReservePlaceholderBodyHeight\(entry: FileEntry\): boolean/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /entry\.load\.kind === 'pending'/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /return entry\.load\.kind === 'loading'/)
})

test('diff panel omits staged and unstaged comparison text', () => {
  assert.doesNotMatch(PANEL_SOURCE, /Staged comparison/)
  assert.doesNotMatch(PANEL_SOURCE, /Unstaged comparison/)
  assert.doesNotMatch(PANEL_SOURCE, /Working tree/)
})

test('diff panel opens files with preferred editor from settings', () => {
  assert.match(PANEL_EDITOR_SOURCE, /getSettingsPreferences\(\)/)
  assert.match(PANEL_EDITOR_SOURCE, /onSettingsPreferencesUpdated/)
  assert.match(PANEL_FILE_SECTION_SOURCE, /app: preferredEditor/)
})

test('settings expose a default IDE preference row', () => {
  assert.match(SETTINGS_STORE_SOURCE, /preferredEditor: PreferredEditor/)
  assert.match(SETTINGS_STORE_SOURCE, /parsePreferredEditor/)
  assert.match(SETTINGS_SNAPSHOT_SOURCE, /infoRow\('preferred-editor', 'Default IDE'/)
  assert.match(SETTINGS_SNAPSHOT_SOURCE, /key: 'preferredEditor'/)
  assert.match(SETTINGS_SNAPSHOT_SOURCE, /settings\/editor-icons\/\$\{editor\}\.svg/)
  assert.match(SETTINGS_SNAPSHOT_SOURCE, /settings\/editor-icons\/\$\{editor\}\.png/)
  assert.match(SETTINGS_SNAPSHOT_SOURCE, /iconPlateColor: option\.id === 'windsurf'/)
  assert.match(NATIVE_SETTINGS_SOURCE, /MenuOptionsForRow/)
  assert.match(NATIVE_SETTINGS_SOURCE, /settingsMenuIconImageForOption/)
  assert.match(NATIVE_SETTINGS_SOURCE, /DictionaryValue\(option, @"iconPath"\)/)
  assert.match(NATIVE_SETTINGS_SOURCE, /setShowsStateColumn:NO/)
  assert.match(NATIVE_SETTINGS_SOURCE, /item\.image = itemImage/)
  assert.match(NATIVE_SETTINGS_SOURCE, /settingsPopupSelectionChanged/)
})

test('default IDE settings menu has packaged editor icons', () => {
  const iconsDir = join(process.cwd(), 'assets/settings/editor-icons')
  for (const iconName of [
    'cursor.svg',
    'vscode.svg',
    'vscode-insiders.svg',
    'zed.png',
    'windsurf.svg',
    'sublime.svg',
    'xcode.svg',
    'intellij.svg',
    'webstorm.svg',
    'pycharm.svg',
    'terminal.png',
    'finder.png',
  ]) {
    assert.equal(existsSync(join(iconsDir, iconName)), true, `${iconName} should exist`)
  }
})

test('live-turn updates preserve active diff mode and base branch selection', () => {
  assert.match(DIFF_INTERNAL_PAGE_SOURCE, /const selectionRef = React\.useRef/)
  assert.match(DIFF_INTERNAL_PAGE_SOURCE, /selectionRef\.current = nextSelection/)
  assert.match(DIFF_INTERNAL_PAGE_SOURCE, /const nextBasePayload = applyProjectGitDiffLiveTurnUpdate\(payload, update\)/)
  assert.match(DIFF_INTERNAL_PAGE_SOURCE, /mode: selectionRef\.current\.mode/)
  assert.match(PANEL_DATA_HOOK_SOURCE, /const \[turnDiffCleared, setTurnDiffCleared\] = React\.useState<boolean>/)
  assert.match(PANEL_DATA_HOOK_SOURCE, /setTurnDiffCleared\(false\)/)
  assert.match(PANEL_DATA_HOOK_SOURCE, /setTurnDiffCleared\(true\)/)
  assert.doesNotMatch(PANEL_DATA_HOOK_SOURCE, /clearedTurnScopeId/)
})

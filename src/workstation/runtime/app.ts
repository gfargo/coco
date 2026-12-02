/**
 * `LogInkApp` — the workstation's root React component. Hosts all state
 * via `useState`/`useEffect`/`useMemo`/`useCallback` hooks; wires up the
 * input handler, refresh watcher, persistence layers, idle-tip cycle,
 * and per-context loaders; assembles the header / sidebar / main /
 * detail / footer chrome from the runtime modules.
 *
 * The entry point (`startInkInteractiveLog`) and the orchestration
 * helpers (`loadLogInkContext`, `loadInkRuntime`, `safe`) stay in
 * `src/workstation/runtime/inkRuntime.ts` — they're the boot sequence, not the
 * component itself.
 *
 * Extracted from `src/workstation/runtime/inkRuntime.ts` as part of phase 5b
 * of #890. No behavior change.
 */

/**
 * Ink runtime for `coco log -i` and `coco ui`.
 *
 * # Accessibility & terminal compatibility
 *
 * The TUI is keyboard-first — every action is reachable from the keymap
 * (see inkKeymap.ts) and the command palette (`:`) with no mouse required.
 * Mouse support (OSS-1608, `logTui.mouse`, off by default) is additive: a
 * click focuses a pane, a click on a history row selects it, and the wheel
 * scrolls the pane under the cursor. See `hooks/useInputHandler.ts` for the
 * SGR mouse-sequence interception and `chrome/hitTest.ts` for the pane/row
 * math.
 *
 * Color and decorations:
 *   - `NO_COLOR` is honored end-to-end via `LogInkTheme.noColor` (see
 *     inkTheme.ts). When set, `focusBorderColor` returns undefined so
 *     borders fall back to the terminal default and color emphasis is
 *     dropped without changing layout.
 *   - The chrome and surfaces use a small set of unicode glyphs (›, ↑/↓,
 *     ·) that render in any modern UTF-8 terminal. Layout is ASCII-only,
 *     so a missing glyph never affects column widths.
 *
 * Empty / loading / error states:
 *   - Empty-state copy lives in inkSurfaceStates.ts so every surface
 *     speaks with the same voice and points users at the next sensible
 *     action.
 *   - Loading state uses `formatLogInkLoading` for a uniform leading
 *     glyph + text.
 *   - Error state for git command failures is surfaced through the
 *     existing `compose.message` / `compose.details` pipeline (commit /
 *     revert hooks) and the footer status message (transient
 *     operations). Context-load failures fall through to empty-state
 *     copy via `safe()` — surfacing them as a richer "this view failed
 *     to load" panel is a future polish.
 *
 * Themes:
 *   - Four presets (`default`, `monochrome`, `catppuccin`, `gruvbox`).
 *   - `monochrome` is the canary: the layout must read correctly when
 *     every text decoration is dropped.
 */

import { en } from '../../lib/i18n/en'
import { t } from '../../lib/i18n/t'
import type * as ReactTypes from 'react'
import { blameCacheKey } from '../../git/blameData'
import { saveThemePreset } from '../chrome/themePersistence'
import { deriveDisplayContextStatus } from '../chrome/context'
import {
  LOG_INK_DEFAULT_COLUMNS,
  LOG_INK_DEFAULT_ROWS,
  LOG_INK_MIN_COLUMNS,
  LOG_INK_MIN_ROWS,
  getLogInkLayout,
  measureHelpOverlayMinWidth,
  measureSidebarMinWidth,
} from '../chrome/layout'
import type { LogInkVisiblePane } from '../chrome/layout'
import { LOG_INK_KEY_BINDINGS, formatBindingKeys } from './inkKeymap'
import { LogInkFocus, LogInkState, applyLogInkAction, createLogInkState, getSelectedInkCommit, getLogInkSidebarTabs } from '../../workstation/runtime/inkViewModel'
import { resolveForcedPane } from './forcedPane'
import { parseStashDiffFiles } from '../../git/stashData'
import { sidebarTabLabel } from './utils'

// Catalog-driven layout floors (OSS-2221) — computed once from the
// resolved i18n strings rather than assumed at English lengths, so a
// longer locale widens the help overlay / sidebar instead of overflowing
// them. See `measureHelpOverlayMinWidth` / `measureSidebarMinWidth`.
const HELP_OVERLAY_MIN_WIDTH = measureHelpOverlayMinWidth({
  keyLabels: LOG_INK_KEY_BINDINGS.map(formatBindingKeys),
})
const SIDEBAR_MIN_WIDTH = measureSidebarMinWidth(getLogInkSidebarTabs().map(sidebarTabLabel))


import type { LogInkComponentDeps, SurfaceRenderContext } from './types'

// Promoted-list filter helpers shared by every promoted surface. Live in
// runtime/ rather than chrome/ because they're tightly coupled to the
// LogInkState filter-mode shape.
import { enrichFilterActionWithRectification } from './filterRectification'
import { useFilteredLists } from './hooks/buildFilteredLists'
import { useRebasePlanActions } from './hooks/useRebasePlanActions'
import { useConflictResolutionActions } from './hooks/useConflictResolutionActions'
import { useBisectCandidateHydration, useBisectCandidateState } from './hooks/useBisectCandidateHydration'
import { useCommitDetailHydration, useCommitDetailState } from './hooks/useCommitDetailHydration'
import { useContextHydration } from './hooks/useContextHydration'
import { useBlameLoadingState, useDetailHydration, useFileHistoryLoadingState } from './hooks/useDetailHydration'
import { useStashFilesHydration } from './hooks/useStashFilesHydration'
import { useRecoveryBridges } from './hooks/useRecoveryBridges'
import { useCommitFilePreviewHydration, useCommitFilePreviewState, useCompareDiffHydration, useCompareDiffState, useStashDiffHydration, useStashDiffState, useWorktreeDiffHydration, useWorktreeDiffState, useWorktreeHunksHydration, useWorktreeHunksState } from './hooks/useDiffHydration'
import { usePullRequestDiffHydration, usePullRequestDiffState } from './hooks/usePullRequestDiffHydration'
import { usePullRequestChecksHydration } from './hooks/usePullRequestChecksHydration'
import { useDiffSyntaxHighlight, useDiffSyntaxState } from './hooks/useDiffSyntaxHighlight'
import { useIdleTip } from './hooks/useIdleTip'
import { useRefreshWatcher } from './hooks/useRefreshWatcher'
import { useActiveRepoRoot, useViewModePersistence } from './hooks/useRepoPersistence'
import { useSpinnerFrame } from './hooks/useSpinnerFrame'
import { useLoadingTextDelay } from './hooks/useLoadingTextDelay'
import { useStatusSurfaceData } from './hooks/buildStatusSurfaceData'
import { useStatusAutoDismiss } from './hooks/useStatusAutoDismiss'
import { useHistoryCursorSync } from './hooks/useHistoryCursorSync'
import { useHistoryPaginationState, useLoadMoreHistory } from './hooks/useLoadMoreHistory'
import { useHistoryRefetch } from './hooks/useHistoryRefetch'
import { useIssueTriageHydration, usePullRequestTriageHydration } from './hooks/useTriageListHydration'
import { useDeferredBootLoad } from './hooks/useDeferredBootLoad'
import { useOnboarding } from './hooks/useOnboarding'
import { useRepoStackRuntimes } from './hooks/useRepoStackRuntimes'
import { useSuspendRef } from './hooks/useSuspendRef'
import { useResumeTick } from './hooks/useResumeTick'
import { useWorktreeStageActions } from './hooks/useWorktreeStageActions'
import { useCommitComposeActions } from './hooks/useCommitComposeActions'
import { useCommitSplitActions } from './hooks/useCommitSplitActions'
import { useAiCommitDraftActions } from './hooks/useAiCommitDraftActions'
import { usePullRequestActions } from './hooks/usePullRequestActions'
import { useEditorActions } from './hooks/useEditorActions'
import { useYankActions } from './hooks/useYankActions'
import { useChangelogActions } from './hooks/useChangelogActions'
import { useWorkflowAction } from './hooks/useWorkflowAction'
import { useInputHandler } from './hooks/useInputHandler'
import { useThemeState } from './hooks/useThemeState'
import { useContextRefresh, loadLogInkContextEntries } from './hooks/useContextRefresh'
import { useHistoryRefresh } from './hooks/useHistoryRefresh'
import { useForgeAdapter } from './hooks/useForgeAdapter'

// Chrome + overlay + dispatcher renderers extracted in phase 5a.7. The
// per-surface and detail renderers are consumed internally by mainPanel /
// detailPanel; LogInkApp just calls these top-level pieces.
import { renderFooter } from '../runtime/footer'
import { createLogInkHeader } from '../runtime/header'
import { renderSidebar } from '../runtime/sidebar'
import { renderMainPanel } from '../runtime/mainPanel'
import { renderDetailPanel } from '../runtime/detailPanel'
import { renderOnboardingOverlay } from '../runtime/overlays'
import { getLogInkRuntimeContext, type LogInkRuntimeContextValue } from '../runtime/runtimeContext'
import { createCancellableGit } from '../../lib/simple-git/cancellableGit'

const PANE_BY_FOCUS: Record<LogInkFocus, LogInkVisiblePane> = {
  sidebar: 'sidebar',
  commits: 'main',
  detail: 'inspector',
}

export function LogInkApp(deps: LogInkComponentDeps): ReactTypes.ReactElement {
  const { appLabel, clipboardRunner, dateBucketingEnabled, focusExpandEnabled, git: rootGit, idleTipsEnabled, ink, initialView, loadRows, logArgv, mouseEnabled, React, recoveryRef, reportErrorRef, resumeRef, rows, suspendRef, syntaxHighlightEnabled, theme: baseTheme, themeConfig } = deps
  const { Box, Text, useApp, useInput, useWindowSize } = ink
  const h = React.createElement

  const { exit, suspendTerminal } = useApp()
  const windowSize = useWindowSize()
  // Resume-repaint tick (SIGCONT → `fg`), owned by `useResumeTick` (app.ts
  // decomposition item 5 / #1237). The throwaway `useState` and its effect are
  // adjacent, so they move together into the hook at this exact slot; the
  // effect wires `resumeRef.current` to a tick-bump that forces a repaint.
  useResumeTick(React, {resumeRef})
  // Ctrl+Z / `fg` go through Ink's own suspend, which forces a full redraw.
  useSuspendRef(React, { suspendRef, suspendTerminal })
  // First-launch onboarding (P1.3). Persisted via a marker file in the
  // user's cache dir so the tip never reappears once dismissed. Lazy
  // initializer so the fs check only runs on mount, not every render.
  // First-run onboarding overlay, owned by `useOnboarding` (app.ts
  // decomposition item 4 / #1237). The hook seeds `showOnboarding` from
  // `!hasSeenOnboarding()` and returns `dismissOnboarding`, which clears the
  // overlay and writes the seen-marker; the input handler calls it on the
  // first keystroke.
  const {showOnboarding, dismissOnboarding, showOnboardingOverlay} = useOnboarding(React)
  const [state, setState] = React.useState<LogInkState>(() => {
    const initial = createLogInkState(rows, {
      activeView: initialView,
      // Boot loader is in flight whenever the caller passed
      // `loadRows`, regardless of whether `rows` was empty or
      // pre-populated from the disk cache (#808). The history
      // surface only shows the "Loading commits…" placeholder when
      // there are zero visible commits, so cached data renders
      // immediately while the chrome still flags the refresh.
      bootLoading: Boolean(loadRows),
    })
    // A hex theme swapped for `default` on a 16-color terminal says so once,
    // instead of the theme setting silently doing nothing.
    return baseTheme.downgradedFrom
      ? {
        ...initial,
        statusMessage: t(en, 'theme.downgradeNotice', { preset: baseTheme.downgradedFrom }),
        statusKind: 'info',
      }
      : initial
  })

  // Theme state management (gC — live preview + apply), owned by
  // `useThemeState` (#1418 app.ts decomposition). The hook issues the two
  // `useState`, the effective-theme `useMemo`, and the picker-sync `useEffect`
  // in the same order the inline cluster used.
  const { theme, setThemeSessionPreset } = useThemeState(React, {
    baseTheme,
    themeConfig,
    showThemePicker: state.showThemePicker,
    state,
  })

  // Nested-repo runtime stack (#931). Each frame holds the live
  // `SimpleGit`, the loaded `LogInkContext`, and the per-key load
  // status the chrome reads. The active (top-of-stack) entry drives
  // every loader and surface; popping a frame restores the parent's
  // cached entry so a drill-in / drill-out round trip doesn't re-pay
  // the context load cost. Seeded with a single root runtime against
  // the cwd `coco ui` was launched in.
  // Repo-stack runtimes (#931 / #994), owned by `useRepoStackRuntimes` (app.ts
  // decomposition item 6 / #1237). The contiguous cluster — the `runtimes`
  // `useState`, the push/pop sync effect, the active-frame `git` / `context` /
  // `contextStatus` projection, and the frame-tagged `setContext` /
  // `setContextStatus` writers — moves wholesale into the hook at this exact
  // slot, preserving React hook order. Every downstream consumer reads the same
  // returned names, so nothing else changes. See the hook's header.
  const {
    runtimes,
    git,
    context,
    contextStatus,
    setContext,
    setContextStatus,
  } = useRepoStackRuntimes(React, {rootGit, repoStack: state.repoStack})
  // #931 PR 3b — Absolute repo root for the active frame's `git`.
  // Resolved asynchronously after every `git` swap (push / pop /
  // boot) so the commit-diff drill-in helper can construct absolute
  // workdirs for submodule paths recorded in `.gitmodules` (which
  // are repo-relative). Undefined during the brief moment between
  // git swap and the revparse callback resolving.
  //
  // Audit finding #10: rapid frame push/pop races are prevented by
  // the per-effect `cancelled` flag — React fires the cleanup
  // synchronously BEFORE running the next effect body, so any
  // pending revparse from the old `git` sees `cancelled === true`
  // and skips its write. The `git` reference itself is captured by
  // closure, so each effect run resolves against the right binding.
  // No additional depth tagging is needed.
  const activeRepoRoot = useActiveRepoRoot(React, git)
  // Commit-detail hydration state, lifted into `useCommitDetailState`
  // (app.ts decomposition item 1a / #1237). The `useState` pair stays in this
  // exact slot; the loader effect that toggles it is issued ~600 lines below
  // by `useCommitDetailHydration`, in its original position — a two-hook
  // split to preserve React hook ordering. See that module's header.
  const {detail, setDetail, detailLoading, setDetailLoading} = useCommitDetailState(React)
  // Commit file-preview hydration state, lifted into `useCommitFilePreviewState`
  // (app.ts decomposition item 2 / #1237). The `useState` pair stays in this
  // exact slot; the loader effect that toggles it is issued ~900 lines below by
  // `useCommitFilePreviewHydration`, in its original position — a two-hook split
  // to preserve React hook ordering. See `useDiffHydration`'s header.
  const {filePreview, setFilePreview, filePreviewLoading, setFilePreviewLoading} = useCommitFilePreviewState(React)
  // Worktree diff / hunks hydration state, owned by `useWorktreeDiffState` /
  // `useWorktreeHunksState` (app.ts decomposition #1237). The `setWorktreeDiff`
  // / `setWorktreeHunks` setters are shared with the staging callbacks
  // (`useWorktreeStageActions`), so the hooks own the slots and hand the values
  // + setters back here; the consumer call sites are unchanged. See
  // `useDiffHydration`'s header.
  const {worktreeDiff, setWorktreeDiff, worktreeDiffLoading, setWorktreeDiffLoading} = useWorktreeDiffState(React)
  const {worktreeHunks, setWorktreeHunks, worktreeHunksLoading, setWorktreeHunksLoading} = useWorktreeHunksState(React)
  // #1579 — bumped by the hunk/line-level staging callbacks
  // (`useWorktreeStageActions`) after a mutation that may leave the
  // file's own `indexStatus`/`worktreeStatus` unchanged (e.g. reverting
  // one of several unstaged hunks, or staging the 2nd+ hunk of an
  // already-`MM` file). The two hydration effects below key on those
  // scalar status fields, so without this signal a same-status hunk
  // mutation clears the cached diff/hunks and nothing reloads them —
  // same fix shape as `prDiffRefreshToken` above.
  const [worktreeDiffRefreshToken, setWorktreeDiffRefreshToken] = React.useState(0)
  // Syntax-highlight spans for the diff currently in view (#1117
  // follow-up). Owned by `useDiffSyntaxState` (app.ts decomposition item 2 /
  // #1237); the `useState` stays in this exact slot while the effect that
  // computes the spans is issued ~600 lines below by `useDiffSyntaxHighlight`,
  // in its original position — a two-hook split to preserve hook ordering.
  // `undefined` = no highlighting (renders plain).
  const {diffSyntaxSpans, setDiffSyntaxSpans} = useDiffSyntaxState(React)
  // Stash diff explorer (Enter on a stash row): the runtime fetches
  // `git stash show -p <ref>` lazily once the diff view becomes active
  // with diffSource='stash'. Lines are stored as a flat string[] —
  // renderDiffSurface paints each line through diffLineProps so +/-
  // colors match the commit-diff path.
  const {stashDiffLines, setStashDiffLines, stashDiffLoading, setStashDiffLoading} = useStashDiffState(React)
  // #779 — compare-two-refs diff state. Loaded lazily when the diff
  // view becomes active with `diffSource === 'compare'`.
  const {compareDiffLines, setCompareDiffLines, compareDiffLoading, setCompareDiffLoading, compareSummary, setCompareSummary} = useCompareDiffState(React)
  // #1363 — PR-triage diff state (Enter on a triage row). Loaded lazily
  // when the diff view becomes active with `diffSource === 'pr'`; the
  // loader hook below serves repeat opens from a bounded per-number
  // cache invalidated when the triage list refetches.
  const {
    prDiffLines, setPrDiffLines,
    prDiffLoading, setPrDiffLoading,
    prDiffError, setPrDiffError,
  } = usePullRequestDiffState(React)
  // OSS-452 — bumped every time `refreshContext` settles so the diff
  // hydration effect re-evaluates even when `pullRequestList`'s reference
  // is now preserved across refreshes (see `mergeRefreshedContext`). Without
  // this, a failed `gh pr diff` fetch's `r`-to-retry only worked once: the
  // unchanged `pullRequestList` reference meant the effect's deps never
  // changed on a second refresh.
  const [prDiffRefreshToken, setPrDiffRefreshToken] = React.useState(0)
  // Load-more pagination state, owned by `useHistoryPaginationState` (app.ts
  // decomposition item 3 / #1237). The `useState` pair stays in this exact
  // slot; the setters are shared (the loader `useLoadMoreHistory` below plus
  // the history-filter / graph-toggle effects all write them), so the hook
  // owns the slots and hands values + setters back here. The lazy seed for
  // `hasMoreCommits` is preserved verbatim inside the hook.
  const {
    hasMoreCommits,
    setHasMoreCommits,
    loadingMoreCommits,
    setLoadingMoreCommits,
  } = useHistoryPaginationState(React, {logArgv, rows})
  const loadingMoreCommitsRef = React.useRef(false)
  const loadMoreRequestRef = React.useRef(0)
  const mountedRef = React.useRef(true)
  // #1384 — render-fresh mirror of the repo-frame depth
  // (`state.repoStack.length - 1`). The history ROW loaders capture it
  // at dispatch and re-read it at resolve to drop completions that
  // straddle a repo-frame push / pop — rows live in the single reducer
  // state and are swapped in place per frame, so unlike the #994
  // context loaders there is no per-frame slot to route a late write
  // to; dropping is the only safe completion. A ref (not a closure
  // capture) so the STABLE loader callbacks always see the live depth.
  const repoFrameDepthRef = React.useRef(state.repoStack.length - 1)
  repoFrameDepthRef.current = state.repoStack.length - 1
  // #1361 follow-up — monotonic counter bumped by useHistoryRefetch
  // every time it fires a filter/graph/frame refetch. useDeferredBootLoad
  // captures it at dispatch and re-checks at resolve so its one-shot
  // background fetch can't clobber a filter the user submitted while it
  // was still in flight. See isStaleBootLoadResolve in loadMoreResolver.ts.
  const historyRefetchGenerationRef = React.useRef(0)

  // P4.3 — idle tip rotation. Extracted into `useIdleTip` (0.72 app.ts
  // decomposition). The hook issues the `useState` tick counter then the
  // timer `useEffect` in the same order and with the same dep array the
  // inline cluster used, so React hook ordering and the grace/cadence +
  // reset-on-statusMessage timer semantics are unchanged; it returns the
  // gated `idleTip` (tips enabled, no active statusMessage) via the same
  // `pickIdleTip` provider argument.
  const idleTip = useIdleTip(React, {
    idleTipsEnabled,
    statusMessage: state.statusMessage,
    statusTtl: state.statusTtl,
    provider: context.provider?.repository.provider,
  })

  // Animation tick driver for loading states. Increments every 80ms
  // while any overlay/surface is in a loading state — the renderer
  // derives a spinner frame from `spinnerFrame % FRAMES.length` so
  // the user sees motion instead of static "generating…" copy.
  //
  // Driven by a single shared tick rather than per-surface intervals
  // because the cost of an Ink re-render is the whole app; one
  // interval is the same cost as N. We pause the tick entirely when
  // nothing is loading so an idle workstation doesn't waste cycles
  // re-rendering the same frame.
  // Hide loading text for the first 200ms of a loading episode (#2166).
  useLoadingTextDelay(React)

  const spinnerFrame = useSpinnerFrame(React, {
    splitPlanStatus: state.splitPlan?.status,
    changelogStatus: state.changelogView.status,
    commitComposeLoading: state.commitCompose.loading,
    remoteOp: state.remoteOp,
    statusLoading: state.statusLoading,
    pendingItemAction: state.pendingItemAction,
  })

  const selected = getSelectedInkCommit(state)
  const selectedDetailFile = detail?.files[state.selectedFileIndex]
  // Status-surface derived data (#776 / #791 / #808). Extracted into
  // `useStatusSurfaceData` (0.72 app.ts decomposition). The hook issues
  // one `React.useMemo` per value in the same order — and with the same
  // per-value dependency arrays — these memos used to, delegating to the
  // pure `buildStatusSurfaceData` core. Hook call-order and per-value
  // reference identity are unchanged:
  // `visibleWorktreeFiles` is the single source of truth for
  // staged/unstaged/untracked filtering and feeds the grouping below; it
  // stays internal to the hook (no direct consumer in app.ts), so only
  // the values app.ts reads are destructured:
  //  - `visibleWorktreeGroups` / `visibleWorktreeFilesGrouped` drive the
  //    status surface's three-tier cursor model and keep the rendered
  //    list in canonical group order regardless of the order
  //    `git status --porcelain` emits.
  //  - `selectedWorktreeFile` keeps a dedicated memo (deps
  //    `[visibleWorktreeFilesGrouped, selectedWorktreeFileIndex]`) so an
  //    unchanged selection yields a stable reference — it feeds the
  //    worktree-diff and worktree-hunks effects below via its `.path` /
  //    `.indexStatus` / `.worktreeStatus`.
  //  - `stashDiffParsedFiles` is the per-file segmentation of the active
  //    stash patch (hoisted out of useInput / the yank handler /
  //    renderDiffSurface, all of which used to re-walk the patch text).
  const {
    visibleWorktreeGroups,
    visibleWorktreeFilesGrouped,
    selectedWorktreeFile,
    stashDiffParsedFiles,
  } = useStatusSurfaceData(
    React,
    context.worktree?.files,
    state.statusFilterMask,
    state.selectedWorktreeFileIndex,
    stashDiffLines,
  )

  // #1363 — per-file segmentation of the active PR patch (same
  // `diff --git` walk as `stashDiffParsedFiles`), memoized so the `[`/`]`
  // file-jump offsets in the input handler don't re-parse per keystroke.
  const prDiffParsedFiles = React.useMemo(
    () => (prDiffLines ? parseStashDiffFiles(prDiffLines) : []),
    [prDiffLines],
  )

  // Filtered promoted-view lists (#808). These were recomputed inline
  // inside useInput on every keystroke — for a repo with hundreds of
  // branches / tags and an active filter, that's hundreds of regex
  // matches per arrow-key press. Memoizing on (raw list, filter)
  // collapses the work to one pass per filter / data change.
  // Extracted into `useFilteredLists` (0.72 app.ts decomposition). The
  // hook issues one `React.useMemo` per list in the same order — and
  // with the same per-list dependency arrays — these memos used to,
  // delegating to the pure `buildFilteredLists` core. Hook call-order
  // and per-list reference identity are unchanged; every downstream
  // consumer (the input handler, cursor-sync) destructures the same
  // names below.
  const {
    filteredBranchList,
    filteredTagList,
    filteredStashList,
    filteredWorktreeList,
    filteredReflogList,
    filteredSubmoduleList,
    filteredRemoteList,
    filteredIssueList,
    filteredPullRequestTriageList,
  } = useFilteredLists(React, context, state.filter, {
    branchSort: state.branchSort,
    tagSort: state.tagSort,
  })

  const dispatch = React.useCallback((action: Parameters<typeof applyLogInkAction>[1]) => {
    setState((current) => applyLogInkAction(current, action))
  }, [])

  // Deferred commit-log loader (#808). Extracted into `useDeferredBootLoad`
  // (OSS-463 app.ts decomposition) — one-shot mount effect, frame-tagged,
  // with stale-frame and mounted-ref guards. See that module's header for
  // the full rationale.
  useDeferredBootLoad(React, {
    loadRows,
    logArgv,
    dispatch,
    mountedRef,
    repoFrameDepthRef,
    setHasMoreCommits,
    historyRefetchGenerationRef,
  })

  // Auto-dismiss status messages after a short window so transient
  // confirmations ("Pulled current branch", "Edited foo.ts") don't
  // linger forever. Extracted into `useStatusAutoDismiss` (0.72 app.ts
  // decomposition). The hook issues the single timer `useEffect` in the
  // same position and with the same dep array the inline cluster used, so
  // React hook ordering and the timer's reset/cancel/mountedRef semantics
  // are unchanged: each new message resets the timer, clearing the message
  // via setStatus(undefined) cancels it, and it doesn't fire while a modal
  // (input prompt, confirmation, palette) is open — those flows use the
  // status line as live feedback for the open task.
  useStatusAutoDismiss(React, {
    statusMessage: state.statusMessage,
    statusKind: state.statusKind,
    statusLoading: state.statusLoading,
    inputPrompt: state.inputPrompt,
    pendingConfirmationId: state.pendingConfirmationId,
    pendingChoice: state.pendingChoice,
    showCommandPalette: state.showCommandPalette,
    dispatch,
    mountedRef,
  })

  // History refresh callback (#1418 app.ts decomposition). Re-fetches the
  // head of the commit log after any operation that creates or rewrites
  // history locally. Owned by `useHistoryRefresh`.
  const { refreshHistoryRows, lastSelfHistoryRefreshAtRef } = useHistoryRefresh(React, {
    git,
    logArgv,
    dispatch,
    mountedRef,
    repoFrameDepthRef,
    setHasMoreCommits,
    fullGraph: state.fullGraph,
    historyFetchArgs: state.historyFetchArgs,
    historyRefetchGenerationRef,
    loadedCommitCount: state.mainHistoryCommitCount,
  })

  // Render-fresh snapshot of `state` for `refreshContext`'s rectification
  // step (OSS-1001 / #1671) — read at refresh-completion time via the ref
  // rather than closing over `state` directly, so `refreshContext` keeps
  // its stable identity (it feeds `useRefreshWatcher`'s effect deps below;
  // re-memoizing it every keystroke would re-subscribe the fs watcher).
  const stateRef = React.useRef(state)
  stateRef.current = state

  // Context refresh callbacks (#1418 app.ts decomposition). Owns
  // `refreshContext` and `refreshWorktreeContext` — the two async callbacks
  // that re-fetch git metadata. Also owns the per-frame monotonic
  // request-id refs that sequence overlapping refreshes.
  const { refreshContext, refreshWorktreeContext, lastSelfRefreshAtRef } = useContextRefresh(React, {
    git,
    runtimesLength: runtimes.length,
    worktree: context.worktree,
    dispatch,
    stateRef,
    setContext,
    setContextStatus,
    setPrDiffRefreshToken,
    setWorktreeDiffRefreshToken,
  })

  // Live refresh: watch .git metadata + the working tree root and reload
  // context when something changes outside the TUI. Lifted verbatim into
  // `useRefreshWatcher` (0.72 app.ts decomposition, PR 9).
  useRefreshWatcher(React, {
    git,
    mountedRef,
    refreshContext,
    refreshWorktreeContext,
    refreshHistoryRows,
    lastSelfRefreshAtRef,
    lastSelfHistoryRefreshAtRef,
  })

  // Per-repo sidebar tab persistence (#21). Resolve the repo root, look
  // up the cached tab, and dispatch `restoreSidebarTab` once on mount so
  // the user lands on whichever tab they were last on for this project.
  // `restoreSidebarTab` (vs `setSidebarTab`) intentionally does not pull
  // focus into the sidebar — the user lands on commits, the saved tab
  // is just visible in the gutter.
  //
  // The save effect listens to `userSidebarTab` (the user's explicit
  // choice mirror), not `sidebarTab`. That way the auto-switch to
  // Branches when entering compose / status doesn't overwrite the saved
  // preference.
  const repoRootRef = React.useRef<string | undefined>(undefined)
  useViewModePersistence(React, {
    git,
    dispatch,
    repoRootRef,
    userSidebarTab: state.userSidebarTab,
    diffViewMode: state.diffViewMode,
  })

  // P-stash-explorer: load `git stash show -p <ref>` once the diff view
  // becomes active with diffSource='stash'. Best-effort — empty stashes
  // or read errors fall through to a "no diff" hint at the render site.
  // Lifted verbatim into `useStashDiffHydration` (0.72 app.ts
  // decomposition, PR 8) — the guard, the `active` cancellation flag, the
  // `safe()` wrapper, the loading toggle, and the dependency array all
  // carry over byte-for-byte.
  useStashDiffHydration(React, {
    git,
    activeView: state.activeView,
    diffSource: state.diffSource,
    stashDiffRef: state.stashDiffRef,
    setStashDiffLines,
    setStashDiffLoading,
  })

  // #879 (item 2) — load commit detail for the active bisect's
  // current candidate so the bisect surface can show "what changed
  // here" alongside the decision keys. Mirrors the history-detail
  // loader's shape but keyed on `bisect.currentSha` and only fires
  // when the bisect view is active. Best-effort: any failure leaves
  // the surface in its non-detail mode (decision log only) — never
  // crash the workstation because git couldn't resolve a sha.
  // Owned by `useBisectCandidateState` (app.ts decomposition item 2 / #1237).
  // The `useState` pair stays in this exact slot (just above the
  // `useBlameLoadingState` call); the loader effect that toggles it is issued
  // a few lines below by `useBisectCandidateHydration`, in its original
  // position — a two-hook split to preserve React hook ordering.
  const {
    bisectCandidateDetail,
    setBisectCandidateDetail,
    bisectCandidateLoading,
    setBisectCandidateLoading,
  } = useBisectCandidateState(React)
  // On-demand blame hydration flag (#0.71). True while the debounced
  // `getBlame` for the active `state.blamePath` is in flight; the blame
  // surface shows a loading placeholder until the parse lands in the
  // `blameByPath` cache. The `useState` is issued here (in its original
  // slot, next to the bisect-candidate `useState`s) by `useBlameLoadingState`
  // to preserve hook ordering; the debounced effects that toggle it live in
  // `useDetailHydration` further down (0.72 app.ts decomposition, PR 7).
  const { blameLoading, setBlameLoading, blameFailure, setBlameFailure } =
    useBlameLoadingState(React)
  // On-demand file-history hydration flag (#COCO-14). Mirrors blameLoading —
  // issued here (hook ordering) and toggled by the hydration effect below.
  const {
    fileHistoryLoading,
    setFileHistoryLoading,
    fileHistoryFailure,
    setFileHistoryFailure,
  } = useFileHistoryLoadingState(React)
  const bisectCandidateSha = state.activeView === 'bisect' && context.bisect?.active
    ? context.bisect.currentSha
    : ''
  // Lifted verbatim into `useBisectCandidateHydration` (app.ts decomposition
  // item 2 / #1237) — the empty-sha guard, `active` cancellation flag, `safe()`
  // wrapper, loading toggles, and `[git, bisectCandidateSha]` dependency array
  // carry over byte-for-byte. Issued here, in its original slot; the `useState`
  // pair it writes is owned by `useBisectCandidateState` above.
  useBisectCandidateHydration(React, {
    git,
    bisectCandidateSha,
    setBisectCandidateDetail,
    setBisectCandidateLoading,
  })

  // #779 — load `git diff <base>..<head>` once the diff view becomes
  // active with diffSource='compare'. Mirrors the stash loader's
  // shape; the surface renders the lines via the same +/-/@@ coloring
  // path. On unknown ref / git error, `safe()` swallows and the
  // surface falls back to a "no diff" hint.
  const compareBaseRef = state.compareBase?.ref
  const compareHeadRef = state.compareHead?.ref
  // Lifted verbatim into `useCompareDiffHydration` (0.72 app.ts
  // decomposition, PR 8) — guard, `active` flag, `safe()` wrapper, loading
  // toggle, and dependency array carry over byte-for-byte.
  useCompareDiffHydration(React, {
    git,
    activeView: state.activeView,
    diffSource: state.diffSource,
    compareBaseRef,
    compareHeadRef,
    setCompareDiffLines,
    setCompareDiffLoading,
    setCompareSummary,
  })

  // Reset compare-diff state whenever the diff view exits. Without
  // this, opening a new compare immediately after closing one would
  // briefly show the previous comparison's lines while the new
  // loader runs.
  React.useEffect(() => {
    if (state.diffSource !== 'compare') {
      setCompareDiffLines(undefined)
      setCompareSummary(undefined)
      setCompareDiffLoading(false)
    }
  }, [state.diffSource])

  // Lifted verbatim into `useWorktreeHunksHydration` (0.72 app.ts
  // decomposition, PR 8) — guard, `active` flag, `safe()` wrapper, loading
  // toggle, and dependency array carry over byte-for-byte.
  useWorktreeHunksHydration(React, {
    git,
    activeView: state.activeView,
    diffSource: state.diffSource,
    selectedWorktreeFile,
    worktreeDiffRefreshToken,
    setWorktreeHunks,
    setWorktreeHunksLoading,
  })

  // #931 PR 5 — Cache-aware boot load. The frame's `git` instance is
  // the dep that drives this effect; on push, the new frame's runtime
  // starts every key in `'loading'` and we fetch fresh. On pop, the
  // parent's runtime carries cached context across the drill-out cycle
  // (`'ready'` for already-loaded keys), and the per-key gate below
  // skips the fetch so the user's drill-out is instant + flicker-free.
  //
  // `contextStatusRef` reads the latest status without putting
  // `contextStatus` in the effect deps — including it would re-fire
  // the effect on every per-key 'ready' write the effect itself
  // produces, causing duplicate in-flight fetches for not-yet-completed
  // keys. The ref pattern gives us "read latest" semantics with the
  // effect still gated on git swaps only.
  const contextStatusRef = React.useRef(contextStatus)
  contextStatusRef.current = contextStatus
  // Cache-aware boot load + lazy PR-overview hydration. Both effects were
  // lifted verbatim into `useContextHydration` (0.72 app.ts decomposition,
  // PR 9): the per-key `'ready'` gate (read through `contextStatusRef`),
  // the `active` cancellation flag, the PR view / cache guards, and — the
  // critical invariant — the `issuedAtDepth = runtimes.length - 1`
  // frame-tag captured *before* the await all carry over byte-for-byte, as
  // do the dep arrays. `loadLogInkContextEntries` (the boot loader table)
  // and `contextStatusRef` stay here and are injected so the move stays
  // faithful without relocating unrelated module-local helpers.
  useContextHydration(React, {
    git,
    activeView: state.activeView,
    context,
    runtimes,
    loadLogInkContextEntries,
    contextStatusRef,
    setContext,
    setContextStatus,
  })

  // Lazy-load the issue triage list (#882 phase 3, filter-aware
  // since phase 6). Fires on entry to the view AND on filter
  // preset changes (`f` cycles the preset; the dep on
  // `state.selectedIssueFilter` triggers the refetch). The
  // existing `context.issueList` guard collapses to a no-op when
  // the preset hasn't changed and data is already loaded.
  // Forge facade (#1418 app.ts decomposition). Derives the provider /
  // path / host from `context.provider` and memoizes the `ForgeActions`
  // instance. Owned by `useForgeAdapter`.
  const { forge, forgeProvider } = useForgeAdapter(React, { context })

  // OSS-1615 — lazy-load the per-check breakdown for the current branch's
  // PR once the `pull-request` view is active. Sibling of the PR-overview
  // effect in `useContextHydration`, but split into its own hook because
  // it needs `forge` (resolved above, after that hook already ran).
  usePullRequestChecksHydration(React, {
    getPullRequestChecks: forge.getPullRequestChecks,
    activeView: state.activeView,
    pullRequestNumber: context.pullRequest?.currentPullRequest?.number,
    pullRequestChecks: context.pullRequestChecks,
    runtimes,
    setContext,
    setContextStatus,
  })

  // #1363 — load the PR patch (via the forge facade) once the diff view
  // becomes active with diffSource='pr'. Same lazy-loader shape as the
  // stash hydration above, plus a bounded per-number cache keyed on the
  // triage list's identity (a refetch invalidates every cached patch)
  // and a surfaced error message (a failed `gh pr diff` is actionable,
  // unlike a missing stash diff).
  usePullRequestDiffHydration(React, {
    getPullRequestDiffByNumber: forge.getPullRequestDiffByNumber,
    activeView: state.activeView,
    diffSource: state.diffSource,
    prDiffNumber: state.prDiffNumber,
    pullRequestList: context.pullRequestList,
    refreshToken: prDiffRefreshToken,
    setPrDiffLines,
    setPrDiffLoading,
    setPrDiffError,
  })

  // Issue and PR triage list hydration — extracted into dedicated hooks
  // (OSS-463 app.ts decomposition). Same lazy-load + filter-invalidation
  // pattern, now co-located in `useTriageListHydration.ts`.
  useIssueTriageHydration(React, {
    git,
    forge,
    activeView: state.activeView,
    issueList: context.issueList,
    selectedIssueFilter: state.selectedIssueFilter,
    frameDepth: runtimes.length - 1,
    repoFrameDepthRef,
    setContext,
    setContextStatus,
  })

  usePullRequestTriageHydration(React, {
    git,
    forge,
    activeView: state.activeView,
    pullRequestList: context.pullRequestList,
    selectedPullRequestFilter: state.selectedPullRequestFilter,
    frameDepth: runtimes.length - 1,
    repoFrameDepthRef,
    setContext,
    setContextStatus,
  })

  // Per-item inspector hydration (#882) + on-demand blame hydration
  // (#0.71). When the user rests the cursor on an issue / PR row for
  // ~250ms — or opens the blame view for a path for ~150ms — fetch the
  // detail and cache it keyed by number / path. Cursoring back to a
  // previously-fetched item renders the cached entry instantly; rapid
  // j/k navigation never fires a `gh` / `git blame` call because the
  // debounce timer resets on every cursor move. The three debounced
  // effects (issue detail, PR detail, blame) were lifted verbatim into
  // `useDetailHydration` (0.72 app.ts decomposition, PR 7) — the debounce
  // delays, the `active` cancellation flag, the cache-skip check, the
  // `clearTimeout` cleanup, and the `issuedAtDepth` frame-tag captured
  // before the await all carry over byte-for-byte. The `blameLoading`
  // `useState` it toggles is issued above by `useBlameLoadingState`.
  useDetailHydration(React, {
    git,
    forge,
    state,
    context,
    runtimes,
    filteredIssueList,
    filteredPullRequestTriageList,
    setContext,
    setBlameLoading,
    setFileHistoryLoading,
    setBlameFailure,
    setFileHistoryFailure,
  })

  // Lets the terminal lifecycle report an unhandled rejection on the status
  // line, and carries the commit draft out for the error boundary (#2206).
  useRecoveryBridges(React, {
    dispatch,
    reportErrorRef,
    recoveryRef,
    composeSummary: state.commitCompose.summary,
    composeBody: state.commitCompose.body,
  })

  // Stash files load only while a stash surface is showing (#2209): listing
  // them eagerly cost a `git stash show` per stash on every refresh.
  useStashFilesHydration(React, {
    git,
    stashes: context.stashes?.stashes,
    active: state.activeView === 'stash' || state.sidebarTab === 'stashes',
    runtimes,
    setContext,
  })

  // Commit-detail loader, lifted verbatim into `useCommitDetailHydration`
  // (app.ts decomposition item 1a / #1237) — guard, `active` cancellation
  // flag, `safe()` wrapper, `detailLoading` toggles, and `[git, selected?.hash]`
  // dependency array carry over byte-for-byte. Issued here, in its original
  // slot; the `useState` it toggles is owned by `useCommitDetailState` above.
  useCommitDetailHydration(React, {
    git,
    selected,
    setDetail,
    setDetailLoading,
  })

  // #806 follow-up — auto-jump the history view to whichever branch /
  // tag / stash the user is cursoring (cluster N). Lifted verbatim into
  // `useHistoryCursorSync` (0.72 app.ts decomposition, PR 10): the two
  // cluster-local refs (`lastSyncedHashRef`, `attemptedContextHashesRef`),
  // the forward-reference bridge ref (`loadCommitContextRef`), and the
  // sync + reset effects move over in the same declaration order with
  // byte-identical dep arrays. The hook RETURNS `loadCommitContextRef` so
  // the load-more cluster (`useLoadMoreHistory`, far below) can keep its
  // `loadCommitContextRef.current = loadCommitContext` assignment in the
  // exact same relative slot — see that hook for the full render-order
  // race write-up.
  const loadCommitContextRef = useHistoryCursorSync(React, {
    dispatch,
    context,
    state,
  })

  // Lifted verbatim into `useWorktreeDiffHydration` (0.72 app.ts
  // decomposition, PR 8) — guard, `active` flag, `safe()` wrapper, loading
  // toggle, and dependency array carry over byte-for-byte.
  useWorktreeDiffHydration(React, {
    git,
    activeView: state.activeView,
    diffSource: state.diffSource,
    selectedWorktreeFile,
    worktreeDiffRefreshToken,
    setWorktreeDiff,
    setWorktreeDiffLoading,
  })

  // Syntax-highlight the diff currently in view, off the render path
  // (#1117 follow-up). Lifted verbatim into `useDiffSyntaxHighlight` (app.ts
  // decomposition item 2 / #1237) — the gate, the commit-vs-worktree source
  // detection, the `active` cancellation flag, the `highlightDiffCode` call,
  // and the dependency array carry over byte-for-byte. Issued here, in its
  // original slot; the `useState` it writes is owned by `useDiffSyntaxState`
  // above.
  useDiffSyntaxHighlight(React, {
    syntaxHighlightEnabled,
    noColor: theme.noColor,
    activeView: state.activeView,
    diffSource: state.diffSource,
    selectedDetailFile,
    filePreview,
    worktreeDiff,
    setDiffSyntaxSpans,
  })

  // Lifted verbatim into `useWorktreeStageActions` (0.72 app.ts
  // decomposition — the first extraction of action callbacks). The four
  // staging/revert handlers are contiguous and invoked ONLY from the input
  // handler's keystroke dispatch (no effect/memo dep-array reference), so a
  // single hook at this slot preserves both hook order and the four
  // `useCallback` identities. Bodies + dep arrays are byte-identical; the
  // only change is `state.worktreeDiffOffset` is threaded in as
  // `worktreeDiffOffset` (same value).
  const {
    toggleSelectedFileStage,
    toggleSelectedHunkStage,
    revertSelectedFile,
    revertSelectedHunk,
    stageSelectedLines,
    revertSelectedLines,
  } = useWorktreeStageActions(React, {
    git,
    dispatch,
    selectedWorktreeFile,
    worktreeDiff,
    worktreeHunks,
    worktreeDiffOffset: state.worktreeDiffOffset,
    diffLineSelectAnchor: state.diffLineSelectAnchor,
    refreshWorktreeContext,
    // #1353 — optimistic stage/unstage flip on the loaded overview,
    // scoped to the active frame (same depth convention as
    // refreshWorktreeContext).
    mutateWorktreeOverview: (updater) =>
      setContext((current) => ({ ...current, worktree: updater(current.worktree) }), runtimes.length - 1),
    visibleWorktreeFilesGrouped,
    selectedWorktreeFileIndex: state.selectedWorktreeFileIndex,
    statusFilterMask: state.statusFilterMask,
    setWorktreeDiff,
    setWorktreeHunks,
  })

  // Lifted verbatim into `useCommitComposeActions` (0.72 app.ts
  // decomposition). `createCommitFromCompose` and `openComposeInEditor`
  // are non-contiguous in the original file but read only early-declared
  // values, so a single hook call here reproduces both `useCallback`
  // identities exactly. Both are keystroke-dispatch-only — not in any
  // effect/memo dep array — so co-locating them is identity-safe.
  const {
    createCommitFromCompose,
    openComposeInEditor,
  } = useCommitComposeActions(React, {
    git,
    dispatch,
    context,
    commitCompose: state.commitCompose,
    refreshHistoryRows,
    refreshWorktreeContext,
    resumeRef,
  })

  // Lifted verbatim into `useAiCommitDraftActions` (0.72 app.ts
  // decomposition). The hook declares `aiDraftAbortRef` internally
  // (pair-local: read only by these two callbacks) and reproduces both
  // `useCallback` bodies + dep arrays byte-for-byte. `mountedRef` is
  // shared with the rest of the component so it stays here and is
  // threaded in.
  const {
    runAiCommitDraft,
    cancelAiCommitDraft,
  } = useAiCommitDraftActions(React, {
    git,
    dispatch,
    mountedRef,
  })

  // Lifted verbatim into `usePullRequestActions` (0.72 app.ts
  // decomposition). The hook declares `pullRequestBodyCancelRef`
  // internally (pair-local: read only by these two callbacks) and
  // reproduces both `useCallback` bodies + dep arrays byte-for-byte.
  const {
    startCreatePullRequest,
    cancelPullRequestBodyDraft,
  } = usePullRequestActions(React, {
    dispatch,
    context,
    forgeProvider,
  })

  // Lifted verbatim into `useYankActions` (0.72 app.ts decomposition,
  // alongside `useChangelogActions`). `yankText` (generic clipboard copy)
  // and `yankFromActiveView` (view-polymorphic target resolution) are the
  // two clipboard callbacks; they're independent (`yankFromActiveView`
  // resolves the `clipboard` runner directly rather than calling `yankText`),
  // so the hook holds no in-hook cross-reference. All of
  // `yankFromActiveView`'s ~31 dep-array inputs (`context`, `state`,
  // `selected`, `selectedDetailFile`, `stashDiffLines`,
  // `stashDiffParsedFiles`, `visibleWorktreeFilesGrouped`, the three
  // filtered lists) are declared above this slot. Both callbacks are
  // keystroke-dispatch-only — not in any effect/memo dep array — so the
  // move is identity-safe. `yankText` is destructured out so
  // `useChangelogActions` (called next) can thread it into `yankChangelog`.
  const {
    yankText,
    yankFromActiveView,
  } = useYankActions(React, {
    clipboardRunner,
    dispatch,
    context,
    state,
    selected,
    selectedDetailFile,
    stashDiffLines,
    stashDiffParsedFiles,
    visibleWorktreeFilesGrouped,
  })

  // Lifted verbatim into `useChangelogActions` (0.72 app.ts decomposition,
  // alongside `useYankActions`). The four changelog callbacks
  // (`startChangelogView` `L`, `regenerateChangelog` `r`, `yankChangelog`
  // `y`, `openChangelogInEditor` `E`) share the changelog-view orchestration.
  // `regenerateChangelog` references the in-hook `startChangelogView`
  // identity; `yankChangelog` delegates to `yankText` — owned by the
  // `useYankActions` hook called just above and threaded in here — keeping
  // its `[dispatch, changelogViewText, yankText]` dep array verbatim. The
  // `state.changelogCache` / `state.changelogView.text` dep slices are
  // threaded in as `changelogCache` / `changelogViewText` (identical
  // dependency SET). All four are keystroke-dispatch-only — not in any
  // effect/memo dep array — so co-locating them is identity-safe.
  const {
    startChangelogView,
    regenerateChangelog,
    yankChangelog,
    openChangelogInEditor,
    cancelChangelog,
  } = useChangelogActions(React, {
    dispatch,
    context,
    changelogCache: state.changelogCache,
    changelogViewText: state.changelogView.text,
    resumeRef,
    yankText,
  })

  // Lifted verbatim into `useEditorActions` (0.72 app.ts decomposition).
  // `openConfigInEditor` depends on the in-hook `openInEditor` identity
  // (`[dispatch, openInEditor]`), so the pair must share a hook. Both are
  // keystroke-dispatch-only — not in any effect/memo dep array.
  const {
    openInEditor,
    openConfigInEditor,
  } = useEditorActions(React, {
    dispatch,
    refreshWorktreeContext,
    resumeRef,
    repoRootRef,
  })

  // Lifted verbatim into `useCommitSplitActions` (0.72 app.ts
  // decomposition). `startCommitSplit`, `applyCommitSplit`, and
  // `cancelCommitSplit` are three contiguous callbacks sharing the
  // `state.splitPlan` orchestration; all read only early-declared values
  // (`context`, `state.splitPlan`, `git`, `dispatch`, the three refresh
  // callbacks), so a single hook call at their original slot reproduces all
  // three `useCallback` identities exactly. They are keystroke-dispatch-only
  // — not in any effect/memo dep array — so co-locating them is identity-safe.
  const {
    startCommitSplit,
    applyCommitSplit,
    cancelCommitSplit,
  } = useCommitSplitActions(React, {
    git,
    dispatch,
    context,
    splitPlan: state.splitPlan,
    refreshContext,
    refreshHistoryRows,
    refreshWorktreeContext,
    mountedRef,
  })

  // Lifted verbatim into `useWorkflowAction` (0.72 app.ts decomposition,
  // PR 16 — the single largest extraction). The ~1,200-line dispatcher —
  // the `handlers` object literal plus the shared try/catch/finally
  // orchestration, with `runApplyHunk` / `invalidateIssueListCaches` /
  // `invalidatePullRequestListCaches` inline and `lastDroppedStashRef`
  // owned inside — moves wholesale. `context` and `state` are passed WHOLE
  // so the body reads (`state.selectedBranchIndex`, …) and the 18-item dep
  // array stay byte-identical. The callback is keystroke-dispatch-only
  // (the `runWorkflowAction` input event) — not in any effect/memo dep
  // array — so co-locating it is identity-safe.
  const { runWorkflowAction, cancelRemoteOp } = useWorkflowAction(React, {
    createCancellableGit,
    git,
    context,
    state,
    dispatch,
    refreshContext,
    refreshHistoryRows,
    refreshWorktreeContext,
    runtimes,
    setContext,
    setContextStatus,
    forge,
    forgeProvider,
    filteredReflogList,
  })

  // Lifted verbatim into `useCommitFilePreviewHydration` (0.72 app.ts
  // decomposition, PR 8) — guard, `active` flag, `safe()` wrapper, loading
  // toggle, and dependency array carry over byte-for-byte.
  useCommitFilePreviewHydration(React, {
    git,
    selected,
    selectedDetailFile,
    setFilePreview,
    setFilePreviewLoading,
  })

  React.useEffect(() => {
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Load-more pagination + targeted-context loader (cluster O). Lifted
  // verbatim into `useLoadMoreHistory` (0.72 app.ts decomposition, PR 10):
  // the `loadingMoreCommitsRef` mirror effect, the STABLE `loadMoreCommits`
  // `useCallback` (deps `[dispatch, git]`, identity preserved so the
  // cursor-sync chain never sees a stale callback), the scroll-near-bottom
  // auto-trigger effect, the STABLE `loadCommitContext` `useCallback`, and
  // the `loadCommitContextRef.current = loadCommitContext` bridge-assignment
  // effect all move over in the same declaration order with byte-identical
  // dep arrays. `mountedRef`, `loadingMoreCommitsRef`, `loadMoreRequestRef`,
  // the `hasMoreCommits` / `loadingMoreCommits` state and their setters stay
  // in app.ts (read/written by the render and the history-filter / graph-
  // toggle effects) and are passed in. The hook keeps the bridge assignment
  // in its EXACT relative slot so the render-order race documented in
  // `useHistoryCursorSync` cannot recur.
  useLoadMoreHistory(React, {
    git,
    dispatch,
    state,
    logArgv,
    hasMoreCommits,
    setHasMoreCommits,
    loadingMoreCommits,
    setLoadingMoreCommits,
    mountedRef,
    loadingMoreCommitsRef,
    loadMoreRequestRef,
    loadCommitContextRef,
  })

  // Merged history refetch (#1385): server-side filter (#776), graph
  // mode toggle (`g`, #791 follow-up), and repo-frame switches all
  // funnel through ONE effect. Extracted verbatim into
  // `useHistoryRefetch` (OSS-463 app.ts decomposition) — see that
  // module's header for the full history of why this is one merged
  // effect instead of two sibling ones.
  useHistoryRefetch(React, {
    git,
    dispatch,
    logArgv,
    fullGraph: state.fullGraph,
    historyFetchArgs: state.historyFetchArgs,
    mountedRef,
    setHasMoreCommits,
    historyRefetchGenerationRef,
  })

  const commitDiffHunkOffsets = React.useMemo(() => (
    filePreview?.hunks
      .map((line, index) => (line.startsWith('@@') ? index : -1))
      .filter((index) => index >= 0)
  ), [filePreview])

  // Header surface component (#1136, 0.72 phase 7). Built once with a
  // stable identity so the subtree isn't remounted every render — the
  // factory closes over the runtime React instance and rendering
  // primitives, and the component reads state/context/theme/layout from
  // `LogInkRuntimeContext` (the provider installed below) instead of
  // receiving them as positional props. Empty deps: `React`, `h`, `Box`,
  // `Text` are stable for the lifetime of the component.
  const LogInkHeader = React.useMemo(
    () => createLogInkHeader(React, h, { Box, Text }),
    []
  )

  const worktreeDirty = Boolean(
    context.worktree &&
    (context.worktree.stagedCount + context.worktree.unstagedCount + context.worktree.untrackedCount) > 0
  )

  // #1359 — in-TUI interactive rebase entry point. Reads through a
  // render-fresh ref, so instantiation order is identity-safe.
  const { startRebasePlan } = useRebasePlanActions(React, { git, state, dispatch })

  // #1369 — AI conflict resolution (`M` on the conflicts view). Same
  // render-fresh-ref pattern; owns the per-invocation AbortController.
  const {
    startConflictResolution,
    cancelConflictResolution,
    acceptConflictProposal,
    acceptAllConflictProposals,
    editConflictProposal,
  } = useConflictResolutionActions(React, {
    git,
    state,
    context,
    dispatch,
    mountedRef,
    refreshContext,
    resumeRef,
  })

  // In single-pane mode (narrow terminals) only one pane renders, so an
  // active overlay must pull its own pane into view rather than stay
  // hidden behind whatever pane focus points at. The split-plan overlay
  // lives in the main panel; every other overlay (help / palette / theme
  // / gitignore / input prompt / confirmation / chord) renders in the
  // inspector — and takes precedence over split-plan, since a
  // confirmation (e.g. `quit-during-split-apply`) must stay visible even
  // while a split apply is in flight. Ignored above the single-pane
  // breakpoint (all panes show). See `forcedPane.ts` for the derivation.
  //
  // Computed here (moved up from its original slot just above the render
  // path, OSS-1608) so `useInputHandler` below can hit-test mouse clicks
  // against the SAME layout the render path uses this frame — deriving a
  // second copy from `windowSize` there would double the layout-recompute
  // cost and risk drifting out of sync with what's actually on screen.
  const forcedPane = resolveForcedPane(state)

  // Widths follow explicit zoom, not focus (#2157) — Tab must never
  // reflow the row the user is reading. `focusExpandEnabled` is the
  // opt-out (`logTui.focusExpand`) that restores the old
  // auto-widen-on-focus behavior for users who want it back.
  const zoomedPane = state.zoomedPane
    ? PANE_BY_FOCUS[state.zoomedPane]
    : focusExpandEnabled && state.focus !== 'commits'
      ? PANE_BY_FOCUS[state.focus]
      : undefined

  const layout = getLogInkLayout({
    columns: windowSize.columns || process.stdout.columns || LOG_INK_DEFAULT_COLUMNS,
    rows: windowSize.rows || process.stdout.rows || LOG_INK_DEFAULT_ROWS,
    sidebarFocused: state.focus === 'sidebar',
    inspectorFocused: state.focus === 'detail',
    helpOverlayActive: state.showHelp,
    zoomedPane,
    forcedPane,
    helpOverlayMinWidth: HELP_OVERLAY_MIN_WIDTH,
    sidebarMinWidth: SIDEBAR_MIN_WIDTH,
  })

  // Lifted verbatim into `useInputHandler` (0.72 app.ts decomposition, the
  // final big cluster). The single `useInput(…)` keyboard handler — the
  // component's largest reader — moves wholesale: it derives the per-keystroke
  // filtered-list snapshots, assembles the ~60-field input-context object for
  // `getLogInkInputEvents`, and dispatches the returned events into the
  // extracted action callbacks + the reducer. `useInput` (ink's hook) is
  // injected so the hook can call it unconditionally at this exact slot,
  // preserving ink's hook order. `context` and `state` are passed WHOLE so the
  // handler body stays byte-identical; the six pure helpers it calls move into
  // the hook (used nowhere else here). The original had NO `useInput` options
  // argument, so none is threaded.
  useInputHandler(useInput, {
    state,
    context,
    layout,
    mouseEnabled,
    overlayActive: Boolean(forcedPane),
    dispatch,
    showOnboarding,
    dismissOnboarding,
    showOnboardingOverlay,
    filteredBranchList,
    filteredTagList,
    filteredStashList,
    filteredWorktreeList,
    filteredReflogList,
    filteredSubmoduleList,
    filteredRemoteList,
    filteredIssueList,
    filteredPullRequestTriageList,
    visibleWorktreeGroups,
    visibleWorktreeFilesGrouped,
    selectedWorktreeFile,
    stashDiffParsedFiles,
    stashDiffLines,
    prDiffLines,
    prDiffParsedFiles,
    filePreview,
    commitDiffHunkOffsets,
    detail,
    selectedDetailFile,
    selected,
    worktreeDiff,
    activeRepoRoot,
    worktreeDirty,
    windowSize,
    exit,
    refreshContext,
    refreshHistoryRows,
    toggleSelectedFileStage,
    toggleSelectedHunkStage,
    revertSelectedFile,
    revertSelectedHunk,
    stageSelectedLines,
    revertSelectedLines,
    createCommitFromCompose,
    openComposeInEditor,
    runAiCommitDraft,
    cancelAiCommitDraft,
    startCreatePullRequest,
    cancelPullRequestBodyDraft,
    startChangelogView,
    cancelChangelog,
    startConflictResolution,
    cancelConflictResolution,
    cancelRemoteOp,
    acceptConflictProposal,
    acceptAllConflictProposals,
    editConflictProposal,
    startRebasePlan,
    regenerateChangelog,
    yankChangelog,
    openChangelogInEditor,
    yankText,
    yankFromActiveView,
    openInEditor,
    openConfigInEditor,
    startCommitSplit,
    applyCommitSplit,
    cancelCommitSplit,
    runWorkflowAction,
    setThemeSessionPreset,
    saveThemePreset,
    enrichFilterActionWithRectification,
  }, { React, usePaste: ink.usePaste })

  // Runtime Context provider (#1136). Bundles the five most-drilled
  // values so surfaces can read them from context instead of receiving
  // them as positional props. No consumers yet — this PR only installs
  // the provider at the root; the surface families migrate in later PRs.
  // A Context.Provider renders its children transparently (no host
  // output), so wrapping the tree is behavior-preserving.
  const RuntimeContext = getLogInkRuntimeContext(React)
  // What the surfaces render from: a refresh keeps the rows on screen instead
  // of blanking them to "Loading …" (#2166). The header and the hooks keep the
  // real `contextStatus`.
  const displayContextStatus = React.useMemo(
    () => deriveDisplayContextStatus(contextStatus, context),
    [contextStatus, context]
  )
  const runtimeContextValue: LogInkRuntimeContextValue = {
    state,
    dispatch,
    theme,
    layout,
    context,
    contextStatus: displayContextStatus,
    h,
    components: { Box, Text },
  }

  if (layout.tooSmall) {
    return h(Box, {
      flexDirection: 'column',
      height: layout.rows,
      paddingX: 1,
      paddingY: 1,
    },
    h(Text, { bold: true }, appLabel),
    h(Text, undefined, `Terminal too small: ${layout.columns}x${layout.rows}`),
    h(Text, { dimColor: true }, `Minimum size is ${LOG_INK_MIN_COLUMNS}x${LOG_INK_MIN_ROWS}.`),
    h(Text, { dimColor: true }, 'Resize the terminal or run plain coco log.'))
  }

  // First-launch onboarding overlay (P1.3) replaces the entire UI for
  // one render — any keystroke dismisses it and persists the seen-marker.
  if (showOnboarding) {
    return renderOnboardingOverlay(h, { Box, Text }, layout.rows, layout.columns, theme, appLabel)
  }

  // Panel renderers are thunks so single-pane mode can build only the
  // visible pane — the main-panel render in particular is expensive, so
  // we don't want to invoke the two hidden ones just to drop them.
  const sidebarPanel = () =>
    renderSidebar(h, { Box, Text }, state, context, displayContextStatus, layout.sidebarWidth, layout.bodyRows, theme, spinnerFrame)
  const mainSurface: SurfaceRenderContext = {
    h,
    components: { Box, Text },
    state,
    context,
    contextStatus: displayContextStatus,
    bodyRows: layout.bodyRows,
    width: layout.mainPanelWidth,
    theme,
  }
  const mainPanel = () =>
    renderMainPanel(React, mainSurface, {
      worktreeDiff,
      worktreeDiffLoading,
      worktreeHunks,
      worktreeHunksLoading,
      filePreview,
      filePreviewLoading,
      commitDiffHunkOffsets,
      selectedDetailFile,
      stashDiffLines,
      stashDiffLoading,
      compareDiffLines,
      compareDiffLoading,
      compareSummary,
      prDiffLines,
      prDiffLoading,
      prDiffError,
      bisectCandidateDetail,
      bisectCandidateLoading,
      blame: state.blamePath ? context.blameByPath?.get(blameCacheKey(state.blamePath, state.blameRev)) : undefined,
      blameLoading,
      blameFailure:
        state.blamePath && blameFailure?.path === blameCacheKey(state.blamePath, state.blameRev)
          ? blameFailure.message
          : undefined,
      fileHistory: state.fileHistoryPath
        ? context.fileHistoryByPath?.get(state.fileHistoryPath)
        : undefined,
      fileHistoryLoading,
      fileHistoryFailure:
        state.fileHistoryPath && fileHistoryFailure?.path === state.fileHistoryPath
          ? fileHistoryFailure.message
          : undefined,
      hasMoreCommits,
      loadingMoreCommits,
      spinnerFrame,
      density: layout.density,
      rowMode: layout.historyRowMode,
      dateBucketingEnabled: Boolean(dateBucketingEnabled),
      syntaxSpans: diffSyntaxSpans,
    })
  const detailPanel = () =>
    renderDetailPanel(
      React,
      {
        h,
        components: { Box, Text },
        state,
        context,
        contextStatus: displayContextStatus,
        bodyRows: layout.bodyRows,
        width: layout.detailWidth,
        theme,
      },
      {
        detail,
        loading: detailLoading,
        filePreview,
        filePreviewLoading,
        tabbed: layout.inspectorTabbed,
      }
    )

  // Single-pane mode (narrow terminals): exactly one full-width pane,
  // chosen by `layout.visiblePane`; Tab cycles which one. Above the
  // breakpoint all three tile side by side as before.
  const bodyPanels = layout.singlePane
    ? [
        layout.visiblePane === 'sidebar'
          ? sidebarPanel()
          : layout.visiblePane === 'inspector'
            ? detailPanel()
            : mainPanel(),
      ]
    : [sidebarPanel(), mainPanel(), detailPanel()]

  return h(RuntimeContext.Provider, { value: runtimeContextValue },
    h(Box, { flexDirection: 'column', height: layout.rows },
    h(LogInkHeader, { contextStatus, appLabel }),
    h(Box, { flexDirection: 'row', height: layout.bodyRows }, ...bodyPanels),
    renderFooter(h, { Box, Text }, state, context, theme, idleTip, spinnerFrame, layout.singlePane, layout.columns)
    )
  )
}


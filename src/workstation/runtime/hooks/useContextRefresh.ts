/**
 * Context refresh callbacks (extracted from app.ts, #1418 decomposition).
 *
 * Owns `refreshContext` and `refreshWorktreeContext` — the two async
 * callbacks that re-fetch the git metadata context (branches, tags, worktree,
 * provider, stash, etc.) in response to manual `r` or the fs-watcher.
 *
 * Also owns the two per-frame monotonic request-id refs
 * (`refreshContextRequestRef`, `refreshWorktreeRequestRef`) that sequence
 * overlapping refreshes on the same frame — a watcher-triggered silent
 * refresh and a manual `r` can resolve out of order; the id ensures only
 * the latest write lands.
 *
 * The cluster — two `useRef`, two `useCallback` — is issued at the original
 * slot (after the `dispatch` `useCallback` and before `useRefreshWatcher`).
 * Hook order is preserved.
 *
 * `React` is injected per the runtime's convention.
 */

import type * as ReactTypes from 'react'
import type { SimpleGit } from 'simple-git'
import type { LogInkContext } from '../types'
import type { LogInkContextKey, LogInkContextStatus } from '../../chrome/context'
import { createLogInkContextStatus, mergeRefreshedContext, updateLogInkContextStatus } from '../../chrome/context'
import type { LogInkAction, LogInkState } from '../inkViewModel'
import { computeRefreshRectificationSnapshot, hasRefreshRectification } from '../refreshRectification'
import { markForgeListForRefetch } from './useTriageListHydration'
import { getBranchOverview } from '../../../git/branchData'
import { getLfsAttributeStatus } from '../../../git/lfsAttributes'
import { getSubmoduleOverview } from '../../../git/submoduleData'
import { getRemoteOverview } from '../../../git/remoteData'
import { getGitOperationOverview } from '../../../git/operationData'
import { getProviderOverview } from '../../../git/providerData'
import { getForgePullRequestOverview } from '../../../git/forgeActions'
import { getStashOverview } from '../../../git/stashData'
import { getWorktreeOverview } from '../../../git/statusData'
import { getBisectStatus } from '../../../git/bisectData'
import { getSparseCheckoutStatus } from '../../../git/sparseCheckoutData'
import { getReflogOverview } from '../../../git/reflogData'
import { getTagOverview } from '../../../git/tagData'
import { getWorktreeListOverview } from '../../../git/worktreeData'

async function safe<T>(promise: Promise<T>): Promise<T | undefined> {
  try {
    return await promise
  } catch {
    return undefined
  }
}

/**
 * Load every boot-fetched context section. `failed` lists the sections whose
 * fetch threw; they are absent from `context` (see below).
 */
export async function loadLogInkContextSections(
  git: SimpleGit,
  options: { silent?: boolean } = {},
): Promise<{ context: LogInkContext; failed: LogInkContextKey[] }> {
  // Fetch status --porcelain -z and branch --show-current once, then thread
  // the snapshot into the three consumers that would otherwise each issue an
  // independent probe.  On failure the fields remain `undefined` and each
  // consumer falls back to its own internal fetch, preserving the existing
  // resilience.
  let snapshot: { statusOutput?: string; currentBranch?: string } = {}
  try {
    const [statusOutput, currentBranchRaw] = await Promise.all([
      git.raw(['status', '--porcelain', '-z']),
      git.raw(['branch', '--show-current']),
    ])
    snapshot = { statusOutput, currentBranch: currentBranchRaw.trim() || undefined }
  } catch {
    // Fall through: snapshot fields stay undefined, consumers fetch fresh.
  }

  // When called from a silent (fs-watcher-triggered) refresh, skip the forge
  // and provider network calls.  The keys are omitted entirely from the
  // returned object so that `mergeRefreshedContext` ({...prev, ...next})
  // preserves the previously-loaded values instead of blanking them.
  const skipForge = options.silent === true

  // Each section's fetch either lands or fails on its own. A failed one is
  // left OUT of the result rather than set to `undefined`: the refresh
  // merges `{...previous, ...next}`, so an `undefined` would overwrite the
  // last good data and the view would say "No stashes" or "No local
  // branches" because one `git` call hit a held index.lock. Omitted keys
  // keep the previous value until a later refresh reads them (#1617 did the
  // same for the worktree). The skipped forge keys use the same mechanism.
  const failed: LogInkContextKey[] = []
  const result: LogInkContext = {}
  const sections: Array<[LogInkContextKey, () => Promise<unknown>]> = [
    ['branches', () => getBranchOverview(git, snapshot)],
    ['tags', () => getTagOverview(git)],
    ['worktree', () => getWorktreeOverview(git, snapshot)],
    ['stashes', () => getStashOverview(git)],
    ['worktreeList', () => getWorktreeListOverview(git, snapshot)],
    ['operation', () => getGitOperationOverview(git, snapshot)],
    ['reflog', () => getReflogOverview(git)],
    ['bisect', () => getBisectStatus(git)],
    ['lfs', () => getLfsAttributeStatus(git)],
    ['sparse', () => getSparseCheckoutStatus(git)],
    ['submodules', () => getSubmoduleOverview(git)],
    ['remotes', () => getRemoteOverview(git)],
  ]
  if (!skipForge) {
    sections.push(
      ['pullRequest', () => getForgePullRequestOverview(git)],
      ['provider', () => getProviderOverview(git)],
    )
  }

  await Promise.all(sections.map(async ([key, load]) => {
    try {
      // A loader may legitimately resolve `undefined` (no bisect in
      // progress, no forge remote); that is a real answer and is kept.
      (result as Record<string, unknown>)[key] = await load()
    } catch {
      failed.push(key)
    }
  }))

  return { context: result, failed }
}

const SECTION_LABELS: Partial<Record<LogInkContextKey, string>> = {
  branches: 'branches',
  tags: 'tags',
  worktree: 'working tree status',
  stashes: 'stashes',
  worktreeList: 'worktrees',
  operation: 'operation state',
  reflog: 'reflog',
  bisect: 'bisect state',
  lfs: 'LFS attributes',
  sparse: 'sparse checkout',
  submodules: 'submodules',
  remotes: 'remotes',
  pullRequest: 'pull request',
  provider: 'forge provider',
}

/** "stashes", "stashes and tags", "stashes, tags and remotes". */
export function describeFailedSections(failed: ReadonlyArray<LogInkContextKey>): string {
  const labels = failed.map((key) => SECTION_LABELS[key] ?? key)
  if (labels.length <= 1) return labels.join('')
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`
}

/** {@link loadLogInkContextSections} without the list of failed sections. */
export async function loadLogInkContext(
  git: SimpleGit,
  options: { silent?: boolean } = {},
): Promise<LogInkContext> {
  return (await loadLogInkContextSections(git, options)).context
}

/**
 * Boot-time per-key loader table. Each entry resolves one context key in
 * parallel. Used by `useContextHydration` for the per-key mount load.
 */
export function loadLogInkContextEntries(git: SimpleGit): Array<{
  key: LogInkContextKey
  load: () => Promise<LogInkContext[LogInkContextKey] | undefined>
}> {
  return [
    { key: 'branches', load: () => safe(getBranchOverview(git)) },
    { key: 'tags', load: () => safe(getTagOverview(git)) },
    { key: 'reflog', load: () => safe(getReflogOverview(git)) },
    { key: 'bisect', load: () => safe(getBisectStatus(git)) },
    { key: 'lfs', load: () => safe(getLfsAttributeStatus(git)) },
    { key: 'sparse', load: () => safe(getSparseCheckoutStatus(git)) },
    { key: 'submodules', load: () => safe(getSubmoduleOverview(git)) },
    { key: 'remotes', load: () => safe(getRemoteOverview(git)) },
    { key: 'worktree', load: () => safe(getWorktreeOverview(git)) },
    { key: 'stashes', load: () => safe(getStashOverview(git)) },
    { key: 'worktreeList', load: () => safe(getWorktreeListOverview(git)) },
    { key: 'operation', load: () => safe(getGitOperationOverview(git)) },
    { key: 'provider', load: () => safe(getProviderOverview(git)) },
  ]
}

export type UseContextRefreshDeps = {
  git: SimpleGit
  runtimesLength: number
  /**
   * The active frame's current worktree overview (#1617). Read — never
   * written — so a failed refresh can hand callers back the overview
   * still in context instead of `undefined`. Consumed inside
   * `refreshWorktreeContext` via a ref (OSS-1777), not a closure — the
   * callback's own identity must stay stable across worktree refreshes,
   * since it feeds `useRefreshWatcher`'s effect dep array and a fresh
   * identity there re-subscribes the fs watcher on every refresh.
   */
  worktree: LogInkContext['worktree']
  dispatch: (action: LogInkAction) => void
  /**
   * Render-fresh snapshot of the reducer state (OSS-1001 / #1671), read
   * at refresh-completion time rather than closed over — `refreshContext`
   * is memoized once (its identity feeds `useRefreshWatcher`'s effect dep
   * array; re-memoizing it on every keystroke would re-subscribe the fs
   * watcher), so a stale `state` closure would rectify against whatever
   * the cursor was pointed at when the hook first mounted, not where it
   * actually is when the refresh lands.
   */
  stateRef: ReactTypes.MutableRefObject<LogInkState>
  setContext: (updater: (current: LogInkContext) => LogInkContext, depth: number) => void
  setContextStatus: (
    value: LogInkContextStatus | ((current: LogInkContextStatus) => LogInkContextStatus),
    depth: number,
  ) => void
  setPrDiffRefreshToken: ReactTypes.Dispatch<ReactTypes.SetStateAction<number>>
  /**
   * Bumped whenever `refreshWorktreeContext` actually writes a fresh
   * worktree overview into context (PR #1646 review, following #1579).
   * Centralized here — mirroring `setPrDiffRefreshToken`'s bump inside
   * `refreshContext` above — instead of at each individual stage/revert
   * call site, so every current and future `refreshWorktreeContext`
   * caller gets the reload signal automatically: a worktree mutation can
   * leave the cursored file's own `indexStatus`/`worktreeStatus`
   * unchanged (reverting one of several unstaged hunks; staging the
   * 2nd+ hunk of an already-`MM` file), and those scalar fields are
   * `useDiffHydration`'s only other reload signal.
   */
  setWorktreeDiffRefreshToken: ReactTypes.Dispatch<ReactTypes.SetStateAction<number>>
}

export type RefreshContextOptions = {
  silent?: boolean
  /**
   * Set by the fs watcher for its own refreshes. Every other caller is coco
   * reacting to a change it made (or a manual `r`), which the watcher uses
   * to tell its echo of that change from an outside one (#2209).
   */
  fromWatcher?: boolean
  /**
   * Also mark the cached issue and PR triage lists for refetch so an open
   * triage view fetches them again (the old rows stay up meanwhile). The lists are loaded lazily and kept across
   * refreshes, so without this a manual `r` after `gh auth login` changed
   * nothing, though the empty states say to press it (#2166 review).
   */
  refetchForgeLists?: boolean
}

export type UseContextRefreshResult = {
  refreshContext: (options?: RefreshContextOptions) => Promise<void>
  refreshWorktreeContext: (options?: { silent?: boolean }) => Promise<LogInkContext['worktree']>
  /** `Date.now()` when a refresh not issued by the watcher last started; 0 before any. */
  lastSelfRefreshAtRef: ReactTypes.MutableRefObject<number>
}

export function useContextRefresh(
  React: typeof ReactTypes,
  deps: UseContextRefreshDeps,
): UseContextRefreshResult {
  const {
    git,
    runtimesLength,
    worktree: currentWorktree,
    dispatch,
    stateRef,
    setContext,
    setContextStatus,
    setPrDiffRefreshToken,
    setWorktreeDiffRefreshToken,
  } = deps

  // #1385 — per-frame monotonic request ids for sequencing overlapping
  // refreshes on the same frame. Each call claims the next id before
  // awaiting and drops its resolve if a newer claim exists by the time
  // it lands.
  const refreshContextRequestRef = React.useRef<Record<number, number>>({})
  const refreshWorktreeRequestRef = React.useRef<Record<number, number>>({})
  // OSS-1777 — read the previous overview through a ref so the stale-
  // beats-blank return (#1617) doesn't force `refreshWorktreeContext` to
  // re-memoize on every worktree write; a fresh identity there re-runs
  // `useRefreshWatcher`'s effect, tearing down and rebuilding the fs
  // watcher on every refresh. Assigned every render, read at call time.
  const currentWorktreeRef = React.useRef(currentWorktree)
  currentWorktreeRef.current = currentWorktree

  const lastSelfRefreshAtRef = React.useRef(0)

  const refreshContext = React.useCallback(async (options: RefreshContextOptions = {}) => {
    if (!options.fromWatcher) lastSelfRefreshAtRef.current = Date.now()
    const issuedAtDepth = runtimesLength - 1
    const requestId = (refreshContextRequestRef.current[issuedAtDepth] ?? 0) + 1
    refreshContextRequestRef.current[issuedAtDepth] = requestId
    if (!options.silent) {
      dispatch({ type: 'setStatus', value: 'refreshing repository context' })
      setContextStatus(createLogInkContextStatus('loading'), issuedAtDepth)
    }
    const { context: next, failed } = await loadLogInkContextSections(git, { silent: options.silent })
    // #1385 — a newer refresh was issued for this frame while ours was
    // in flight; its snapshot is fresher than ours, so drop this one.
    if (refreshContextRequestRef.current[issuedAtDepth] !== requestId) {
      return
    }
    // OSS-1001 / #1671 — every field `loadLogInkContext` fetched
    // successfully (of branches, tags, stashes, worktreeList, submodules,
    // remotes — the six views this rectifies) is present on `next`, so it
    // wins the merge below unconditionally; computing the snapshot against
    // `next` here is equivalent to computing it against the merged context,
    // without waiting on the (batched, async) `setContext` write to land. A
    // section that failed is absent, and the rectification skips it.
    const rectification = computeRefreshRectificationSnapshot(stateRef.current, next)
    // OSS-452 — merge, don't replace: preserves lazily-loaded slices.
    setContext((current) => {
      const merged = mergeRefreshedContext(current, next)
      // Keep the old rows up while the triage views fetch again.
      return options.refetchForgeLists
        ? {
          ...merged,
          issueList: markForgeListForRefetch(merged.issueList),
          pullRequestList: markForgeListForRefetch(merged.pullRequestList),
        }
        : merged
    }, issuedAtDepth)
    if (hasRefreshRectification(rectification)) {
      dispatch({ type: 'rectifyPromotedSelections', snapshot: rectification })
    }
    setContextStatus(createLogInkContextStatus('ready'), issuedAtDepth)
    // Force PR-diff hydration re-evaluation.
    setPrDiffRefreshToken((token) => token + 1)
    if (!options.silent) {
      dispatch(failed.length > 0
        ? {
          type: 'setStatus',
          value: `Couldn't refresh ${describeFailedSections(failed)}; showing the last loaded data. Press r to retry.`,
          kind: 'warning',
        }
        : { type: 'setStatus', value: 'repository context refreshed' })
    }
  }, [dispatch, git, runtimesLength, setContext, setContextStatus, setPrDiffRefreshToken, stateRef])

  const refreshWorktreeContext = React.useCallback(async (options: { silent?: boolean } = {}) => {
    const issuedAtDepth = runtimesLength - 1
    const requestId = (refreshWorktreeRequestRef.current[issuedAtDepth] ?? 0) + 1
    refreshWorktreeRequestRef.current[issuedAtDepth] = requestId
    if (!options.silent) {
      setContextStatus(
        (current) => updateLogInkContextStatus(current, 'worktree', 'loading'),
        issuedAtDepth,
      )
    }
    const worktree = await safe(getWorktreeOverview(git))

    // #1385 — a newer worktree refresh was issued for this frame while
    // ours was in flight. Skip the context write but still return OUR
    // overview.
    if (refreshWorktreeRequestRef.current[issuedAtDepth] !== requestId) {
      return worktree
    }

    if (worktree === undefined) {
      // #1617 — a transient git failure (e.g. index.lock contention
      // during an external operation) must not blank a previously-good
      // overview. Stale beats blank (mirrors the policy
      // `useHistoryRefresh.ts` documents for rows): skip the write
      // entirely — the worktree, blame cache, and file-history cache all
      // stay put — and hand the caller back the overview still in
      // context instead of `undefined`.
      setContextStatus(
        (current) => updateLogInkContextStatus(current, 'worktree', 'ready'),
        issuedAtDepth,
      )
      return currentWorktreeRef.current
    }

    setContext(
      (current) => ({
        ...current,
        worktree,
        // Drop the blame cache: staging/unstaging/reverting changes the
        // working-tree contents, so cached attribution is stale.
        blameByPath: undefined,
        // Drop file-history cache for the same reason.
        fileHistoryByPath: undefined,
      }),
      issuedAtDepth,
    )
    setContextStatus(
      (current) => updateLogInkContextStatus(current, 'worktree', 'ready'),
      issuedAtDepth,
    )
    // #1579 / PR #1646 review — force worktree-diff/hunks hydration to
    // re-evaluate on every actual worktree refresh, not just ones where
    // the cursored file's own status happens to change.
    setWorktreeDiffRefreshToken((token) => token + 1)
    return worktree
  }, [git, runtimesLength, setContext, setContextStatus, setWorktreeDiffRefreshToken])

  return { refreshContext, refreshWorktreeContext, lastSelfRefreshAtRef }
}

import { BranchOverview } from '../../git/branchData'
import { GitLogCommitRow } from '../../git/logData'
import { GitOperationOverview } from '../../git/operationData'
import { ProviderOverview } from '../../git/providerData'
import { PullRequestOverview } from '../../git/pullRequestData'
import { StashOverview } from '../../git/stashData'
import { WorktreeOverview } from '../../git/statusData'
import { TagOverview } from '../../git/tagData'
import { WorktreeOverview as WorktreeListOverview } from '../../git/worktreeData'
import type { LogInkState } from './inkViewModel'

export type LogInkWorkflowContext = {
  branches?: BranchOverview
  contextLoading?: boolean
  operation?: GitOperationOverview
  provider?: ProviderOverview
  pullRequest?: PullRequestOverview
  selectedCommit?: GitLogCommitRow
  stashes?: StashOverview
  tags?: TagOverview
  worktree?: WorktreeOverview
  worktreeList?: WorktreeListOverview
}

export type LogInkWorkflowSection = {
  title: string
  lines: string[]
}

export type LogInkWorkflowActionKind = 'normal' | 'destructive' | 'ai'

export type LogInkWorkflowAction = {
  id: string
  key: string
  label: string
  description: string
  kind: LogInkWorkflowActionKind
  requiresConfirmation: boolean
  estimatedTokens?: number
  /**
   * Warning copy shown in the confirmation panel when `requiresConfirmation`
   * is true (#1451). When set, the renderer uses this instead of the generic
   * "Destructive Git action requires confirmation" fallback. A function form
   * is called with the pending state so payload-dependent copy (e.g. naming
   * the branch being deleted or checked out) can be computed without a
   * per-id if-chain in overlays.ts.
   */
  warning?: string | ((state: LogInkState) => string)
  /**
   * Target contract (#1361 multi-select). `'multi'` workflows resolve
   * their targets through the batch selector (range → marked set →
   * cursored single) and execute against every resolved item; the
   * confirm panel pluralizes accordingly. `'single'` workflows always
   * act on the one cursored item and ignore marks entirely — the plural
   * contract is opt-in per workflow so a checkout can never accidentally
   * become plural. Required (not optional) so every registry entry is
   * forced to declare its cardinality explicitly.
   */
  targets: 'single' | 'multi'
}

function countLabel(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`
}

export function getLogInkWorkflowSections(context: LogInkWorkflowContext): LogInkWorkflowSection[] {
  const currentBranch = context.branches?.currentBranch || context.provider?.currentBranch || '<detached>'
  const dirty = context.branches?.dirty ? 'dirty worktree' : 'clean worktree'
  const loading = context.contextLoading
  const currentPullRequest = context.provider?.currentPullRequest || context.pullRequest?.currentPullRequest
  const repository = context.provider?.repository
  const repoName = repository?.owner && repository.name
    ? `${repository.owner}/${repository.name}`
    : repository?.message || 'local repository'
  const operation = context.operation
  const worktree = context.worktree

  return [
    {
      title: 'Branch',
      lines: [
        `Current: ${currentBranch}`,
        `State: ${dirty}`,
        loading && !context.branches
          ? 'Branch data loading'
          : context.branches
          ? `${countLabel(context.branches.localBranches.length, 'local branch', 'local branches')} | ${countLabel(context.branches.remoteBranches.length, 'remote branch', 'remote branches')}`
          : 'Branch data unavailable',
      ],
    },
    {
      title: 'Provider / PR',
      lines: [
        `Repository: ${repoName}`,
        loading && !context.provider && !context.pullRequest
          ? 'Provider and pull request data loading'
          : currentPullRequest
          ? `PR #${currentPullRequest.number} ${currentPullRequest.state}${currentPullRequest.isDraft ? ' draft' : ''}`
          : 'No pull request detected for current branch',
        context.provider?.authenticated === false ? 'Provider auth: offline' : 'Provider auth: available',
      ],
    },
    {
      title: 'Status',
      lines: loading && !worktree
        ? ['Status data loading']
        : worktree
        ? [
          `${countLabel(worktree.stagedCount, 'staged file')}`,
          `${countLabel(worktree.unstagedCount, 'unstaged file')}`,
          `${countLabel(worktree.untrackedCount, 'untracked file')}`,
        ]
        : ['Status data unavailable'],
    },
    {
      title: 'Tags / Stashes / Worktrees',
      lines: [
        loading && !context.tags ? 'Tags loading' : context.tags ? countLabel(context.tags.tags.length, 'tag') : 'Tags unavailable',
        loading && !context.stashes ? 'Stashes loading' : context.stashes ? countLabel(context.stashes.stashes.length, 'stash', 'stashes') : 'Stashes unavailable',
        context.worktreeList
          ? countLabel(context.worktreeList.worktrees.length, 'worktree')
          : loading
            ? 'Worktrees loading'
            : 'Worktrees unavailable',
      ],
    },
    {
      title: 'Operation / AI',
      lines: [
        loading && !operation
          ? 'Operation data loading'
          : operation?.operation
          ? `${operation.operation} in progress with ${countLabel(operation.conflictedFiles.length, 'conflict')}`
          : 'No merge, rebase, cherry-pick, or revert in progress',
        context.selectedCommit
          ? `AI actions target ${context.selectedCommit.shortHash}; estimates shown before execution`
          : 'AI actions require a selected commit',
      ],
    },
  ]
}

export function getLogInkWorkflowActions(): LogInkWorkflowAction[] {
  return [
    {
      id: 'checkout-branch',
      key: 'enter',
      label: 'Checkout selected branch',
      description: 'Switch to the selected local or remote branch.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'create-pr',
      key: 'C',
      label: 'Create pull request',
      description: 'Create a pull request from the current branch.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      // Per-view-only: scoped to the history view in inkInput so `c`
      // doesn't fire elsewhere. Empty key keeps it palette-discoverable
      // without registering a global hotkey.
      id: 'cherry-pick-commit',
      key: '',
      label: 'Cherry-pick commit',
      description: 'Apply the selected commit on top of the current branch (after confirmation).',
      kind: 'destructive',
      requiresConfirmation: true,
      // #1361 / #1452 — history is v-range only (no x-marks), so this
      // resolves through the range half of the batch selector
      // (getSelectedCommitRange) rather than marks; still a `'multi'`
      // consumer of the shared #1452 selection model, not a single-item
      // workflow with range bolted on the side.
      targets: 'multi',
    },
    {
      // #1356 — force-push recovery. Never bound to a key: raised as a
      // y-confirm escalation when an ordinary push is rejected
      // non-fast-forward (post-amend/rebase), and palette-reachable.
      // --force-with-lease refuses to clobber remote commits that
      // arrived since the last fetch.
      id: 'force-push-current-branch',
      key: '',
      label: 'Force-push current branch (with lease)',
      description: 'git push --force-with-lease — overwrite the remote branch after a history rewrite.',
      kind: 'destructive',
      requiresConfirmation: true,
      warning: 'Push was rejected (remote moved). --force-with-lease overwrites the remote branch, but still refuses if it moved since your last fetch.',
      targets: 'single',
    },
    {
      id: 'force-push-selected-branch',
      key: '',
      label: 'Force-push selected branch (with lease)',
      description: 'git push --force-with-lease for the cursored branch after a history rewrite.',
      kind: 'destructive',
      requiresConfirmation: true,
      // OSS-2796 — this is now also reachable voluntarily via P→f in
      // the push sub-choice, not just as a rejected-push escalation, so
      // the copy can't assume the push was already rejected.
      warning: '--force-with-lease overwrites the remote branch to match your local history. Still refuses if the remote moved since your last fetch.',
      targets: 'single',
    },
    {
      // Divergence recovery pair — offered via choice prompt when
      // `pull --ff-only` refuses because local and remote diverged.
      // Consent comes from the explicit choice, so no second y-confirm.
      id: 'pull-rebase-current',
      key: '',
      label: 'Pull with rebase',
      description: 'git pull --rebase — replay local commits on top of the diverged remote.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'pull-merge-current',
      key: '',
      label: 'Pull with merge',
      description: 'git pull --no-rebase — merge the diverged remote into the local branch.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      // #1357 — fixup workflow. Scoped to the history view in inkInput
      // (key `f` there; empty key keeps it palette-discoverable without
      // becoming a global binding). Creates an ordinary commit from the
      // staged changes marked `fixup!` for the cursored commit; the
      // y-confirm names the target. The follow-up autosquash below is
      // offered via a choice prompt after this succeeds.
      id: 'fixup-into-commit',
      key: '',
      label: 'Fixup into commit',
      description: 'Commit the staged changes as a fixup! of the cursored commit (squashed on the next autosquash rebase).',
      kind: 'normal',
      requiresConfirmation: true,
      targets: 'single',
    },
    {
      // Runs `rebase -i --autosquash` from the fixup target's parent with
      // the sequence editor disabled — folds pending fixup! commits into
      // their targets without opening an editor. History rewrite, so it
      // rides the y-confirm path; conflicts route to the gx conflicts
      // view like any other rebase.
      id: 'autosquash-rebase',
      key: '',
      label: 'Autosquash fixups',
      description: 'Run git rebase --autosquash to fold fixup! commits into their targets (rewrites history).',
      kind: 'destructive',
      requiresConfirmation: true,
      targets: 'single',
    },
    {
      // Per-view-only: scoped to the commit-diff explore in inkInput.
      // Routed through the y-confirm path because `git checkout <sha> --
      // <path>` overwrites the worktree file unconditionally and we
      // want the user to acknowledge that before discarding any local
      // edits to the path.
      id: 'checkout-file-from-commit',
      key: '',
      label: 'Cherry-pick file from commit',
      description: 'Materialize the selected file from this commit into the working tree (after confirmation).',
      kind: 'destructive',
      requiresConfirmation: true,
      targets: 'single',
    },
    {
      // Per-view-only: scoped to the stash-diff explorer in inkInput.
      // Same overwrite rationale as `checkout-file-from-commit` — the
      // y-confirm path is the dirty-tree warning.
      id: 'checkout-file-from-stash',
      key: '',
      label: 'Cherry-pick file from stash',
      description: 'Materialize the selected file from this stash into the working tree (after confirmation).',
      kind: 'destructive',
      requiresConfirmation: true,
      targets: 'single',
    },
    {
      // Per-view-only: scoped to commit-diff and stash-diff explores in
      // inkInput (key: H). The action is non-destructive in the sense
      // that `git apply` won't lose any data — `git apply -R` undoes
      // it cleanly — so it bypasses the y-confirm path. The patch text
      // travels via the action's `payload` field. Empty key keeps the
      // workflow palette-discoverable without registering a global
      // hotkey (the palette path can't synthesize the patch text and
      // surfaces a hint instead — actual dispatch is from H in diff
      // view).
      id: 'apply-hunk-worktree',
      key: '',
      label: 'Apply hunk to worktree',
      description: 'Extract the hunk under the cursor and apply it to the working tree via `git apply`.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      // Sibling of `apply-hunk-worktree` — same extraction path, but
      // `git apply --cached` so the patch lands in the index without
      // touching the worktree. Bound to the `gH` chord in inkInput.
      id: 'apply-hunk-index',
      key: '',
      label: 'Apply hunk to index',
      description: 'Extract the hunk under the cursor and apply it to the index via `git apply --cached`.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'open-pr',
      key: 'O',
      label: 'Open PR / repo',
      description: 'Open the current branch\'s pull request in the browser, or the repo page if there\'s no PR.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'fetch-remotes',
      key: 'F',
      label: 'Fetch all remotes',
      description: 'Run `git fetch --all --prune` and silently refresh context.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'pull-current-branch',
      key: 'U',
      label: 'Pull current branch',
      description: 'Run `git pull --ff-only` against the current branch.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'push-current-branch',
      key: 'P',
      label: 'Push current branch',
      description: 'Run `git push` for the current branch.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    // Per-view variants of fetch / pull / push that act on the
    // cursored branch instead of the current one. Empty `key` keeps
    // them palette-discoverable without registering a global hotkey —
    // inkInput.ts dispatches them contextually when the user presses
    // F / U / P while the branches sidebar is focused. Outside that
    // context, the F / U / P keys still fire the global *-current-*
    // / fetch-remotes variants above.
    {
      id: 'fetch-selected-branch',
      key: '',
      label: 'Fetch selected branch',
      description: 'Run `git fetch <remote> <branch>` for the cursored branch in the branches view / sidebar.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'pull-selected-branch',
      key: '',
      label: 'Pull selected branch',
      description: 'Pull the cursored branch in the branches view / sidebar. Falls back to a fast-forward-only refspec fetch when the branch is not currently checked out; refuses non-FF.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'review-outgoing-range',
      key: '',
      label: 'Review outgoing commits',
      description: 'Run an AI review on `<upstream>..<branch>` for the cursored branch and list the findings. Never pushes; press P afterwards to push.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'fix-outgoing-subjects',
      key: '',
      label: 'Fix outgoing subjects',
      description: 'Draft Conventional Commits subjects for the current branch\'s non-conforming outgoing commits and open the rebase plan with them set to reword. Nothing is rewritten until you run the plan.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'push-selected-branch',
      key: '',
      label: 'Push selected branch',
      description: 'Run `git push <remote> <branch>` for the cursored branch in the branches view / sidebar.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      // Branch-level workflows — merge, reset, sync. Bound to M / Z / S
      // in the branches view (inkInput); the key field reflects the
      // palette-visible binding (empty for reset-to-branch because it's
      // routed via mode-choice, not a direct palette key).
      id: 'merge-into-current',
      key: 'M',
      label: 'Merge branch into current',
      description: 'Merge the selected branch into the current branch.',
      kind: 'destructive',
      requiresConfirmation: true,
      warning: (state) => state.pendingConfirmationPayload
        || 'Merging into the current branch. Creates a merge commit (or fast-forwards if possible).',
      targets: 'single',
    },
    {
      id: 'reset-to-branch',
      key: '',
      label: 'Reset current branch to ref',
      description: 'Move the current branch pointer to match the selected ref.',
      kind: 'destructive',
      requiresConfirmation: true,
      // OSS-2796 — same mode-aware copy as reset-to-commit above.
      warning: (state) => state.pendingConfirmationPayload === 'hard'
        ? 'git reset --hard — ALL uncommitted working-tree changes are discarded. g u restores HEAD, not your changes.'
        : `git reset --${state.pendingConfirmationPayload || 'mixed'} — moves the branch tip; your changes are kept.`,
      targets: 'single',
    },
    {
      id: 'sync-branch',
      key: 'S',
      label: 'Sync branch (pull + push)',
      description: 'Pull from remote then push local commits.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      // Per-view-only — the inkInput handler scopes this to the tags
      // surface so we don't expose `R` as a remote-delete from elsewhere.
      // The empty `key` keeps the workflow palette-discoverable but does
      // not register a global hotkey.
      id: 'delete-remote-tag',
      key: '',
      label: 'Delete remote tag',
      description: 'Push :tag to origin to delete the selected tag remotely after confirmation.',
      kind: 'destructive',
      requiresConfirmation: true,
      targets: 'single',
    },
    {
      id: 'stage-file',
      key: 'space',
      label: 'Stage or unstage file',
      description: 'Toggle the selected status file between staged and unstaged.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    // Status surface group-level batch ops (#791 follow-up). Triggered
    // by Enter when the cursor is on a status group header
    // (Staged / Unstaged / Untracked). Empty `key` keeps them
    // palette-discoverable without registering a global hotkey — the
    // Enter-on-header path in inkInput is the canonical trigger.
    {
      id: 'unstage-all-staged',
      key: '',
      label: 'Unstage all staged files',
      description: 'Unstage every file currently in the staged group.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'stage-all-unstaged',
      key: '',
      label: 'Stage all unstaged files',
      description: 'Stage every modified-but-not-staged file.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'stage-all-untracked',
      key: '',
      label: 'Stage all untracked files',
      description: 'Add every untracked file to the index.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'delete-branch',
      key: 'D',
      label: 'Delete branch',
      description: 'Delete the selected or marked branches after confirmation.',
      kind: 'destructive',
      requiresConfirmation: true,
      // #1361 — first batch-capable workflow: with x-marks or a v-range
      // active on the branches view, one D deletes them all (each named
      // in the confirm panel).
      targets: 'multi',
    },
    {
      // No key binding — this is raised by the runtime as a second
      // confirmation when a safe `delete-branch` (`git branch -d`) is
      // rejected for an unmerged branch. Reachable from the `:` palette
      // too, as an explicit force-delete that still gates on y-confirm.
      id: 'force-delete-branch',
      key: '',
      label: 'Force-delete branch',
      description: 'Force-delete the selected or marked branches even if not fully merged (git branch -D).',
      kind: 'destructive',
      requiresConfirmation: true,
      warning: 'Not fully merged. Force-delete (git branch -D) is irreversible.',
      // #1361 — after a batch -d refusal the marks that remain
      // resolvable are exactly the refused branches, so the escalated
      // force-delete re-targets precisely them.
      targets: 'multi',
    },
    {
      // #0.71 — rebase the current branch onto the cursored branch/ref
      // (non-interactive `git rebase <ref>`). Per-view-only: the inkInput
      // handler scopes the `r` keystroke to the branches surface and the
      // runtime resolves the cursored + current branch, so the empty
      // `key` keeps it palette-discoverable without registering a global
      // hotkey. The most dangerous op in this release — it rewrites the
      // current branch's history — so it gates on the y-confirm path with
      // a warning naming both branches. A conflict leaves the repo
      // mid-rebase; the existing `gx` / `A` surfaces reflect and unwind
      // it (no `--continue` / `--abort` workflow added here, by design).
      id: 'rebase-onto-branch',
      key: '',
      label: 'Rebase current onto selected ref',
      description: 'Rebase the current branch onto the cursored branch / ref (non-interactive) after confirmation.',
      kind: 'destructive',
      requiresConfirmation: true,
      // Per-invocation warning naming both branches, built in inkInput
      // from the cursored + current branch and carried as the pending
      // confirmation payload. Falls back to a static line if the payload
      // is somehow absent.
      warning: (state) => state.pendingConfirmationPayload
        || 'Rebase rewrites the current branch\'s history. This cannot be undone by Coco.',
      targets: 'single',
    },
    {
      id: 'delete-tag',
      key: 'T',
      label: 'Delete tag',
      description: 'Delete the selected tag after confirmation.',
      kind: 'destructive',
      requiresConfirmation: true,
      targets: 'single',
    },
    {
      id: 'drop-stash',
      key: 'X',
      label: 'Drop stash',
      description: 'Drop the selected or marked stashes after confirmation.',
      kind: 'destructive',
      requiresConfirmation: true,
      // #1361 — batch-capable: with x-marks or a v-range active on the
      // stash view, one X drops them all (each named in the confirm
      // panel; dropped in descending stash@{N} order under the hood).
      targets: 'multi',
    },
    {
      // Palette-only create variants (empty `key`): no global hotkey to
      // collide with `S` / `gZ`, reachable from `:`. Both stash a quick
      // WIP entry with the requested scope.
      id: 'stash-staged',
      key: '',
      label: 'Stash staged only',
      description: 'Stash just the staged (index) changes — `git stash push --staged`.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'stash-keep-index',
      key: '',
      label: 'Stash keeping index',
      description: 'Stash everything but leave the index intact for an immediate commit — `git stash push --keep-index`.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'remove-worktree',
      key: 'W',
      label: 'Remove worktree',
      description: 'Remove the selected linked worktree after confirmation.',
      kind: 'destructive',
      requiresConfirmation: true,
      targets: 'single',
    },
    {
      // Per-view-only — the inkInput handler scopes this to the
      // worktrees surface so the global `D` keystroke (delete-branch)
      // keeps working from elsewhere. The empty `key` keeps the
      // workflow palette-discoverable but does not register a global
      // hotkey that would collide with delete-branch.
      id: 'remove-worktree-and-branch',
      key: '',
      label: 'Remove worktree + delete branch',
      description: 'Remove the selected worktree and delete the branch it was tracking after confirmation.',
      kind: 'destructive',
      requiresConfirmation: true,
      targets: 'single',
    },
    {
      id: 'abort-operation',
      key: 'A',
      label: 'Abort operation',
      description: 'Abort the in-progress Git operation after confirmation.',
      kind: 'destructive',
      requiresConfirmation: true,
      targets: 'single',
    },
    // #783 — full PR action panel. All five entries are palette-only
    // (`key: ''`) — actual dispatch is per-view scoped in inkInput so
    // the keys stay free outside the pull-request view. Merge / close /
    // approve / request-changes route through the y-confirm path
    // because each is irreversible (or near-irreversible) once gh
    // publishes it; comment is a free-form prompt with no extra
    // confirmation since the body itself is the affirmative action.
    {
      id: 'merge-pr',
      key: '',
      label: 'Merge pull request',
      description: 'Merge the current branch\'s pull request (prompts for merge / squash / rebase, then confirms).',
      kind: 'destructive',
      requiresConfirmation: true,
      // OSS-2796 — the strategy choice rides along as the confirmation
      // payload; name it so the y-confirm says what's about to land.
      warning: (state) => `Merges with the "${state.pendingConfirmationPayload || 'merge'}" strategy — lands on the base branch immediately.`,
      targets: 'single',
    },
    {
      id: 'close-pr',
      key: '',
      label: 'Close pull request',
      description: 'Close the current pull request without merging.',
      kind: 'destructive',
      requiresConfirmation: true,
      targets: 'single',
    },
    {
      id: 'approve-pr',
      key: '',
      label: 'Approve pull request',
      description: 'Submit an approving review on the current pull request.',
      kind: 'normal',
      requiresConfirmation: true,
      targets: 'single',
    },
    {
      id: 'request-changes-pr',
      key: '',
      label: 'Request changes on pull request',
      description: 'Submit a change-request review (prompts for the review body, then confirms).',
      kind: 'normal',
      requiresConfirmation: true,
      targets: 'single',
    },
    {
      id: 'comment-pr',
      key: '',
      label: 'Comment on pull request',
      description: 'Add a comment to the current pull request (prompts for body).',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    // OSS-1615 — CI-checks surface. Re-run is non-destructive (it just
    // re-triggers CI) so it fires straight from the key; auto-merge
    // prompts for a strategy the same way `merge-pr` does since it
    // schedules a real merge once checks pass.
    {
      id: 'rerun-pr-checks',
      key: '',
      label: 'Re-run failed checks',
      description: 'Re-run the current pull request\'s failed CI checks.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'automerge-pr',
      key: '',
      label: 'Enable auto-merge',
      description: 'Merge the current pull request automatically once its checks pass (prompts for merge / squash / rebase).',
      kind: 'destructive',
      requiresConfirmation: true,
      targets: 'single',
    },
    {
      // #1933 — the draft→ready promotion, gated like `approve-pr` /
      // `triage-issue-reopen` since it rewrites publicly-visible forge
      // state even though it isn't destructive.
      id: 'ready-pr',
      key: '',
      label: 'Mark pull request ready for review',
      description: 'Promote the current branch\'s draft pull request to ready for review.',
      kind: 'normal',
      requiresConfirmation: true,
      targets: 'single',
    },
    {
      id: 'reopen-pr',
      key: '',
      label: 'Reopen pull request',
      description: 'Reopen the current branch\'s closed pull request.',
      kind: 'normal',
      requiresConfirmation: true,
      targets: 'single',
    },
    // #882 phase 5 — triage-view destructive verbs. Each routed
    // through the y-confirm path so single-keystroke `x` / `a` /
    // `R` / `m` never silently rewrites publicly-visible state.
    // The runner reads the cursored item from the filtered list
    // at confirm-time — the cursor can't move while the
    // confirmation overlay is up, so no stale-target risk.
    {
      id: 'triage-issue-close',
      key: '',
      label: 'Close issue',
      description: 'Close the cursored issue on the triage list view.',
      kind: 'destructive',
      requiresConfirmation: true,
      targets: 'single',
    },
    {
      id: 'triage-issue-reopen',
      key: '',
      label: 'Reopen issue',
      description: 'Reopen the cursored issue on the triage list view.',
      kind: 'normal',
      requiresConfirmation: true,
      targets: 'single',
    },
    {
      id: 'triage-pr-merge',
      key: '',
      label: 'Merge pull request (triage list)',
      description: 'Merge the cursored pull request on the triage list view (prompts for merge / squash / rebase, then confirms).',
      kind: 'destructive',
      requiresConfirmation: true,
      // OSS-2796 — same strategy-aware copy as merge-pr above.
      warning: (state) => `Merges with the "${state.pendingConfirmationPayload || 'merge'}" strategy — lands on the base branch immediately.`,
      targets: 'single',
    },
    {
      id: 'triage-pr-close',
      key: '',
      label: 'Close pull request (triage list)',
      description: 'Close the cursored pull request on the triage list view without merging.',
      kind: 'destructive',
      requiresConfirmation: true,
      targets: 'single',
    },
    {
      id: 'triage-pr-approve',
      key: '',
      label: 'Approve pull request (triage list)',
      description: 'Submit an approving review on the cursored pull request.',
      kind: 'normal',
      requiresConfirmation: true,
      targets: 'single',
    },
    {
      id: 'triage-pr-request-changes',
      key: '',
      label: 'Request changes on pull request (triage list)',
      description: 'Submit a change-request review on the cursored pull request (prompts for body, then confirms).',
      kind: 'normal',
      requiresConfirmation: true,
      targets: 'single',
    },
    {
      // OSS-1615 — CI-checks surface, triage-view siblings of
      // `rerun-pr-checks` / `automerge-pr`.
      id: 'triage-pr-rerun-checks',
      key: '',
      label: 'Re-run failed checks (triage list)',
      description: 'Re-run the cursored pull request\'s failed CI checks.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'triage-pr-automerge',
      key: '',
      label: 'Enable auto-merge (triage list)',
      description: 'Merge the cursored pull request automatically once its checks pass (prompts for merge / squash / rebase).',
      kind: 'destructive',
      requiresConfirmation: true,
      targets: 'single',
    },
    {
      // #1933 — triage counterpart of `ready-pr`.
      id: 'triage-pr-ready',
      key: '',
      label: 'Mark pull request ready for review (triage list)',
      description: 'Promote the cursored draft pull request to ready for review.',
      kind: 'normal',
      requiresConfirmation: true,
      targets: 'single',
    },
    {
      id: 'triage-pr-reopen',
      key: '',
      label: 'Reopen pull request (triage list)',
      description: 'Reopen the cursored closed pull request on the triage list view.',
      kind: 'normal',
      requiresConfirmation: true,
      targets: 'single',
    },
    {
      // #1363 — review-locally in one key. Scoped to the triage view in
      // inkInput (key `C` there; the view opted out of the global
      // create-PR allowlist so the key is free). Non-destructive: gh
      // refuses rather than clobbering a dirty worktree, and switching
      // back is one checkout — so no y-confirm, mirroring
      // `checkout-branch`. Empty key keeps it palette-discoverable
      // without registering a global hotkey.
      id: 'triage-pr-checkout',
      key: '',
      label: 'Check out pull request',
      description: 'gh pr checkout <n> — fetch the cursored pull request\'s branch and switch onto it.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      // Per-view-only: scoped to the history view in inkInput so `R`
      // doesn't fire elsewhere (it's also `R` for rename in branches
      // and delete-remote-tag in tags). Empty key keeps it
      // palette-discoverable without registering a global hotkey.
      id: 'revert-commit',
      key: '',
      label: 'Revert commit',
      description: 'Revert the cursored commit by adding an inverse commit on top of HEAD.',
      kind: 'destructive',
      requiresConfirmation: true,
      targets: 'single',
    },
    {
      // Per-view-only: scoped to the history view in inkInput. Triggers
      // a mode prompt (soft / mixed / hard) before the reset runs so
      // `Z` alone never silently rewrites history.
      id: 'reset-to-commit',
      key: '',
      label: 'Reset to commit',
      description: 'Move the current branch tip to the cursored commit (prompts for soft / mixed / hard).',
      kind: 'destructive',
      requiresConfirmation: true,
      // OSS-2796 — the mode choice (soft/mixed/hard) rides along as the
      // confirmation payload, so `h` gets its own words: `--hard`
      // discards uncommitted work that `g u` (which only restores HEAD)
      // can't bring back.
      warning: (state) => state.pendingConfirmationPayload === 'hard'
        ? 'git reset --hard — ALL uncommitted working-tree changes are discarded. g u restores HEAD, not your changes.'
        : `git reset --${state.pendingConfirmationPayload || 'mixed'} — moves the branch tip; your changes are kept.`,
      targets: 'single',
    },
    {
      // Per-view-only: scoped to the history view in inkInput (key `B`).
      // The prompt itself is the affirmative gate — the user has to
      // type a branch name before anything happens — so this skips the
      // y-confirm path. Empty key keeps it palette-discoverable; the
      // palette path can't synthesize a branch name and surfaces a
      // hint instead.
      //
      // Both `create-branch` (palette / `+` on branches view) and this
      // workflow now use `git branch <name>` without switching, then
      // dispatch a y/n checkout prompt (#1326). GitKraken's
      // "create branch here" semantic.
      id: 'create-branch-here',
      key: '',
      label: 'Create branch from commit',
      description: 'Create a branch pointed at the cursored commit (does not switch).',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      // Follow-up action after a successful create-branch or
      // create-branch-here (#1326). Reached only via the in-runner
      // setPendingConfirmation dispatch (not a direct hotkey); empty
      // `key` keeps it out of the palette to prevent accidental direct
      // invocation without a branch-name payload.
      // requiresConfirmation: false because this IS the
      // confirmation target — the y-confirm overlay is the gate.
      id: 'checkout-created-branch',
      key: '',
      label: 'Check out created branch',
      description: 'Switch to the branch you just created.',
      kind: 'normal',
      requiresConfirmation: false,
      // The payload IS the branch name (#1326) — render it so the user
      // sees what they're about to switch to. Falls back to a generic
      // line if the payload is somehow absent.
      warning: (state) => state.pendingConfirmationPayload
        ? `Branch '${state.pendingConfirmationPayload}' created — switch to it now?`
        : 'Branch created — switch to it now?',
      targets: 'single',
    },
    {
      // Per-view-only: scoped to the history view in inkInput via the
      // `gT` chord (bare `T` is taken by delete-tag on the tags view).
      // Same prompt-as-confirmation pattern as create-branch-here.
      // Lightweight tag — annotated tags remain available through the
      // existing `+` flow on the tags view.
      id: 'create-tag-here',
      key: '',
      label: 'Create tag at commit',
      description: 'Create a lightweight tag at the cursored commit.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      // Per-view-only: scoped to the history view in inkInput. `i`
      // (lowercase) is used instead of `I` so the existing `I`
      // ai-commit-summary workflow stays reachable on the history
      // view — `i` matches the `git rebase -i` flag mnemonic anyway.
      id: 'execute-rebase-plan',
      key: '',
      label: 'Run rebase plan',
      description: 'Execute the rebase plan built in the rebase view (rewrites history; conflicts route to the conflicts view).',
      kind: 'destructive',
      requiresConfirmation: true,
      targets: 'single',
    },
    {
      id: 'interactive-rebase',
      key: '',
      label: 'Interactive rebase (plan view)',
      description: 'Open the rebase plan view from the cursored commit to reorder, squash, fixup, drop, or reword (same as `i` on History).',
      kind: 'destructive',
      requiresConfirmation: true,
      targets: 'single',
    },
    {
      // #0.67 — reflog "time machine". Scoped to the reflog view in
      // inkInput (key `c`), which dispatches by id — the empty `key`
      // keeps this palette-discoverable without letting the end-of-
      // dispatch key fallback fire it from views that don't bind `c`
      // (branches, tags, stash, …), which would silently detach HEAD.
      // Reset-to-entry and branch-from-entry reuse the existing
      // `reset-to-commit` / `create-branch-here` workflows (a reflog
      // entry is just a commit by hash); only checkout is reflog-specific.
      // #1448 — bare keystroke that moves HEAD (detaches). Per the danger
      // doctrine, HEAD-moving bare-key ops confirm.
      id: 'checkout-reflog-entry',
      key: '',
      label: 'Checkout reflog entry',
      description: 'Check out the commit at the cursored reflog entry (detaches HEAD, after confirmation).',
      kind: 'destructive',
      requiresConfirmation: true,
      targets: 'single',
    },
    {
      // #1361 — global undo (lazygit's `z` safety blanket). Dispatched
      // ONLY by the dedicated `z` handler in inkInput.ts, gated on
      // `context.reflogUndoDescription` being set — empty `key` keeps
      // this out of the generic end-of-dispatch key fallback, which has
      // no such gate and would fire with no description payload.
      id: 'global-undo',
      key: '',
      label: 'Undo last operation',
      description: 'Inspect the reflog tip and undo the last git operation (checkout switches back; everything else resets --hard to the previous HEAD).',
      kind: 'destructive',
      requiresConfirmation: true,
      warning: (state) => state.pendingConfirmationPayload
        || 'Undo the last git operation using the reflog.',
      targets: 'single',
    },
    {
      // OSS-1606 — session-scoped undo stack, dispatched by the `gu`
      // chord (inkInput.ts). Distinct from `global-undo` above (the
      // reflog-powered single-shot `z` safety net for ANY operation):
      // this pops MULTIPLE recorded steps, but ONLY the ones the
      // workstation itself just performed with a known real inverse
      // (delete-branch, drop-stash, reset-to-commit, delete-tag — see
      // `capturedUndoEntries` in useWorkflowAction.ts). Restorative by
      // construction — recreate a ref / restore a stash / reset back to
      // a recorded sha — so no confirmation gate, same reasoning as
      // `undo-drop-stash` below.
      id: 'undo-last-action',
      key: '',
      label: 'Undo last action',
      description: 'Undo the most recent invertible destructive action from this session (branch delete, stash drop, reset, or tag delete).',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      // #0.71 — submodule maintenance actions. All three are scoped
      // per-view in inkInput (active only when activeView ===
      // 'submodules') so their single-letter keys (i / u / s) stay free
      // elsewhere. Empty `key` keeps them palette-discoverable. None are
      // destructive — init/update/sync can't lose committed work — so
      // they run immediately, no y-confirm.
      id: 'submodule-init',
      key: '',
      label: 'Submodule: init',
      description: 'Register the cursored submodule in .git/config from its .gitmodules entry.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'submodule-update',
      key: '',
      label: 'Submodule: update',
      description: 'Fetch and check out the cursored submodule at the pinned commit (init first if needed).',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'submodule-sync',
      key: '',
      label: 'Submodule: sync URL',
      description: 'Re-sync the cursored submodule’s remote URL from .gitmodules into config.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      // #0.71 — remote management. All four are scoped per-view in
      // inkInput (active only when activeView === 'remotes') so their
      // single-letter keys (a / e / x / p) stay free elsewhere. Empty
      // `key` keeps them palette-discoverable. add / set-url collect
      // input via a prompt (the prompt is the affirmative gate); remove
      // and prune are destructive (they drop refs) so they route through
      // the y-confirm path.
      id: 'remote-add',
      key: '',
      label: 'Remote: add',
      description: 'Add a new remote (prompts for `name url`).',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'remote-set-url',
      key: '',
      label: 'Remote: set URL',
      description: 'Repoint the cursored remote at a new URL (prompts for the URL).',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'remote-remove',
      key: '',
      label: 'Remote: remove',
      description: 'Remove the cursored remote and its tracking refs after confirmation.',
      kind: 'destructive',
      requiresConfirmation: true,
      targets: 'single',
    },
    {
      id: 'remote-prune',
      key: '',
      label: 'Remote: prune',
      description: 'Prune stale remote-tracking refs for the cursored remote after confirmation.',
      kind: 'destructive',
      requiresConfirmation: true,
      targets: 'single',
    },
    {
      // #784 — bisect workflow actions. All four are scoped per-view in
      // inkInput (active only when activeView === 'bisect') so the
      // single-letter keys stay free elsewhere. Empty `key` keeps them
      // palette-discoverable. Reset is the only destructive one — it
      // throws away the bisect state — so it routes through y-confirm;
      // good / bad / skip are recoverable via `git bisect log` and run
      // immediately.
      id: 'bisect-good',
      key: '',
      label: 'Bisect: mark good',
      description: 'Mark the current bisect candidate as good and advance to the next one.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'bisect-bad',
      key: '',
      label: 'Bisect: mark bad',
      description: 'Mark the current bisect candidate as bad and advance to the next one.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'bisect-skip',
      key: '',
      label: 'Bisect: skip candidate',
      description: 'Skip the current bisect candidate (e.g. it does not build) and advance.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'bisect-reset',
      key: '',
      label: 'Bisect: reset',
      description: 'End the bisect session and restore HEAD. Discards in-progress bisect state.',
      kind: 'destructive',
      requiresConfirmation: true,
      targets: 'single',
    },
    {
      // #879 item 5 — `git bisect run <cmd>` integration. Empty `key`
      // because the supported entry is the input prompt fired by `R`
      // on the active bisect view; palette execution wouldn't have a
      // command payload to pass. `kind: 'normal'` because the loop is
      // recoverable via `git bisect reset`. The prompt itself serves
      // as the implicit confirmation.
      id: 'bisect-run',
      key: '',
      label: 'Bisect: run command',
      description: 'Drive the bisect via `git bisect run sh -c <command>` — exit code marks good/bad/skip.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      // #879 item 4 — in-TUI bisect start wizard. Empty `key` keeps
      // the keybinding out of the global map; the supported entry
      // point is `s` on the bisect empty state, which fires the
      // wizard inline (two Enter taps on history). Marked as 'normal'
      // (not destructive) because `git bisect start` is recoverable
      // via `git bisect reset` and doesn't modify worktree content.
      id: 'bisect-start-from-history',
      key: '',
      label: 'Bisect: start from history selections',
      description: 'Run git bisect start with the bad/good commits picked from history (newline-separated payload).',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      // #1350 — amend staged changes into HEAD. Destructive: rewrites
      // the head commit (a pushed branch then needs force-with-lease,
      // which the P-push escalation offers). Bound to `a` on the
      // compose view (inkInput); palette everywhere via this entry.
      id: 'amend-head',
      key: '',
      label: 'Amend HEAD with staged changes',
      description: 'git commit --amend --no-edit — folds the staged changes into the head commit.',
      kind: 'destructive',
      requiresConfirmation: true,
      targets: 'single',
    },
    {
      // #1350 — reword the HEAD commit message. Palette-only entry
      // point; opens an input prompt seeded with the current subject,
      // so the prompt itself is the confirmation step.
      id: 'reword-head',
      key: '',
      label: 'Reword HEAD commit message',
      description: 'git commit --amend -m <message> — prompt seeded with the current subject.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      // Label honesty: despite the historical id, this action does NOT
      // read the selected commit — its confirm handler dispatches
      // `runAiCommitDraft`, which drafts a commit message from the
      // currently STAGED changes and lands it in the compose surface.
      // The id is load-bearing (confirm special-case in inkInput,
      // palette recents) so only the copy is corrected.
      id: 'ai-commit-summary',
      key: 'I',
      label: 'AI commit draft',
      description: 'Draft a commit message from the staged changes (opens compose), with token/cost awareness.',
      kind: 'ai',
      requiresConfirmation: true,
      estimatedTokens: 800,
      targets: 'single',
    },
    {
      // #2217 — palette-only: asks for a one-line symptom, then (id
      // `bisect-copilot`) proposes a run command and ranks suspect commits.
      id: 'bisect-copilot-start',
      key: '',
      label: 'AI: bisect copilot (suggest a run command and suspects)',
      description: 'On an active bisect with a good and a bad commit marked, ask for a one-line symptom, then propose a `bisect run` command (prefilled in the run prompt, never run for you) and rank suspect commits.',
      kind: 'ai',
      requiresConfirmation: true,
      estimatedTokens: 3000,
      targets: 'single',
    },
    {
      // Internal second step, reached only from the symptom prompt's submit
      // (the confirm overlay and token estimate already happened on
      // `bisect-copilot-start`). Kept in the registry so the runtime can
      // dispatch it by id.
      id: 'bisect-copilot',
      key: '',
      label: 'Run the bisect copilot',
      description: 'Internal step of the bisect copilot: sends the good..bad range, the symptom and package.json scripts to the model. Use "AI: bisect copilot" instead.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      // #2217 — palette-only: drafts a stash message from the pending
      // changes and opens the stash prompt seeded with it.
      id: 'suggest-stash-message',
      key: '',
      label: 'AI: suggest a stash message',
      description: 'Draft a stash message from your uncommitted changes and open the stash prompt with it filled in. Edit it, then enter to stash.',
      kind: 'ai',
      requiresConfirmation: true,
      estimatedTokens: 500,
      targets: 'single',
    },
    {
      // #2217 — palette-only: drafts a branch name for a new worktree, from
      // the cursored issue (issues view) and/or the pending changes, and
      // opens the add-worktree prompt seeded with it.
      id: 'suggest-worktree-branch',
      key: '',
      label: 'AI: suggest a branch name for a new worktree',
      description: 'Draft a branch name from the cursored issue (issues view) or your uncommitted changes and open the add-worktree prompt with it filled in. Edit it, then enter to add.',
      kind: 'ai',
      requiresConfirmation: true,
      estimatedTokens: 600,
      targets: 'single',
    },
    {
      // #2217 — palette-only: drafts a branch name from the uncommitted
      // changes and opens the new-branch prompt seeded with it. The prompt
      // is the confirmation; nothing is created until enter.
      id: 'suggest-branch-name',
      key: '',
      label: 'AI: suggest a name for a new branch',
      description: 'Draft a branch name from your uncommitted changes and open the new-branch prompt with it filled in. Edit it, then enter to create.',
      kind: 'ai',
      requiresConfirmation: true,
      estimatedTokens: 600,
      targets: 'single',
    },
    {
      // #2217 — palette-only: a plain-language account of the newest reflog
      // entries with a recommended undo target. Read-only and advisory.
      id: 'explain-reflog',
      key: '',
      label: 'AI: what did I just do? (explain the reflog)',
      description: 'Explain the last 10 reflog entries in plain language and recommend an undo target. Read-only; the undo flow is unchanged.',
      kind: 'ai',
      requiresConfirmation: true,
      estimatedTokens: 900,
      targets: 'single',
    },
    {
      // #2217 — palette-only: `m` marks the base, the cursor sits on the
      // branch to summarize, and this runs the recap on `base...branch`.
      id: 'summarize-compare-range',
      key: '',
      label: 'AI summary of branch vs marked base',
      description: 'With a base marked by `m`, summarize what the cursored branch adds over it (the same range a pull request shows). Read-only.',
      kind: 'ai',
      requiresConfirmation: true,
      estimatedTokens: 2500,
      targets: 'single',
    },
    {
      // #1369 — upgraded from the explain-only stub: proposes a
      // resolution per conflict region of the cursored file; each
      // proposal lands behind explicit y/e/n on the conflicts surface
      // and is never auto-applied. The id is load-bearing (confirm
      // special-case in inkInput, palette recents) so it keeps its
      // historical name.
      id: 'ai-conflict-help',
      key: 'M',
      label: 'AI conflict resolution',
      description: 'Propose per-region resolutions for the selected conflicted file (y/e/n per region).',
      kind: 'ai',
      requiresConfirmation: true,
      estimatedTokens: 1200,
      targets: 'single',
    },
    // ── #1447 registry backfill: workflow ids that existed only as ──
    // ── handler implementations without a declarative entry. ──────────
    // Each now has a record so `g?`, `?`, and `:` can discover them.
    {
      id: 'create-branch',
      key: '',
      label: 'Create branch',
      description: 'Create a new local branch from the current HEAD (prompts for name).',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'create-tag',
      key: '',
      label: 'Create tag',
      description: 'Create a lightweight tag at HEAD (prompts for name).',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'push-tag',
      key: '',
      label: 'Push tag to remote',
      description: 'Push the selected tag to origin.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'apply-stash',
      key: '',
      label: 'Apply stash',
      description: 'Apply the selected stash without removing it from the stash list.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'apply-stash-index',
      key: '',
      label: 'Apply stash (keep index)',
      description: 'Apply the selected stash, reinstating the original index state.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'pop-stash',
      key: '',
      label: 'Pop stash',
      description: 'Apply the selected stash and remove it from the stash list.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'undo-drop-stash',
      key: '',
      label: 'Undo stash drop',
      description: 'Recover the last dropped stash from this session (uses the remembered commit hash).',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'rename-stash',
      key: '',
      label: 'Rename stash',
      description: 'Change the message of the selected stash entry (prompts for new message).',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'stash-branch',
      key: '',
      label: 'Branch from stash',
      description: 'Create a new branch from the selected stash and drop the stash (prompts for branch name).',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'create-stash',
      key: '',
      label: 'Create stash',
      description: 'Stash all changes (tracked + untracked) with an optional message.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'rename-branch',
      key: '',
      label: 'Rename branch',
      description: 'Rename the selected branch (prompts for new name).',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'set-upstream',
      key: '',
      label: 'Set upstream',
      description: 'Set the tracking upstream for the selected branch (prompts for remote/branch ref).',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'add-to-gitignore',
      key: '',
      label: 'Add to .gitignore',
      description: 'Append a pattern to the repository .gitignore file.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'stage-all',
      key: '',
      label: 'Stage all',
      description: 'Stage all changes in the working tree (git add -A).',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'stage-pathspec',
      key: '',
      label: 'Stage pathspec',
      description: 'Stage files matching a pathspec (prompts for pattern).',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      // Conflicts view — per-file resolution verbs. Bound to U/u/a/o
      // imperatively in inkInput when the conflicts view is active.
      id: 'resolve-conflict-ours',
      key: '',
      label: 'Resolve: keep current branch',
      description: 'Resolve the selected conflict by keeping the current branch version (ours during merge, theirs during rebase).',
      // Overwrites the working-tree file, so a resolution made by hand
      // (`o` in the editor) is lost. `u` and `U` differ only by Shift.
      kind: 'destructive',
      requiresConfirmation: true,
      warning: (state) => `Replaces ${state.pendingConfirmationPayload || 'the file'} with your branch's version and stages it. Edits you made to it are lost.`,
      targets: 'single',
    },
    {
      id: 'resolve-conflict-theirs',
      key: '',
      label: 'Resolve: keep incoming',
      description: 'Resolve the selected conflict by keeping the incoming version (theirs during merge, ours during rebase).',
      kind: 'destructive',
      requiresConfirmation: true,
      warning: (state) => `Replaces ${state.pendingConfirmationPayload || 'the file'} with the incoming version and stages it. Edits you made to it are lost.`,
      targets: 'single',
    },
    {
      id: 'resolve-conflict-stage',
      key: '',
      label: 'Resolve: mark staged',
      description: 'Mark the selected conflict as resolved by staging the file as-is.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      // Raised by `resolve-conflict-stage` when the file still has
      // `<<<<<<<` / `>>>>>>>` lines; never bound to a key.
      id: 'resolve-conflict-stage-with-markers',
      key: '',
      label: 'Resolve: stage despite conflict markers',
      description: 'Stage a conflicted file that still contains conflict markers.',
      kind: 'destructive',
      requiresConfirmation: true,
      warning: (state) => `${state.pendingConfirmationPayload || 'This file'} still has conflict markers. Staging marks it resolved with the markers in it.`,
      targets: 'single',
    },
    {
      id: 'resolve-conflict-open-diff',
      key: '',
      label: 'Resolve: open diff',
      description: 'Open the diff view for the selected conflicted file to inspect markers.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'continue-operation',
      key: '',
      label: 'Continue operation',
      description: 'Continue the in-progress git operation (rebase --continue, merge --continue, etc.).',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      // Worktree-checkout conflict recovery — raised by the choice
      // prompt when a checkout is blocked by an existing worktree.
      id: 'conflict-remove-worktree-checkout',
      key: '',
      label: 'Remove worktree & checkout',
      description: 'Remove the conflicting worktree and retry the branch checkout.',
      kind: 'destructive',
      requiresConfirmation: true,
      targets: 'single',
    },
    {
      id: 'conflict-remove-worktree-branch',
      key: '',
      label: 'Remove worktree & delete branch',
      description: 'Remove the conflicting worktree and force-delete its tracking branch.',
      kind: 'destructive',
      requiresConfirmation: true,
      targets: 'single',
    },
    {
      // Dirty-worktree recovery — raised when a checkout is blocked
      // by uncommitted changes. Stashes everything, then retries.
      id: 'stash-and-checkout-branch',
      key: '',
      label: 'Stash & switch branch',
      description: 'Stash all changes (including untracked) and retry the branch checkout.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'stash-and-checkout-pr',
      key: '',
      label: 'Stash & checkout PR',
      description: 'Stash all changes (including untracked) and retry the PR checkout.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    // ── Triage-view non-destructive verbs (#882 phase 4). ──────────────
    // Comment / label / assign are additive — no confirmation needed.
    // Open is pure navigation (browser). All four are prompt-driven
    // (the prompt is the affirmative gate).
    {
      id: 'triage-issue-open',
      key: '',
      label: 'Open issue in browser',
      description: 'Open the cursored issue URL in the default browser.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'triage-issue-comment',
      key: '',
      label: 'Comment on issue',
      description: 'Add a comment to the cursored issue (prompts for body).',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'triage-issue-label',
      key: '',
      label: 'Label issue',
      description: 'Add a label to the cursored issue (prompts for label name).',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'triage-issue-assign',
      key: '',
      label: 'Assign issue',
      description: 'Assign the cursored issue to a user (prompts for login).',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'triage-pr-open',
      key: '',
      label: 'Open PR in browser',
      description: 'Open the cursored pull request URL in the default browser.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'triage-pr-comment',
      key: '',
      label: 'Comment on PR',
      description: 'Add a comment to the cursored pull request (prompts for body).',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'triage-pr-label',
      key: '',
      label: 'Label PR',
      description: 'Add a label to the cursored pull request (prompts for label name).',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      id: 'triage-pr-assign',
      key: '',
      label: 'Assign PR',
      description: 'Assign the cursored pull request to a user (prompts for login).',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    // #1451 — mutation confirmations unified into the registry. These
    // were previously a separate `pendingMutationConfirmation` system;
    // they now flow through the same `pendingConfirmationId` state and
    // renderer. The input handler resolves them via direct dispatch
    // (not `runWorkflowAction`) since they call sync runtime hooks.
    {
      id: 'revert-file',
      key: '',
      label: 'Revert selected file',
      description: 'Discard all unstaged changes in the selected file.',
      kind: 'destructive',
      requiresConfirmation: true,
      warning: 'This discards local changes and cannot be undone by Coco.',
      targets: 'single',
    },
    {
      id: 'revert-hunk',
      key: '',
      label: 'Revert selected hunk',
      description: 'Discard the selected hunk from the working tree.',
      kind: 'destructive',
      requiresConfirmation: true,
      warning: 'This discards local changes and cannot be undone by Coco.',
      targets: 'single',
    },
    {
      id: 'discard-lines',
      key: '',
      label: 'Discard the selected lines',
      description: 'Discard the visually-selected lines from the working tree.',
      kind: 'destructive',
      requiresConfirmation: true,
      warning: 'This discards local changes and cannot be undone by Coco.',
      targets: 'single',
    },
    {
      id: 'discard-draft',
      key: '',
      label: 'Quit and discard the in-progress commit draft',
      description: 'Exit the workstation, discarding unsaved compose content.',
      kind: 'destructive',
      requiresConfirmation: true,
      warning: 'You have an unsaved commit draft. Press y to discard it and quit.',
      targets: 'single',
    },
    {
      // The footer status row shows one line; this copies the whole text
      // of the last error (multi-line git stderr included). Handled in
      // the palette executor, not runWorkflowAction.
      id: 'copy-last-error',
      key: '',
      label: 'Copy last error',
      description: 'Copy the full text of the most recent error message to the clipboard.',
      kind: 'normal',
      requiresConfirmation: false,
      targets: 'single',
    },
    {
      // `r` in the changelog view. Re-runs the LLM with the cache
      // skipped, so it gets the same y-confirm as the other AI
      // workflows. Resolved in the confirm handler, not runWorkflowAction.
      id: 'regenerate-changelog',
      key: '',
      label: 'Regenerate changelog',
      description: 'Skip the cached changelog and run the model again.',
      kind: 'ai',
      requiresConfirmation: true,
      estimatedTokens: 2500,
      targets: 'single',
    },
    {
      id: 'discard-rebase-plan',
      key: '',
      label: 'Discard rebase plan',
      description: 'Leave the rebase view, discarding the edited rebase todo.',
      kind: 'destructive',
      requiresConfirmation: true,
      // OSS-2795 — the quit guard raises this same confirmation id when
      // Ctrl+C / q would quit out from under an edited rebase plan
      // (payload: 'quit'), so the copy needs to say "quit" rather than
      // "leave" in that case.
      warning: (state) => state.pendingConfirmationPayload === 'quit'
        ? 'You have an edited rebase plan. Press y to discard it and quit.'
        : 'You have an edited rebase plan. Press y to discard it and leave.',
      targets: 'single',
    },
    {
      id: 'quit-during-split-apply',
      key: '',
      label: 'Quit while a commit split is applying',
      description: 'Exit the workstation while a commit split is still being applied.',
      kind: 'destructive',
      requiresConfirmation: true,
      warning: 'A commit split is still applying. Press y to quit anyway.',
      targets: 'single',
    },
  ]
}

export function getLogInkWorkflowActionByKey(
  inputValue: string
): LogInkWorkflowAction | undefined {
  // Workflow actions with an empty `key` are palette-only — they
  // exist so the command palette can surface them but should never
  // match a raw keystroke. Without this guard, any unbound key
  // (left/right arrow, function keys) that arrives with an empty
  // inputValue would `find()` the first empty-key entry —
  // `cherry-pick-commit` — and pop its confirmation dialog.
  if (!inputValue) {
    return undefined
  }
  return getLogInkWorkflowActions().find((action) => action.key === inputValue)
}

export function getLogInkWorkflowActionById(
  id: string | undefined
): LogInkWorkflowAction | undefined {
  if (!id) {
    return undefined
  }

  return getLogInkWorkflowActions().find((action) => action.id === id)
}

/**
 * Pull request actions that exist in two scopes: the current branch's pull
 * request (the single-PR panel) and the cursored pull request on the triage
 * list. The key is the triage workflow, the value its current-branch twin.
 */
export const TRIAGE_PR_WORKFLOW_TWINS: Readonly<Record<string, string>> = {
  'triage-pr-merge': 'merge-pr',
  'triage-pr-close': 'close-pr',
  'triage-pr-approve': 'approve-pr',
  'triage-pr-request-changes': 'request-changes-pr',
  'triage-pr-rerun-checks': 'rerun-pr-checks',
  'triage-pr-automerge': 'automerge-pr',
  'triage-pr-ready': 'ready-pr',
  'triage-pr-reopen': 'reopen-pr',
  'triage-pr-comment': 'comment-pr',
}

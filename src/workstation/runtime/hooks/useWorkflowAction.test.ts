import type ReactTypes from 'react'
import type { GitLogRow } from '../../../git/logData'
import { createLogInkState, applyLogInkAction } from '../inkViewModel'
import { checkoutReflogEntry, performReflogUndo, planReflogUndo } from '../../../git/reflogActions'
import { checkoutBranch, checkoutBranchByName, deleteBranches, pullCurrentBranch, pullCurrentBranchRebase, pushBranch, pushCurrentBranch, mergeBranch, canFastForward, resetCurrentBranchToRef, isResetBackward } from '../../../git/branchActions'
import { cherryPickCommit, cherryPickRange, cherryPickCommits, autosquashRebase } from '../../../git/historyActions'
import { createStash, dropStashes, restoreStash } from '../../../git/stashActions'
import { addOrEditCommitNote } from '../../../git/notesActions'
import { continueOperation, findConflictMarkerLine, stageConflictResolved } from '../../../git/operationActions'
import { UNREQUESTED_CONFIRM_GUARD_MS, useWorkflowAction, type UseWorkflowActionDeps } from './useWorkflowAction'

/**
 * Regression coverage for the stale-target window: `runWorkflowAction` is
 * memoized once (`useCallback` with an empty dep array) and must read every
 * render-scoped input through the `depsRef` snapshot at CALL time. The
 * previous design enumerated state fields in the dep array and undercounted
 * (no `selectedReflogIndex`, `selectedIndex`, triage indices, `activeView`),
 * so cursor movement did not regenerate the callback and destructive actions
 * ran against the previously-cursored item.
 */

jest.mock('../../../git/reflogActions', () => ({
  checkoutReflogEntry: jest.fn().mockResolvedValue({ ok: true, message: 'checked out' }),
  planReflogUndo: jest.fn(),
  performReflogUndo: jest.fn().mockResolvedValue({ ok: true, message: 'undone' }),
}))

jest.mock('../../../git/branchActions', () => {
  const actual = jest.requireActual('../../../git/branchActions')
  return {
    ...actual,
    pushBranch: jest.fn(),
    pushCurrentBranch: jest.fn(),
    pullCurrentBranch: jest.fn(),
    pullCurrentBranchRebase: jest.fn(),
    checkoutBranch: jest.fn(),
    checkoutBranchByName: jest.fn(),
    deleteBranches: jest.fn(),
    mergeBranch: jest.fn(),
    canFastForward: jest.fn(),
    resetCurrentBranchToRef: jest.fn(),
    isResetBackward: jest.fn(),
  }
})

jest.mock('../../../git/historyActions', () => {
  const actual = jest.requireActual('../../../git/historyActions')
  return {
    ...actual,
    cherryPickCommit: jest.fn(),
    cherryPickRange: jest.fn(),
    cherryPickCommits: jest.fn(),
    autosquashRebase: jest.fn(),
  }
})

jest.mock('../../../git/stashActions', () => {
  const actual = jest.requireActual('../../../git/stashActions')
  return {
    ...actual,
    createStash: jest.fn(),
    dropStashes: jest.fn(),
    restoreStash: jest.fn(),
  }
})

jest.mock('../../../git/operationActions', () => {
  const actual = jest.requireActual('../../../git/operationActions')
  return {
    ...actual,
    continueOperation: jest.fn(),
    findConflictMarkerLine: jest.fn(),
    stageConflictResolved: jest.fn(),
  }
})

jest.mock('../../../git/notesActions', () => ({
  addOrEditCommitNote: jest.fn(),
}))

const checkoutReflogEntryMock = checkoutReflogEntry as jest.MockedFunction<
  typeof checkoutReflogEntry
>
const planReflogUndoMock = planReflogUndo as jest.MockedFunction<typeof planReflogUndo>
const performReflogUndoMock = performReflogUndo as jest.MockedFunction<typeof performReflogUndo>

/**
 * Minimal React stand-in with real `useRef` persistence across renders and
 * `useCallback` that — like React with an unchanged dep array — keeps
 * returning the instance created on the first render.
 */
function createHookHarness() {
  const refSlots: Array<{ current: unknown }> = []
  let refCursor = 0
  // One slot per `useCallback` call site, in call order, like React: a
  // hook that creates several callbacks must not get the first one back
  // for all of them.
  const callbackSlots: Array<(...args: unknown[]) => unknown> = []
  let callbackCursor = 0
  const React = {
    useRef: <T,>(initial: T) => {
      if (refCursor >= refSlots.length) {
        refSlots.push({ current: initial })
      }
      return refSlots[refCursor++] as { current: T }
    },
    useCallback: <T,>(fn: T): T => {
      if (callbackCursor >= callbackSlots.length) {
        callbackSlots.push(fn as (...args: unknown[]) => unknown)
      }
      return callbackSlots[callbackCursor++] as T
    },
  } as unknown as typeof ReactTypes
  return { React, beginRender: () => { refCursor = 0; callbackCursor = 0 } }
}

function createDeps(over: Partial<UseWorkflowActionDeps>): UseWorkflowActionDeps {
  return {
    git: {} as UseWorkflowActionDeps['git'],
    context: {} as UseWorkflowActionDeps['context'],
    state: createLogInkState([]),
    dispatch: jest.fn(),
    refreshContext: jest.fn().mockResolvedValue(undefined),
    refreshHistoryRows: jest.fn().mockResolvedValue(undefined),
    refreshWorktreeContext: jest.fn().mockResolvedValue(undefined),
    runtimes: [{}] as unknown as UseWorkflowActionDeps['runtimes'],
    setContext: jest.fn(),
    setContextStatus: jest.fn(),
    forge: {} as UseWorkflowActionDeps['forge'],
    forgeProvider: undefined,
    filteredReflogList: [],
    ...over,
  }
}

const reflogEntry = (hash: string) =>
  ({
    hash,
    shortHash: hash.slice(0, 7),
    selector: `HEAD@{${hash}}`,
    message: hash,
    relativeDate: 'now',
    subject: hash,
  }) as unknown as UseWorkflowActionDeps['filteredReflogList'][number]

describe('runWorkflowAction reads the live render snapshot, not the mount-time closure', () => {
  it('targets the reflog entry cursored at call time after re-renders that only move the cursor', async () => {
    const harness = createHookHarness()
    const entries = [reflogEntry('aaaaaaaaaaaa'), reflogEntry('bbbbbbbbbbbb')]

    // First render: cursor on entry 0.
    harness.beginRender()
    const first = useWorkflowAction(harness.React, createDeps({
      filteredReflogList: entries,
      state: { ...createLogInkState([]), selectedReflogIndex: 0 },
    }))

    // Cursor moves to entry 1 — in the old design no dep changed, so the
    // memoized callback kept the first render's snapshot.
    harness.beginRender()
    const second = useWorkflowAction(harness.React, createDeps({
      filteredReflogList: entries,
      state: { ...createLogInkState([]), selectedReflogIndex: 1 },
    }))

    // Memoization holds (identity-stable callback across renders)…
    expect(second.runWorkflowAction).toBe(first.runWorkflowAction)

    // …but execution resolves the CURRENT cursor.
    await first.runWorkflowAction('checkout-reflog-entry')
    expect(checkoutReflogEntryMock).toHaveBeenCalledTimes(1)
    expect(checkoutReflogEntryMock).toHaveBeenCalledWith(expect.anything(), entries[1])
  })
})

describe('checkout-reflog-entry pins its target', () => {
  it('checks out the confirmed hash even after a refresh shifted the reflog indices', async () => {
    checkoutReflogEntryMock.mockClear()
    const harness = createHookHarness()
    // Confirmed on bbbb at index 1; a new operation then prepended cccc,
    // so index 1 is now aaaa.
    const refreshed = [reflogEntry('cccccccccccc'), reflogEntry('aaaaaaaaaaaa'), reflogEntry('bbbbbbbbbbbb')]
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      filteredReflogList: refreshed,
      state: { ...createLogInkState([]), selectedReflogIndex: 1 },
    }))

    await runWorkflowAction('checkout-reflog-entry', 'bbbbbbbbbbbb')
    expect(checkoutReflogEntryMock).toHaveBeenCalledWith(expect.anything(), refreshed[2])
  })
})

describe('global-undo (#1361)', () => {
  beforeEach(() => {
    planReflogUndoMock.mockReset()
    performReflogUndoMock.mockReset().mockResolvedValue({ ok: true, message: 'undone' })
  })

  it('re-derives the plan from the raw reflog and performs it', async () => {
    const harness = createHookHarness()
    const entries = [reflogEntry('aaaaaaaaaaaa')]
    const plan = { description: 'x', commandPreview: 'git reset --hard HEAD@{1}', kind: 'reset' as const }
    planReflogUndoMock.mockReturnValue(plan)

    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      context: { reflog: { entries } } as UseWorkflowActionDeps['context'],
    }))

    await runWorkflowAction('global-undo')
    expect(planReflogUndoMock).toHaveBeenCalledWith(entries)
    expect(performReflogUndoMock).toHaveBeenCalledWith(expect.anything(), plan)
  })

  it('fails cleanly when there is no reflog entry to undo', async () => {
    const harness = createHookHarness()
    planReflogUndoMock.mockReturnValue(undefined)

    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      context: { reflog: { entries: [] } } as unknown as UseWorkflowActionDeps['context'],
    }))

    await runWorkflowAction('global-undo')
    expect(performReflogUndoMock).not.toHaveBeenCalled()
  })
})

const pushBranchMock = pushBranch as jest.MockedFunction<typeof pushBranch>
const pullCurrentBranchMock = pullCurrentBranch as jest.MockedFunction<typeof pullCurrentBranch>

const localBranch = {
  type: 'local',
  name: 'refs/heads/main',
  shortName: 'main',
  hash: 'abc',
  current: true,
  upstream: 'origin/main',
  remote: 'origin',
  date: '2026-05-01',
  subject: 'feat',
  ahead: 1,
  behind: 1,
} as never

describe('push/pull failure recovery (#1356)', () => {
  it('offers a with-lease force confirm when a push is rejected non-fast-forward', async () => {
    pushBranchMock.mockResolvedValue({
      ok: false,
      message: "error: failed to push some refs to 'origin'",
      details: ['! [rejected] main -> main (non-fast-forward)'],
    })
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      context: { branches: { localBranches: [localBranch], currentBranch: 'main' } } as never,
    }))

    const before = Date.now()
    await runWorkflowAction('push-selected-branch')
    expect(dispatch).toHaveBeenCalledWith({
      type: 'setPendingConfirmation',
      value: 'force-push-selected-branch',
      armedAt: expect.any(Number),
    })
    // The offer appears on its own, so it ignores `y` for a moment.
    const call = dispatch.mock.calls.find(([a]) => a.value === 'force-push-selected-branch')![0]
    expect(call.armedAt).toBeGreaterThanOrEqual(before + UNREQUESTED_CONFIRM_GUARD_MS)
  })

  it('offers the rebase/merge choice when a current-branch pull diverges', async () => {
    pullCurrentBranchMock.mockResolvedValue({
      ok: false,
      message: 'fatal: Not possible to fast-forward, aborting.',
    })
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({ dispatch }))

    await runWorkflowAction('pull-current-branch')
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setPendingChoice',
      value: expect.objectContaining({
        id: 'diverged-pull-recovery',
        options: [
          expect.objectContaining({ key: 'r', workflowId: 'pull-rebase-current' }),
          expect.objectContaining({ key: 'm', workflowId: 'pull-merge-current' }),
        ],
      }),
    }))
  })

  it('does NOT offer the pull choice for a non-current fetch-refspec rejection', async () => {
    pushBranchMock.mockReset()
    pullCurrentBranchMock.mockReset()
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      context: { branches: { localBranches: [localBranch], currentBranch: 'other' } } as never,
    }))
    // pull-selected-branch on a NON-current branch goes through the
    // fetch refspec path (real implementation), which we let fail via
    // the unmocked fetch — instead simulate by checking the predicate
    // boundary: a rejection message without the ff-only phrasing must
    // not raise the choice. Use the mocked pullCurrentBranch for the
    // current-branch delegation with a refspec-style message.
    pullCurrentBranchMock.mockResolvedValue({
      ok: false,
      message: '! [rejected] main -> main (non-fast-forward)',
    })
    await runWorkflowAction('pull-current-branch')
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'setPendingChoice' }))
  })
})

describe('overlapping invocations do not clear each other\'s loaders (#1385)', () => {
  it('an earlier-finishing remote op leaves a later op\'s loader in place', async () => {
    // A = pull (starts first, finishes first), B = push (starts while A
    // is in flight, finishes last). Before the ownership guard, A's
    // finally unconditionally dispatched `setRemoteOp undefined` and
    // killed B's loader while B's git call was still running.
    let resolvePull: (value: { ok: boolean; message: string }) => void = () => undefined
    pullCurrentBranchMock.mockReset()
    pullCurrentBranchMock.mockImplementation(
      () => new Promise((resolve) => { resolvePull = resolve })
    )
    let resolvePush: (value: { ok: boolean; message: string }) => void = () => undefined
    pushBranchMock.mockReset()
    pushBranchMock.mockImplementation(
      () => new Promise((resolve) => { resolvePush = resolve })
    )

    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      context: { branches: { localBranches: [localBranch], currentBranch: 'main' } } as never,
    }))

    const remoteOpClears = () =>
      dispatch.mock.calls.filter(
        ([action]) => action.type === 'setRemoteOp' && action.value === undefined
      )

    // A starts: pull loader installed, handler pending.
    const pullRun = runWorkflowAction('pull-current-branch')
    // B starts mid-A: push loader replaces the pull loader.
    const pushRun = runWorkflowAction('push-selected-branch')
    expect(dispatch).toHaveBeenCalledWith({
      type: 'setRemoteOp',
      value: expect.objectContaining({ kind: 'push' }),
    })

    // A finishes while B is still in flight — its finally must NOT
    // clear the loader B installed.
    resolvePull({ ok: true, message: 'Pulled main from origin' })
    await pullRun
    expect(remoteOpClears()).toHaveLength(0)

    // B finishes — as the latest claim it clears the loader exactly once.
    resolvePush({ ok: true, message: 'Pushed main to origin' })
    await pushRun
    expect(remoteOpClears()).toHaveLength(1)
  })

  it('a solo invocation still clears its own loader (no overlap)', async () => {
    pullCurrentBranchMock.mockReset()
    pullCurrentBranchMock.mockResolvedValue({ ok: true, message: 'Pulled main from origin' })
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({ dispatch }))

    await runWorkflowAction('pull-current-branch')
    expect(dispatch).toHaveBeenCalledWith({ type: 'setRemoteOp', value: undefined })
  })
})

describe('result status carries the outcome kind (#1349)', () => {
  it('a failing handler dispatches statusKind error', async () => {
    pullCurrentBranchMock.mockResolvedValue({
      ok: false,
      message: 'fatal: could not read from remote repository',
    })
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({ dispatch }))

    await runWorkflowAction('pull-current-branch')
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setStatus',
      value: 'fatal: could not read from remote repository',
      kind: 'error',
    }))
  })

  it('a succeeding handler dispatches statusKind success', async () => {
    pullCurrentBranchMock.mockResolvedValue({ ok: true, message: 'Pulled main from origin' })
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({ dispatch }))

    await runWorkflowAction('pull-current-branch')
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setStatus',
      value: 'Pulled main from origin',
      kind: 'success',
    }))
  })
})

const checkoutBranchMock = checkoutBranch as jest.MockedFunction<typeof checkoutBranch>
const checkoutBranchByNameMock = checkoutBranchByName as jest.MockedFunction<typeof checkoutBranchByName>
const cherryPickCommitMock = cherryPickCommit as jest.MockedFunction<typeof cherryPickCommit>
const cherryPickRangeMock = cherryPickRange as jest.MockedFunction<typeof cherryPickRange>
const cherryPickCommitsMock = cherryPickCommits as jest.MockedFunction<typeof cherryPickCommits>
const createStashMock = createStash as jest.MockedFunction<typeof createStash>
const pullCurrentBranchRebaseMock = pullCurrentBranchRebase as jest.MockedFunction<typeof pullCurrentBranchRebase>
const autosquashRebaseMock = autosquashRebase as jest.MockedFunction<typeof autosquashRebase>
const continueOperationMock = continueOperation as jest.MockedFunction<typeof continueOperation>

// A NON-current local branch so the checkout-branch handler actually
// calls git instead of short-circuiting on "Already on <branch>".
const otherBranch = {
  type: 'local',
  name: 'refs/heads/feature/other',
  shortName: 'feature/other',
  hash: 'def',
  current: false,
  upstream: undefined,
  remote: undefined,
  date: '2026-05-01',
  subject: 'feat',
  ahead: 0,
  behind: 0,
} as never

describe('dirty-checkout recovery (#1360)', () => {
  beforeEach(() => {
    checkoutBranchMock.mockReset()
    checkoutBranchByNameMock.mockReset()
    createStashMock.mockReset()
  })

  it('offers stash & switch when the checkout is refused for uncommitted changes', async () => {
    checkoutBranchMock.mockResolvedValue({
      ok: false,
      message: 'error: Your local changes to the following files would be overwritten by checkout:\n\tsrc/app.ts\nPlease commit your changes or stash them before you switch branches.\nAborting',
    })
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      context: { branches: { localBranches: [otherBranch], currentBranch: 'main' } } as never,
    }))

    await runWorkflowAction('checkout-branch')
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setPendingChoice',
      value: expect.objectContaining({
        id: 'dirty-checkout-recovery',
        options: [
          expect.objectContaining({
            key: 's',
            workflowId: 'stash-and-checkout-branch',
            payload: 'feature/other',
          }),
        ],
      }),
    }))
  })

  it('does NOT offer it for unrelated checkout failures', async () => {
    checkoutBranchMock.mockResolvedValue({
      ok: false,
      message: "error: pathspec 'feature/other' did not match any file(s) known to git",
    })
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      context: { branches: { localBranches: [otherBranch], currentBranch: 'main' } } as never,
    }))

    await runWorkflowAction('checkout-branch')
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'setPendingChoice' }))
  })

  it('stash-and-checkout-branch stashes first, then switches, and hints at gz', async () => {
    createStashMock.mockResolvedValue({ ok: true, message: 'Created stash: WIP before switching to feature/other' })
    checkoutBranchByNameMock.mockResolvedValue({ ok: true, message: 'Checked out feature/other' })
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({ dispatch }))

    await runWorkflowAction('stash-and-checkout-branch', 'feature/other')
    expect(createStashMock).toHaveBeenCalledWith(expect.anything(), 'WIP before switching to feature/other')
    expect(checkoutBranchByNameMock).toHaveBeenCalledWith(expect.anything(), 'feature/other')
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setStatus',
      value: expect.stringContaining('(gz)'),
      kind: 'success',
    }))
    // HEAD moved — the branch cursor snaps home like every checkout path.
    expect(dispatch).toHaveBeenCalledWith({ type: 'resetBranchSelection' })
  })

  it('a failed stash aborts before the switch is attempted', async () => {
    createStashMock.mockResolvedValue({ ok: false, message: 'fatal: unable to write new index file' })
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({ dispatch }))

    await runWorkflowAction('stash-and-checkout-branch', 'feature/other')
    expect(checkoutBranchByNameMock).not.toHaveBeenCalled()
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setStatus',
      kind: 'error',
    }))
  })
})

const commitRow: GitLogRow = {
  type: 'commit',
  graph: '*',
  shortHash: 'abc1234',
  hash: 'abc123456789',
  parents: ['def567890123'],
  date: '2026-04-29',
  author: 'Coco Test',
  refs: [],
  message: 'feat: add thing',
}

describe('operation conflict recovery (#1360)', () => {
  beforeEach(() => {
    cherryPickCommitMock.mockReset()
    pullCurrentBranchMock.mockReset()
  })

  it('a conflicted cherry-pick raises the conflicts/abort choice and keeps the error on dismissal', async () => {
    cherryPickCommitMock.mockResolvedValue({
      ok: false,
      message: 'error: could not apply abc1234... feat: add thing',
      details: ['CONFLICT (content): Merge conflict in src/app.ts'],
    })
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      state: createLogInkState([commitRow]),
    }))

    await runWorkflowAction('cherry-pick-commit')
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setPendingChoice',
      value: expect.objectContaining({
        id: 'operation-conflict-recovery',
        title: 'Cherry-pick stopped on conflicts',
        // Declining the recovery must leave git's raw error visible.
        keepStatusOnDismiss: true,
        options: [
          expect.objectContaining({ key: 'x', intent: 'open-conflicts' }),
          expect.objectContaining({ key: 'a', workflowId: 'abort-operation', destructive: true }),
        ],
      }),
    }))
    // The raw error still landed on the status line first.
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setStatus',
      value: 'error: could not apply abc1234... feat: add thing',
      kind: 'error',
    }))
  })

  it('detects conflicts when only the details lines carry the CONFLICT marker', async () => {
    cherryPickCommitMock.mockResolvedValue({
      ok: false,
      message: 'Auto-merging src/app.ts',
      details: ['CONFLICT (content): Merge conflict in src/app.ts'],
    })
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      state: createLogInkState([commitRow]),
    }))

    await runWorkflowAction('cherry-pick-commit')
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setPendingChoice',
      value: expect.objectContaining({ id: 'operation-conflict-recovery' }),
    }))
  })

  it('does NOT raise the choice for non-conflict cherry-pick failures', async () => {
    cherryPickCommitMock.mockResolvedValue({
      ok: false,
      message: "fatal: bad revision 'abc123456789'",
    })
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      state: createLogInkState([commitRow]),
    }))

    await runWorkflowAction('cherry-pick-commit')
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'setPendingChoice' }))
  })

  it('a conflicted pull --rebase raises the same recovery choice', async () => {
    pullCurrentBranchRebaseMock.mockResolvedValue({
      ok: false,
      message: 'CONFLICT (content): Merge conflict in src/app.ts\nerror: could not apply abc1234... feat',
    })
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({ dispatch }))

    await runWorkflowAction('pull-rebase-current')
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setPendingChoice',
      value: expect.objectContaining({
        id: 'operation-conflict-recovery',
        title: 'Pull stopped on conflicts',
      }),
    }))
  })
})

// #1670 — a v-range span that isn't a real, contiguous ancestor chain
// must cherry-pick the explicit hash list instead of `oldest^..newest`
// range syntax, and a filtered display must never resolve a range at all.
describe('cherry-pick-commit range handling (#1670)', () => {
  const rangeRow = (hash: string, parents: string[]): GitLogRow => ({
    type: 'commit',
    graph: '*',
    shortHash: hash,
    hash,
    parents,
    date: '2026-05-01',
    author: 'Coco',
    refs: [],
    message: `commit ${hash}`,
  })

  beforeEach(() => {
    cherryPickCommitMock.mockReset()
    cherryPickRangeMock.mockReset()
    cherryPickCommitsMock.mockReset()
  })

  it('uses cherryPickRange for a contiguous span', async () => {
    const rows = [
      rangeRow('c0', ['c1']),
      rangeRow('c1', ['c2']),
      rangeRow('c2', ['c3']),
      rangeRow('c3', []),
    ]
    let state = createLogInkState(rows)
    state = applyLogInkAction(state, { type: 'setRangeAnchor', view: 'history', id: 'c2' })
    state = { ...state, selectedIndex: 0 }
    cherryPickRangeMock.mockResolvedValue({ ok: true, message: 'Cherry-picked c2..c0' })

    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({ state }))

    await runWorkflowAction('cherry-pick-commit')
    expect(cherryPickRangeMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ hash: 'c2' }),
      expect.objectContaining({ hash: 'c0' }),
    )
    expect(cherryPickCommitsMock).not.toHaveBeenCalled()
  })

  it('uses the explicit hash list for a non-contiguous span (interleaved branches)', async () => {
    const rows = [
      rangeRow('c0', ['other']),
      rangeRow('c1', ['c2']),
      rangeRow('c2', []),
    ]
    let state = createLogInkState(rows)
    state = applyLogInkAction(state, { type: 'setRangeAnchor', view: 'history', id: 'c2' })
    state = { ...state, selectedIndex: 0 }
    cherryPickCommitsMock.mockResolvedValue({ ok: true, message: 'Cherry-picked 3 commits' })

    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({ state }))

    await runWorkflowAction('cherry-pick-commit')
    expect(cherryPickCommitsMock).toHaveBeenCalledWith(
      expect.anything(),
      [
        expect.objectContaining({ hash: 'c2' }),
        expect.objectContaining({ hash: 'c1' }),
        expect.objectContaining({ hash: 'c0' }),
      ],
    )
    expect(cherryPickRangeMock).not.toHaveBeenCalled()
  })

  it('falls back to the single cursored commit when a filter is active', async () => {
    const rows = [
      rangeRow('c0', ['c1']),
      rangeRow('c1', ['c2']),
      rangeRow('c2', []),
    ]
    let state = createLogInkState(rows)
    state = applyLogInkAction(state, { type: 'setRangeAnchor', view: 'history', id: 'c2' })
    state = { ...state, selectedIndex: 0, filter: 'fix' }
    cherryPickCommitMock.mockResolvedValue({ ok: true, message: 'Cherry-picked c0' })

    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({ state }))

    await runWorkflowAction('cherry-pick-commit')
    expect(cherryPickCommitMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ hash: 'c0' }),
    )
    expect(cherryPickRangeMock).not.toHaveBeenCalled()
    expect(cherryPickCommitsMock).not.toHaveBeenCalled()
  })
})

const addOrEditCommitNoteMock = addOrEditCommitNote as jest.MockedFunction<typeof addOrEditCommitNote>

describe('edit-commit-note (#OSS-2057)', () => {
  const noteRow: GitLogRow = {
    type: 'commit',
    graph: '*',
    shortHash: 'n0',
    hash: 'n0',
    parents: [],
    date: '2026-05-01',
    author: 'Coco',
    refs: [],
    message: 'commit n0',
  }

  beforeEach(() => {
    addOrEditCommitNoteMock.mockReset()
  })

  it('guards when no commit is selected', async () => {
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      state: createLogInkState([]),
    }))

    await runWorkflowAction('edit-commit-note', 'a note')
    expect(addOrEditCommitNoteMock).not.toHaveBeenCalled()
  })

  it('rejects an empty note body without calling addOrEditCommitNote', async () => {
    const state = { ...createLogInkState([noteRow]), selectedIndex: 0 }
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({ state }))

    await runWorkflowAction('edit-commit-note', '   ')
    expect(addOrEditCommitNoteMock).not.toHaveBeenCalled()
  })

  it('writes the note and caches it in commitNoteByHash on success', async () => {
    addOrEditCommitNoteMock.mockResolvedValue({ ok: true, message: 'Saved note on n0' })
    const state = { ...createLogInkState([noteRow]), selectedIndex: 0 }
    const setContext = jest.fn()
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({ state, setContext }))

    await runWorkflowAction('edit-commit-note', '  fixed the regression  ')
    expect(addOrEditCommitNoteMock).toHaveBeenCalledWith(expect.anything(), 'n0', 'fixed the regression')
    expect(setContext).toHaveBeenCalledTimes(1)
    const updater = setContext.mock.calls[0][0]
    expect(updater({}).commitNoteByHash.get('n0')).toBe('fixed the regression')
  })

  it('does not touch the context cache when the write fails', async () => {
    addOrEditCommitNoteMock.mockResolvedValue({ ok: false, message: 'fatal: unable to write note object' })
    const state = { ...createLogInkState([noteRow]), selectedIndex: 0 }
    const setContext = jest.fn()
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({ state, setContext }))

    await runWorkflowAction('edit-commit-note', 'note body')
    expect(addOrEditCommitNoteMock).toHaveBeenCalled()
    expect(setContext).not.toHaveBeenCalled()
  })
})

const pullRequestItem = (number: number) =>
  ({
    number,
    title: `PR #${number}`,
    author: 'octocat',
    headRefName: `feature/pr-${number}`,
    baseRefName: 'main',
    labels: [],
    assignees: [],
  }) as never

describe('dirty-checkout recovery — sibling paths (#1430)', () => {
  beforeEach(() => {
    checkoutBranchByNameMock.mockReset()
    createStashMock.mockReset()
  })

  it('checkout-created-branch on a dirty tree offers stash & switch keyed to the payload branch name', async () => {
    checkoutBranchByNameMock.mockResolvedValue({
      ok: false,
      message: 'error: Your local changes to the following files would be overwritten by checkout:\n\tsrc/app.ts\nPlease commit your changes or stash them before you switch branches.\nAborting',
    })
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    // No branch/PR context at all — `resolvePendingItemAction` has no case
    // for `checkout-created-branch`, so `pendingItemAction` is `undefined`
    // here. The branch name must come from `payload`, not that lookup.
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({ dispatch }))

    await runWorkflowAction('checkout-created-branch', 'feature/new-thing')
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setPendingChoice',
      value: expect.objectContaining({
        id: 'dirty-checkout-recovery',
        title: "Uncommitted changes block switching to 'feature/new-thing'",
        options: [
          expect.objectContaining({
            key: 's',
            workflowId: 'stash-and-checkout-branch',
            payload: 'feature/new-thing',
          }),
        ],
      }),
    }))
  })

  it('triage-pr-checkout on a dirty tree offers stash & switch keyed to the PR number from payload', async () => {
    const forge = { checkoutPullRequestByNumber: jest.fn().mockResolvedValue({
      ok: false,
      message: 'error: Your local changes to the following files would be overwritten by checkout:\n\tsrc/app.ts\nPlease commit your changes or stash them before you switch branches.\nAborting',
    }) } as never
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({ dispatch, forge }))

    // The PR-diff `C` path carries the viewed PR's number as payload.
    await runWorkflowAction('triage-pr-checkout', '962')
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setPendingChoice',
      value: expect.objectContaining({
        id: 'dirty-checkout-recovery',
        title: 'Uncommitted changes block checking out PR #962',
        options: [
          expect.objectContaining({
            key: 's',
            workflowId: 'stash-and-checkout-pr',
            payload: '962',
          }),
        ],
      }),
    }))
  })

  it('triage-pr-checkout on a dirty tree keys off the cursored row when no payload is given', async () => {
    const forge = { checkoutPullRequestByNumber: jest.fn().mockResolvedValue({
      ok: false,
      message: 'error: Your local changes to the following files would be overwritten by checkout:\n\tsrc/app.ts\nPlease commit your changes or stash them before you switch branches.\nAborting',
    }) } as never
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      forge,
      context: { pullRequestList: { pullRequests: [pullRequestItem(7)] } } as never,
    }))

    await runWorkflowAction('triage-pr-checkout')
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setPendingChoice',
      value: expect.objectContaining({
        id: 'dirty-checkout-recovery',
        title: 'Uncommitted changes block checking out PR #7',
        options: [
          expect.objectContaining({
            key: 's',
            workflowId: 'stash-and-checkout-pr',
            payload: '7',
          }),
        ],
      }),
    }))
  })

  it('stash-and-checkout-pr stashes first, then checks out the PR, and hints at gz', async () => {
    createStashMock.mockResolvedValue({ ok: true, message: 'Created stash: WIP before checking out PR #962' })
    const checkoutPullRequestByNumber = jest.fn().mockResolvedValue({ ok: true, message: 'Checked out PR #962' })
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      forge: { checkoutPullRequestByNumber } as never,
    }))

    await runWorkflowAction('stash-and-checkout-pr', '962')
    expect(createStashMock).toHaveBeenCalledWith(expect.anything(), 'WIP before checking out PR #962')
    expect(checkoutPullRequestByNumber).toHaveBeenCalledWith(962)
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setStatus',
      value: expect.stringContaining('(gz)'),
      kind: 'success',
    }))
    // HEAD moved — the branch cursor snaps home like every checkout path.
    expect(dispatch).toHaveBeenCalledWith({ type: 'resetBranchSelection' })
  })

  it('stash-and-checkout-pr aborts before checking out if the stash fails', async () => {
    createStashMock.mockResolvedValue({ ok: false, message: 'fatal: unable to write new index file' })
    const checkoutPullRequestByNumber = jest.fn()
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      forge: { checkoutPullRequestByNumber } as never,
    }))

    await runWorkflowAction('stash-and-checkout-pr', '962')
    expect(checkoutPullRequestByNumber).not.toHaveBeenCalled()
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setStatus',
      kind: 'error',
    }))
  })
})

describe('operation conflict recovery — sibling paths (#1430)', () => {
  beforeEach(() => {
    autosquashRebaseMock.mockReset()
    continueOperationMock.mockReset()
  })

  it('autosquash-rebase stopping on conflicts raises the conflicts/abort choice', async () => {
    autosquashRebaseMock.mockResolvedValue({
      ok: false,
      message: 'error: could not apply abc1234... fixup! feat: add thing',
      details: ['CONFLICT (content): Merge conflict in src/app.ts'],
    })
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      state: createLogInkState([commitRow]),
    }))

    await runWorkflowAction('autosquash-rebase')
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setPendingChoice',
      value: expect.objectContaining({
        id: 'operation-conflict-recovery',
        title: 'Rebase stopped on conflicts',
        keepStatusOnDismiss: true,
      }),
    }))
  })

  it.each([
    ['rebase', 'Rebase stopped on conflicts'],
    ['cherry-pick', 'Cherry-pick stopped on conflicts'],
    ['revert', 'Revert stopped on conflicts'],
    ['merge', 'Merge stopped on conflicts'],
  ] as const)('continue-operation stopping on a further %s conflict titles it "%s"', async (operation, title) => {
    continueOperationMock.mockResolvedValue({
      ok: false,
      message: 'CONFLICT (content): Merge conflict in src/app.ts\nerror: could not apply abc1234... feat',
    })
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      context: { operation: { operation, conflictedFiles: [] } } as never,
    }))

    await runWorkflowAction('continue-operation')
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setPendingChoice',
      value: expect.objectContaining({
        id: 'operation-conflict-recovery',
        title,
        keepStatusOnDismiss: true,
      }),
    }))
  })
})

describe('frame-scoped recovery prompts (#1429)', () => {
  beforeEach(() => {
    pullCurrentBranchMock.mockReset()
    cherryPickCommitMock.mockReset()
  })

  it('drops the diverged-pull recovery choice if the repo frame changed while the pull was in flight', async () => {
    let resolvePull: (value: { ok: boolean; message: string }) => void = () => undefined
    pullCurrentBranchMock.mockImplementation(
      () => new Promise((resolve) => { resolvePull = resolve })
    )
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      runtimes: [{}] as unknown as UseWorkflowActionDeps['runtimes'],
    }))

    // Issue the pull at depth 0, then — before it resolves — simulate a
    // drill-in (pushRepoFrame) by re-rendering with a deeper runtime
    // stack. `runWorkflowAction`'s memoized identity is unaffected; only
    // `depsRef.current` (read fresh post-await) changes.
    const run = runWorkflowAction('pull-current-branch')
    harness.beginRender()
    useWorkflowAction(harness.React, createDeps({
      dispatch,
      runtimes: [{}, {}] as unknown as UseWorkflowActionDeps['runtimes'],
    }))

    resolvePull({ ok: false, message: 'fatal: Not possible to fast-forward, aborting.' })
    await run

    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'setPendingChoice' }))
    // The underlying error still reaches the status line — only the
    // choice prompt (which would act on the now-wrong frame) is dropped.
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setStatus',
      kind: 'error',
    }))
  })

  it('raises the diverged-pull recovery choice normally when the frame is unchanged', async () => {
    pullCurrentBranchMock.mockResolvedValue({
      ok: false,
      message: 'fatal: Not possible to fast-forward, aborting.',
    })
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({ dispatch }))

    await runWorkflowAction('pull-current-branch')
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setPendingChoice',
      value: expect.objectContaining({ id: 'diverged-pull-recovery' }),
    }))
  })

  it('drops the operation-conflict recovery choice if the repo frame changed while the cherry-pick was in flight', async () => {
    let resolveCherryPick: (value: { ok: boolean; message: string; details?: string[] }) => void = () => undefined
    cherryPickCommitMock.mockImplementation(
      () => new Promise((resolve) => { resolveCherryPick = resolve })
    )
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      state: createLogInkState([commitRow]),
      runtimes: [{}] as unknown as UseWorkflowActionDeps['runtimes'],
    }))

    const run = runWorkflowAction('cherry-pick-commit')
    harness.beginRender()
    useWorkflowAction(harness.React, createDeps({
      dispatch,
      state: createLogInkState([commitRow]),
      runtimes: [{}, {}] as unknown as UseWorkflowActionDeps['runtimes'],
    }))

    resolveCherryPick({
      ok: false,
      message: 'error: could not apply abc1234... feat: add thing',
      details: ['CONFLICT (content): Merge conflict in src/app.ts'],
    })
    await run

    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'setPendingChoice' }))
    // #1429's headline destructive case: with the prompt dropped, `a`
    // can no longer reach `abort-operation` against the wrong frame —
    // but the raw conflict error (with keepStatusOnDismiss's underlying
    // status) is still visible so the user isn't left with silence.
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setStatus',
      value: 'error: could not apply abc1234... feat: add thing',
      kind: 'error',
    }))
  })
})

const deleteBranchesMock = deleteBranches as jest.MockedFunction<typeof deleteBranches>
const dropStashesMock = dropStashes as jest.MockedFunction<typeof dropStashes>

describe('frame-scoped force-push/force-delete escalations and batch freezes (#1582)', () => {
  beforeEach(() => {
    pushBranchMock.mockReset()
    deleteBranchesMock.mockReset()
    dropStashesMock.mockReset()
  })

  it('drops the force-push-with-lease confirm if the repo frame changed while the push was in flight', async () => {
    let resolvePush: (value: { ok: boolean; message: string; details?: string[] }) => void = () => undefined
    pushBranchMock.mockImplementation(
      () => new Promise((resolve) => { resolvePush = resolve })
    )
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      context: { branches: { localBranches: [localBranch], currentBranch: 'main' } } as never,
      runtimes: [{}] as unknown as UseWorkflowActionDeps['runtimes'],
    }))

    const run = runWorkflowAction('push-selected-branch')
    harness.beginRender()
    useWorkflowAction(harness.React, createDeps({
      dispatch,
      context: { branches: { localBranches: [localBranch], currentBranch: 'main' } } as never,
      runtimes: [{}, {}] as unknown as UseWorkflowActionDeps['runtimes'],
    }))

    resolvePush({
      ok: false,
      message: "error: failed to push some refs to 'origin'",
      details: ['! [rejected] main -> main (non-fast-forward)'],
    })
    await run

    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'setPendingConfirmation' }))
  })

  it('drops the force-delete-branch confirm if the repo frame changed while the delete was in flight', async () => {
    let resolveDelete: (value: { ok: boolean; message: string }) => void = () => undefined
    deleteBranchesMock.mockImplementation(
      () => new Promise((resolve) => { resolveDelete = resolve })
    )
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      context: { branches: { localBranches: [localBranch], currentBranch: 'other' } } as never,
      runtimes: [{}] as unknown as UseWorkflowActionDeps['runtimes'],
    }))

    const run = runWorkflowAction('delete-branch')
    harness.beginRender()
    useWorkflowAction(harness.React, createDeps({
      dispatch,
      context: { branches: { localBranches: [localBranch], currentBranch: 'other' } } as never,
      runtimes: [{}, {}] as unknown as UseWorkflowActionDeps['runtimes'],
    }))

    resolveDelete({ ok: false, message: "error: The branch 'main' is not fully merged." })
    await run

    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'setPendingConfirmation', value: 'force-delete-branch' })
    )
  })

  it('does not freeze a failed batch delete into marks if the repo frame changed mid-flight', async () => {
    let resolveDelete: (value: { ok: boolean; message: string }) => void = () => undefined
    deleteBranchesMock.mockImplementation(
      () => new Promise((resolve) => { resolveDelete = resolve })
    )
    const harness = createHookHarness()
    const dispatch = jest.fn()
    const batchState = {
      ...createLogInkState([]),
      selection: { view: 'branches', ids: new Set(['main', 'feature/other']) },
    } as never
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      state: batchState,
      context: { branches: { localBranches: [localBranch, otherBranch], currentBranch: 'other' } } as never,
      runtimes: [{}] as unknown as UseWorkflowActionDeps['runtimes'],
    }))

    const run = runWorkflowAction('delete-branch')
    harness.beginRender()
    useWorkflowAction(harness.React, createDeps({
      dispatch,
      state: batchState,
      context: { branches: { localBranches: [localBranch, otherBranch], currentBranch: 'other' } } as never,
      runtimes: [{}, {}] as unknown as UseWorkflowActionDeps['runtimes'],
    }))

    resolveDelete({ ok: false, message: 'error: some branches could not be deleted' })
    await run

    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'setMarks' }))
  })
})

const restoreStashMock = restoreStash as jest.MockedFunction<typeof restoreStash>

const stashEntry = {
  ref: 'stash@{0}',
  hash: 'abc1234',
  baseHash: 'def5678',
  date: '2026-05-18',
  branch: 'main',
  message: 'WIP on main: abc1234 feat',
  files: ['src/app.ts'],
}

describe('undo-drop-stash reconciled onto the shared undo stack (OSS-1606 / #1607)', () => {
  beforeEach(() => {
    dropStashesMock.mockReset()
    restoreStashMock.mockReset()
    dropStashesMock.mockResolvedValue({ ok: true, message: 'Dropped stash@{0}' })
    restoreStashMock.mockResolvedValue({ ok: true, message: 'Restored stash' })
  })

  it('resolves the most recent drop-stash entry off state.undoStack — the same stack `gu` pops from', async () => {
    const dispatch = jest.fn()
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      state: {
        ...createLogInkState([]),
        undoStack: [{
          kind: 'drop-stash', label: 'drop stash@{0}', depth: 0, hash: stashEntry.hash, message: stashEntry.message,
        }],
      } as never,
    }))

    await runWorkflowAction('undo-drop-stash')

    expect(restoreStashMock).toHaveBeenCalledWith(expect.anything(), stashEntry.hash, stashEntry.message)
    expect(dispatch).toHaveBeenCalledWith({
      type: 'removeUndoEntry',
      value: { kind: 'drop-stash', label: 'drop stash@{0}', depth: 0, hash: stashEntry.hash, message: stashEntry.message },
    })
  })

  it('refuses when no drop-stash entry is on the stack', async () => {
    const dispatch = jest.fn()
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      state: {
        ...createLogInkState([]),
        undoStack: [{ kind: 'delete-tag', label: 'delete tag v1', depth: 0, name: 'v1', sha: 'abc' }],
      } as never,
    }))

    await runWorkflowAction('undo-drop-stash')

    expect(restoreStashMock).not.toHaveBeenCalled()
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setStatus',
      value: 'Nothing to undo — no stash dropped this session',
    }))
  })

  it('refuses when the entry was captured in a different repo frame (deeper runtimes stack, #1607)', async () => {
    const dispatch = jest.fn()
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      state: {
        ...createLogInkState([]),
        undoStack: [{
          kind: 'drop-stash', label: 'drop stash@{0}', depth: 0, hash: stashEntry.hash, message: stashEntry.message,
        }],
      } as never,
      // Drilled into a submodule since the drop — a deeper runtimes stack.
      runtimes: [{}, {}] as unknown as UseWorkflowActionDeps['runtimes'],
    }))

    await runWorkflowAction('undo-drop-stash')

    expect(restoreStashMock).not.toHaveBeenCalled()
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setStatus',
      value: 'Nothing to undo — no stash dropped this session',
    }))
  })

  // A depth-only guard can't tell two SIBLING repo frames apart — popping
  // out of one submodule and drilling into a different one lands back at
  // the same depth with a different `git` handle. `workdir` is the actual
  // frame identity; the guard must refuse even though depth matches here.
  it('refuses when depth matches but the entry was captured in a sibling repo frame (different workdir)', async () => {
    const dispatch = jest.fn()
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      state: {
        ...createLogInkState([]),
        repoStack: [{ label: 'submodule-b', workdir: '/repo/submodule-b' }],
        undoStack: [{
          kind: 'drop-stash', label: 'drop stash@{0}', depth: 0, workdir: '/repo/submodule-a',
          hash: stashEntry.hash, message: stashEntry.message,
        }],
      } as never,
      runtimes: [{}] as unknown as UseWorkflowActionDeps['runtimes'],
    }))

    await runWorkflowAction('undo-drop-stash')

    expect(restoreStashMock).not.toHaveBeenCalled()
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setStatus',
      value: 'Nothing to undo — no stash dropped this session',
    }))
  })

  it('drop-stash stages a workdir-tagged undo entry so a later undo can tell sibling repo frames apart', async () => {
    dropStashesMock.mockResolvedValueOnce({ ok: true, message: 'Dropped stash@{0}' })
    const dispatch = jest.fn()
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      state: {
        ...createLogInkState([]),
        repoStack: [{ label: 'submodule-a', workdir: '/repo/submodule-a' }],
      } as never,
      context: { stashes: { stashes: [stashEntry] } } as never,
    }))

    await runWorkflowAction('drop-stash')

    expect(dispatch).toHaveBeenCalledWith({
      type: 'pushUndoEntry',
      value: {
        kind: 'drop-stash',
        label: 'drop stash@{0}',
        depth: 0,
        workdir: '/repo/submodule-a',
        hash: stashEntry.hash,
        message: stashEntry.message,
      },
    })
  })
})

describe('undo stack (OSS-1606)', () => {
  beforeEach(() => {
    deleteBranchesMock.mockReset()
    dropStashesMock.mockReset()
    restoreStashMock.mockReset()
  })

  it('delete-branch pushes an undo entry only when the delete actually succeeds', async () => {
    const dispatch = jest.fn()
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      context: { branches: { localBranches: [localBranch], currentBranch: 'other' } } as never,
    }))

    deleteBranchesMock.mockResolvedValueOnce({ ok: false, message: 'refused' })
    await runWorkflowAction('delete-branch')
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'pushUndoEntry' }))

    deleteBranchesMock.mockResolvedValueOnce({ ok: true, message: 'Deleted branch main' })
    await runWorkflowAction('delete-branch')
    expect(dispatch).toHaveBeenCalledWith({
      type: 'pushUndoEntry',
      value: { kind: 'delete-branch', label: 'delete branch main', depth: 0, name: 'main', sha: 'abc' },
    })
  })

  it('drop-stash pushes an undo entry for the dropped stash', async () => {
    dropStashesMock.mockResolvedValueOnce({ ok: true, message: 'Dropped stash@{0}' })
    const dispatch = jest.fn()
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      context: { stashes: { stashes: [stashEntry] } } as never,
    }))

    await runWorkflowAction('drop-stash')
    expect(dispatch).toHaveBeenCalledWith({
      type: 'pushUndoEntry',
      value: {
        kind: 'drop-stash',
        label: 'drop stash@{0}',
        depth: 0,
        hash: stashEntry.hash,
        message: stashEntry.message,
      },
    })
  })

  // OSS-1606 follow-up (review concern): a partial batch delete must
  // still push undo entries for the branches that actually deleted,
  // not zero — that's the exact case where a mistake is most likely.
  it('delete-branch (partial batch) pushes undo entries only for the branches that actually deleted', async () => {
    const dispatch = jest.fn()
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      state: {
        ...createLogInkState([]),
        selection: { view: 'branches', ids: new Set(['main', 'feature/other']) },
      } as never,
      context: { branches: { localBranches: [localBranch, otherBranch], currentBranch: 'other' } } as never,
    }))

    deleteBranchesMock.mockResolvedValueOnce({
      ok: false,
      message: 'Deleted 1 of 2 branches — 1 refused',
      succeeded: ['feature/other'],
    })
    await runWorkflowAction('delete-branch')

    expect(dispatch).toHaveBeenCalledWith({
      type: 'pushUndoEntry',
      value: { kind: 'delete-branch', label: 'delete branch feature/other', depth: 0, name: 'feature/other', sha: 'def' },
    })
    expect(dispatch).not.toHaveBeenCalledWith({
      type: 'pushUndoEntry',
      value: expect.objectContaining({ name: 'main' }),
    })
  })

  // OSS-1606 follow-up (review concern): same partial-batch guarantee
  // for drop-stash — the dropped stash's recorded hash is the primary
  // recovery path (branches also have reflog), so silently dropping the
  // undo entry here is the worse regression of the two.
  it('drop-stash (partial batch) pushes undo entries only for the stashes whose hash succeeded', async () => {
    const dispatch = jest.fn()
    const stashEntry2 = {
      ref: 'stash@{1}',
      hash: 'hash1',
      baseHash: 'base1',
      date: '2026-05-17',
      branch: 'main',
      message: 'WIP on main: def5678 more',
      files: ['src/other.ts'],
    }
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      state: {
        ...createLogInkState([]),
        selection: { view: 'stash', ids: new Set(['stash@{0}', 'stash@{1}']) },
      } as never,
      context: { stashes: { stashes: [stashEntry, stashEntry2] } } as never,
    }))

    dropStashesMock.mockResolvedValueOnce({
      ok: false,
      message: 'Dropped 1 of 2 stashes — 1 refused',
      succeeded: [stashEntry.hash],
    })
    await runWorkflowAction('drop-stash')

    expect(dispatch).toHaveBeenCalledWith({
      type: 'pushUndoEntry',
      value: { kind: 'drop-stash', label: `drop ${stashEntry.ref}`, depth: 0, hash: stashEntry.hash, message: stashEntry.message },
    })
    expect(dispatch).not.toHaveBeenCalledWith({
      type: 'pushUndoEntry',
      value: expect.objectContaining({ hash: stashEntry2.hash }),
    })
  })

  it('undo-last-action reports "nothing to undo" against an empty stack', async () => {
    const dispatch = jest.fn()
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({ dispatch }))

    await runWorkflowAction('undo-last-action')
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setStatus',
      value: 'Nothing to undo.',
    }))
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'popUndoEntry' }))
  })

  it('undo-last-action refuses an entry captured in a different repo frame (mirrors #1607)', async () => {
    const dispatch = jest.fn()
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      state: {
        ...createLogInkState([]),
        undoStack: [{ kind: 'delete-tag', label: 'delete tag v1', depth: 0, name: 'v1', sha: 'abc' }],
      } as never,
      runtimes: [{}, {}] as unknown as UseWorkflowActionDeps['runtimes'],
    }))

    await runWorkflowAction('undo-last-action')
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setStatus',
      value: 'Nothing to undo at this repo level.',
    }))
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'popUndoEntry' }))
  })

  it('undo-last-action pops the stack and recreates a deleted branch at its recorded sha', async () => {
    const dispatch = jest.fn()
    const git = { raw: jest.fn().mockResolvedValue('') }
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      git: git as never,
      state: {
        ...createLogInkState([]),
        undoStack: [{ kind: 'delete-branch', label: 'delete branch main', depth: 0, name: 'main', sha: 'abc' }],
      } as never,
    }))

    await runWorkflowAction('undo-last-action')
    expect(git.raw).toHaveBeenCalledWith(['branch', 'main', 'abc'])
    expect(dispatch).toHaveBeenCalledWith({ type: 'popUndoEntry' })
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setStatus',
      value: 'Undid: delete branch main',
    }))
  })

  it('undo-last-action pops the stack and restores a dropped stash via restoreStash', async () => {
    restoreStashMock.mockResolvedValueOnce({ ok: true, message: 'Restored dropped stash' })
    const dispatch = jest.fn()
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      state: {
        ...createLogInkState([]),
        undoStack: [{
          kind: 'drop-stash',
          label: 'drop stash@{0}',
          depth: 0,
          hash: stashEntry.hash,
          message: stashEntry.message,
        }],
      } as never,
    }))

    await runWorkflowAction('undo-last-action')
    expect(restoreStashMock).toHaveBeenCalledWith(expect.anything(), stashEntry.hash, stashEntry.message)
    expect(dispatch).toHaveBeenCalledWith({ type: 'popUndoEntry' })
  })

  it('reset-to-commit captures the pre-reset HEAD and pushes an undo entry on success', async () => {
    const rows: GitLogRow[] = [{
      type: 'commit',
      graph: '*',
      shortHash: 'c0',
      hash: 'c0',
      parents: [],
      date: '2026-05-01',
      author: 'Coco',
      refs: [],
      message: 'commit c0',
    }]
    const state = { ...createLogInkState(rows), selectedIndex: 0 }
    const dispatch = jest.fn()
    const git = {
      revparse: jest.fn().mockImplementation((args: string[]) =>
        Promise.resolve(args[0] === 'HEAD' ? 'deadbeef1234\n' : '/tmp/coco-missing-git-state')
      ),
      raw: jest.fn().mockResolvedValue(''),
    }
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      git: git as never,
      state,
    }))

    await runWorkflowAction('reset-to-commit', 'hard')
    expect(dispatch).toHaveBeenCalledWith({
      type: 'pushUndoEntry',
      value: { kind: 'reset-to-commit', label: 'reset --hard to c0', depth: 0, previousSha: 'deadbeef1234', headAfter: 'deadbeef1234', mode: 'hard' },
    })

    dispatch.mockClear()
    harness.beginRender()
    const { runWorkflowAction: runUndo } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      git: git as never,
      state: {
        ...createLogInkState([]),
        undoStack: [{
          kind: 'reset-to-commit', label: 'reset --hard to c0', depth: 0, previousSha: 'deadbeef1234', mode: 'hard',
        }],
      } as never,
    }))
    await runUndo('undo-last-action')
    expect(git.raw).toHaveBeenCalledWith(['reset', '--hard', 'deadbeef1234'])
    expect(dispatch).toHaveBeenCalledWith({ type: 'popUndoEntry' })
  })

  it('reset-to-commit undo mirrors a --soft original reset instead of forcing --hard', async () => {
    const dispatch = jest.fn()
    const git = {
      revparse: jest.fn().mockResolvedValue('/tmp/coco-missing-git-state'),
      raw: jest.fn().mockResolvedValue(''),
    }
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction: runUndo } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      git: git as never,
      state: {
        ...createLogInkState([]),
        undoStack: [{
          kind: 'reset-to-commit', label: 'reset --soft to c0', depth: 0, previousSha: 'deadbeef1234', mode: 'soft',
        }],
      } as never,
    }))
    await runUndo('undo-last-action')
    expect(git.raw).toHaveBeenCalledWith(['reset', '--soft', 'deadbeef1234'])
    expect(dispatch).toHaveBeenCalledWith({ type: 'popUndoEntry' })
  })

  it('undo-last-action pops the stack and recreates a deleted tag at its recorded sha', async () => {
    const dispatch = jest.fn()
    const git = { raw: jest.fn().mockResolvedValue('') }
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      git: git as never,
      state: {
        ...createLogInkState([]),
        undoStack: [{ kind: 'delete-tag', label: 'delete tag v1.0.0', depth: 0, name: 'v1.0.0', sha: 'abc1234' }],
      } as never,
    }))

    await runWorkflowAction('undo-last-action')
    expect(git.raw).toHaveBeenCalledWith(['tag', 'v1.0.0', 'abc1234'])
    expect(dispatch).toHaveBeenCalledWith({ type: 'popUndoEntry' })
  })
})


const mergeBranchMock = mergeBranch as jest.MockedFunction<typeof mergeBranch>
const canFastForwardMock = canFastForward as jest.MockedFunction<typeof canFastForward>

const mergeBranch_otherBranch = {
  type: 'local',
  name: 'refs/heads/feature/merge-target',
  shortName: 'feature/merge-target',
  hash: 'merge123',
  current: false,
  upstream: undefined,
  remote: undefined,
  date: '2026-05-01',
  subject: 'feat: merge target',
  ahead: 0,
  behind: 0,
} as never

describe('merge-into-current workflow handler', () => {
  beforeEach(() => {
    mergeBranchMock.mockReset()
    canFastForwardMock.mockReset()
  })

  it('calls mergeBranch with ff-only when canFastForward returns true', async () => {
    canFastForwardMock.mockResolvedValue(true)
    mergeBranchMock.mockResolvedValue({ ok: true, message: 'Fast-forward merge complete' })
    const git = {
      revparse: jest.fn().mockResolvedValue('previoushead123\n'),
    }
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      git: git as never,
      context: { branches: { localBranches: [mergeBranch_otherBranch], currentBranch: 'main' } } as never,
    }))

    await runWorkflowAction('merge-into-current')
    expect(canFastForwardMock).toHaveBeenCalledWith(expect.anything(), 'feature/merge-target')
    expect(mergeBranchMock).toHaveBeenCalledWith(expect.anything(), 'feature/merge-target', true)
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setStatus',
      value: expect.stringContaining('Fast-forwarded'),
      kind: 'success',
    }))
  })

  it('calls mergeBranch without ff-only when canFastForward returns false', async () => {
    canFastForwardMock.mockResolvedValue(false)
    mergeBranchMock.mockResolvedValue({ ok: true, message: 'Merge complete' })
    const git = {
      revparse: jest.fn().mockResolvedValue('previoushead123\n'),
    }
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      git: git as never,
      context: { branches: { localBranches: [mergeBranch_otherBranch], currentBranch: 'main' } } as never,
    }))

    await runWorkflowAction('merge-into-current')
    expect(canFastForwardMock).toHaveBeenCalledWith(expect.anything(), 'feature/merge-target')
    expect(mergeBranchMock).toHaveBeenCalledWith(expect.anything(), 'feature/merge-target')
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setStatus',
      value: expect.stringContaining('Merged feature/merge-target into main'),
      kind: 'success',
    }))
  })

  it('captures undo entry with kind merge-branch and pre-merge HEAD on success', async () => {
    canFastForwardMock.mockResolvedValue(false)
    mergeBranchMock.mockResolvedValue({ ok: true, message: 'Merge complete' })
    const git = {
      revparse: jest.fn().mockResolvedValue('deadbeef9876\n'),
    }
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      git: git as never,
      context: { branches: { localBranches: [mergeBranch_otherBranch], currentBranch: 'main' } } as never,
    }))

    await runWorkflowAction('merge-into-current')
    expect(dispatch).toHaveBeenCalledWith({
      type: 'pushUndoEntry',
      value: {
        kind: 'merge-branch',
        label: 'merge feature/merge-target into main',
        depth: 0,
        previousSha: 'deadbeef9876',
        headAfter: 'deadbeef9876',
      },
    })
  })

  it('routes to conflicts view when merge produces conflicts', async () => {
    canFastForwardMock.mockResolvedValue(false)
    mergeBranchMock.mockResolvedValue({
      ok: false,
      message: 'CONFLICT (content): Merge conflict in src/app.ts\nerror: Automatic merge failed',
    })
    const git = {
      revparse: jest.fn().mockResolvedValue('previoushead123\n'),
    }
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      git: git as never,
      context: { branches: { localBranches: [mergeBranch_otherBranch], currentBranch: 'main' } } as never,
    }))

    await runWorkflowAction('merge-into-current')
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setPendingChoice',
      value: expect.objectContaining({
        id: 'operation-conflict-recovery',
        title: 'Merge stopped on conflicts',
        keepStatusOnDismiss: true,
        options: [
          expect.objectContaining({ key: 'x', intent: 'open-conflicts' }),
          expect.objectContaining({ key: 'a', workflowId: 'abort-operation', destructive: true }),
        ],
      }),
    }))
  })

  it('returns error when cursored branch equals current branch (self-merge guard)', async () => {
    const currentBranch = {
      type: 'local',
      name: 'refs/heads/main',
      shortName: 'main',
      hash: 'abc',
      current: true,
      upstream: 'origin/main',
      remote: 'origin',
      date: '2026-05-01',
      subject: 'feat',
      ahead: 0,
      behind: 0,
    } as never
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      context: { branches: { localBranches: [currentBranch], currentBranch: 'main' } } as never,
    }))

    await runWorkflowAction('merge-into-current')
    // Self-merge guard fires BEFORE canFastForward or mergeBranch
    expect(canFastForwardMock).not.toHaveBeenCalled()
    expect(mergeBranchMock).not.toHaveBeenCalled()
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setStatus',
      value: 'Cannot merge a branch into itself.',
      kind: 'error',
    }))
  })
})


const resetCurrentBranchToRefMock = resetCurrentBranchToRef as jest.MockedFunction<typeof resetCurrentBranchToRef>
const isResetBackwardMock = isResetBackward as jest.MockedFunction<typeof isResetBackward>

// A non-current branch with upstream for the reset-to-branch tests.
const resetTargetBranch = {
  type: 'local',
  name: 'refs/heads/feature/target',
  shortName: 'feature/target',
  hash: 'targetabc',
  current: false,
  upstream: 'origin/feature/target',
  remote: 'origin',
  date: '2026-05-01',
  subject: 'feat: target',
  ahead: 0,
  behind: 0,
} as never

// A non-current branch WITHOUT upstream.
const resetTargetBranchNoUpstream = {
  type: 'local',
  name: 'refs/heads/feature/local-only',
  shortName: 'feature/local-only',
  hash: 'localonly',
  current: false,
  upstream: undefined,
  remote: undefined,
  date: '2026-05-01',
  subject: 'feat: local only',
  ahead: 0,
  behind: 0,
} as never

// The current branch for reset-to-branch context.
const currentBranchForReset = {
  type: 'local',
  name: 'refs/heads/main',
  shortName: 'main',
  hash: 'currentabc',
  current: true,
  upstream: 'origin/main',
  remote: 'origin',
  date: '2026-05-01',
  subject: 'feat: current',
  ahead: 0,
  behind: 0,
} as never

describe('reset-to-branch workflow handler', () => {
  beforeEach(() => {
    resetCurrentBranchToRefMock.mockReset()
    isResetBackwardMock.mockReset()
  })

  it('dispatches with soft mode when payload is "soft"', async () => {
    resetCurrentBranchToRefMock.mockResolvedValue({ ok: true, message: 'Reset to feature/target' })
    isResetBackwardMock.mockResolvedValue(false)
    const git = {
      revparse: jest.fn().mockResolvedValue('deadbeef1234\n'),
    }
    const dispatch = jest.fn()
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      git: git as never,
      state: { ...createLogInkState([]), selectedBranchId: 'feature/target' } as never,
      context: { branches: { localBranches: [currentBranchForReset, resetTargetBranch], currentBranch: 'main' } } as never,
    }))

    await runWorkflowAction('reset-to-branch', 'soft')
    expect(resetCurrentBranchToRefMock).toHaveBeenCalledWith(expect.anything(), 'feature/target', 'soft')
  })

  it('dispatches with mixed mode when payload is "mixed"', async () => {
    resetCurrentBranchToRefMock.mockResolvedValue({ ok: true, message: 'Reset to feature/target' })
    isResetBackwardMock.mockResolvedValue(false)
    const git = {
      revparse: jest.fn().mockResolvedValue('deadbeef1234\n'),
    }
    const dispatch = jest.fn()
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      git: git as never,
      state: { ...createLogInkState([]), selectedBranchId: 'feature/target' } as never,
      context: { branches: { localBranches: [currentBranchForReset, resetTargetBranch], currentBranch: 'main' } } as never,
    }))

    await runWorkflowAction('reset-to-branch', 'mixed')
    expect(resetCurrentBranchToRefMock).toHaveBeenCalledWith(expect.anything(), 'feature/target', 'mixed')
  })

  it('dispatches with hard mode when payload is "hard"', async () => {
    resetCurrentBranchToRefMock.mockResolvedValue({ ok: true, message: 'Reset to feature/target' })
    isResetBackwardMock.mockResolvedValue(false)
    const git = {
      revparse: jest.fn().mockResolvedValue('deadbeef1234\n'),
    }
    const dispatch = jest.fn()
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      git: git as never,
      state: { ...createLogInkState([]), selectedBranchId: 'feature/target' } as never,
      context: { branches: { localBranches: [currentBranchForReset, resetTargetBranch], currentBranch: 'main' } } as never,
    }))

    await runWorkflowAction('reset-to-branch', 'hard')
    expect(resetCurrentBranchToRefMock).toHaveBeenCalledWith(expect.anything(), 'feature/target', 'hard')
  })

  it('captures an undo entry with previousSha and mode preserved on success', async () => {
    resetCurrentBranchToRefMock.mockResolvedValue({ ok: true, message: 'Reset to feature/target' })
    isResetBackwardMock.mockResolvedValue(false)
    const git = {
      revparse: jest.fn().mockResolvedValue('abc123previous\n'),
    }
    const dispatch = jest.fn()
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      git: git as never,
      state: { ...createLogInkState([]), selectedBranchId: 'feature/target' } as never,
      context: { branches: { localBranches: [currentBranchForReset, resetTargetBranch], currentBranch: 'main' } } as never,
    }))

    await runWorkflowAction('reset-to-branch', 'hard')
    expect(dispatch).toHaveBeenCalledWith({
      type: 'pushUndoEntry',
      value: {
        kind: 'reset-to-branch',
        label: 'reset --hard to feature/target',
        depth: 0,
        previousSha: 'abc123previous',
        headAfter: 'abc123previous',
        mode: 'hard',
      },
    })
  })

  it('suggests force-push when isResetBackward is true and branch has upstream', async () => {
    resetCurrentBranchToRefMock.mockResolvedValue({ ok: true, message: 'Reset to feature/target' })
    isResetBackwardMock.mockResolvedValue(true)
    const git = {
      revparse: jest.fn().mockResolvedValue('deadbeef1234\n'),
    }
    const dispatch = jest.fn()
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      git: git as never,
      state: { ...createLogInkState([]), selectedBranchId: 'feature/target' } as never,
      context: { branches: { localBranches: [currentBranchForReset, resetTargetBranch], currentBranch: 'main' } } as never,
    }))

    await runWorkflowAction('reset-to-branch', 'mixed')
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setStatus',
      value: expect.stringContaining('Force-push with P'),
      kind: 'success',
    }))
  })

  it('suggests view history when isResetBackward is false', async () => {
    resetCurrentBranchToRefMock.mockResolvedValue({ ok: true, message: 'Reset to feature/local-only' })
    isResetBackwardMock.mockResolvedValue(false)
    const git = {
      revparse: jest.fn().mockResolvedValue('deadbeef1234\n'),
    }
    const dispatch = jest.fn()
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      git: git as never,
      state: { ...createLogInkState([]), selectedBranchId: 'feature/local-only' } as never,
      context: { branches: { localBranches: [currentBranchForReset, resetTargetBranchNoUpstream], currentBranch: 'main' } } as never,
    }))

    await runWorkflowAction('reset-to-branch', 'soft')
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setStatus',
      value: expect.stringContaining('View history with gh'),
      kind: 'success',
    }))
  })

  it('errors when cursored branch equals current branch (self-reset guard)', async () => {
    const dispatch = jest.fn()
    const git = {
      revparse: jest.fn().mockResolvedValue('deadbeef\n'),
    }
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      git: git as never,
      state: { ...createLogInkState([]), selectedBranchId: 'main' } as never,
      context: { branches: { localBranches: [currentBranchForReset], currentBranch: 'main' } } as never,
    }))

    await runWorkflowAction('reset-to-branch', 'mixed')
    expect(resetCurrentBranchToRefMock).not.toHaveBeenCalled()
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setStatus',
      value: 'Nothing to reset — already at that ref.',
      kind: 'error',
    }))
  })
})

const pushCurrentBranchMock = pushCurrentBranch as jest.MockedFunction<typeof pushCurrentBranch>

describe('sync-branch workflow handler (Requirement 6)', () => {
  beforeEach(() => {
    pullCurrentBranchMock.mockReset()
    pushCurrentBranchMock.mockReset()
  })

  it('successful pull+push returns "Branch fully synchronized" momentum hint', async () => {
    pullCurrentBranchMock.mockResolvedValue({ ok: true, message: 'Already up to date.' })
    pushCurrentBranchMock.mockResolvedValue({ ok: true, message: 'Pushed to origin' })
    const git = {
      raw: jest.fn().mockResolvedValue('origin/main'),
    }
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      git: git as never,
    }))

    await runWorkflowAction('sync-branch')
    // Upstream check passed
    expect(git.raw).toHaveBeenCalledWith(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'])
    // Both phases called
    expect(pullCurrentBranchMock).toHaveBeenCalled()
    expect(pushCurrentBranchMock).toHaveBeenCalled()
    // Final success message
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setStatus',
      value: expect.stringContaining('Branch fully synchronized'),
      kind: 'success',
    }))
  })

  it('returns error "No upstream — press u to set one first." when no upstream is configured', async () => {
    const git = {
      raw: jest.fn().mockRejectedValue(new Error("fatal: no upstream configured for branch 'feature'")),
    }
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      git: git as never,
    }))

    await runWorkflowAction('sync-branch')
    // Neither pull nor push should be attempted
    expect(pullCurrentBranchMock).not.toHaveBeenCalled()
    expect(pushCurrentBranchMock).not.toHaveBeenCalled()
    // Error status dispatched
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setStatus',
      value: 'No upstream — press u to set one first.',
      kind: 'error',
    }))
  })

  it('dispatches diverged-pull-recovery setPendingChoice when pull diverges', async () => {
    pullCurrentBranchMock.mockResolvedValue({
      ok: false,
      message: 'fatal: Not possible to fast-forward, aborting.',
    })
    const git = {
      raw: jest.fn().mockResolvedValue('origin/main'),
    }
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      git: git as never,
    }))

    await runWorkflowAction('sync-branch')
    // Push should NOT be attempted after a diverged pull
    expect(pushCurrentBranchMock).not.toHaveBeenCalled()
    // Should present the rebase/merge strategy choice
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setPendingChoice',
      value: expect.objectContaining({
        id: 'diverged-pull-recovery',
        title: 'Local and remote have diverged',
        options: [
          expect.objectContaining({ key: 'r', workflowId: 'pull-rebase-current' }),
          expect.objectContaining({ key: 'm', workflowId: 'pull-merge-current' }),
        ],
      }),
    }))
  })

  it('dispatches operation-conflict-recovery when pull encounters conflicts', async () => {
    pullCurrentBranchMock.mockResolvedValue({
      ok: false,
      message: 'CONFLICT (content): Merge conflict in src/app.ts\nerror: could not apply abc1234... feat',
    })
    const git = {
      raw: jest.fn().mockResolvedValue('origin/main'),
    }
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      git: git as never,
    }))

    await runWorkflowAction('sync-branch')
    // Push should NOT be attempted after a conflicted pull
    expect(pushCurrentBranchMock).not.toHaveBeenCalled()
    // Should present the conflict recovery choice
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setPendingChoice',
      value: expect.objectContaining({
        id: 'operation-conflict-recovery',
        title: 'Sync interrupted — resolve conflicts then push manually with P',
        options: [
          expect.objectContaining({ key: 'x', intent: 'open-conflicts' }),
          expect.objectContaining({ key: 'a', workflowId: 'abort-operation', destructive: true }),
        ],
      }),
    }))
  })

  it('returns "Pull succeeded but push failed" when push fails after successful pull', async () => {
    pullCurrentBranchMock.mockResolvedValue({ ok: true, message: 'Pulled from origin' })
    pushCurrentBranchMock.mockResolvedValue({
      ok: false,
      message: "error: failed to push some refs to 'origin'",
    })
    const git = {
      raw: jest.fn().mockResolvedValue('origin/main'),
    }
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      git: git as never,
    }))

    await runWorkflowAction('sync-branch')
    // Both pull and push were attempted
    expect(pullCurrentBranchMock).toHaveBeenCalled()
    expect(pushCurrentBranchMock).toHaveBeenCalled()
    // Error status includes both context
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setStatus',
      value: expect.stringContaining('Pull succeeded but push failed'),
      kind: 'error',
    }))
  })

  it('returns the pull error directly when pull fails with a generic error', async () => {
    pullCurrentBranchMock.mockResolvedValue({
      ok: false,
      message: 'fatal: could not read from remote repository',
    })
    const git = {
      raw: jest.fn().mockResolvedValue('origin/main'),
    }
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      git: git as never,
    }))

    await runWorkflowAction('sync-branch')
    // Push should NOT be attempted after a failed pull
    expect(pushCurrentBranchMock).not.toHaveBeenCalled()
    // The pull error should surface directly
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setStatus',
      value: 'fatal: could not read from remote repository',
      kind: 'error',
    }))
    // No choice prompts should have been raised
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'setPendingChoice' }))
  })
})

describe('Esc cancels an in-flight network op (#2199)', () => {
  const localBranchForCancel = { shortName: 'main', current: true } as never

  function cancellableFake(root = '/repo') {
    let cancelled = false
    const git = { tag: 'cancellable-git' } as never
    const op = {
      git,
      cancel: jest.fn(() => { cancelled = true }),
      wasCancelled: () => cancelled,
    }
    const factory = jest.fn(() => op)
    return { op, git, factory, root }
  }

  const frameGit = (root = '/repo') =>
    ({ revparse: jest.fn().mockResolvedValue(`${root}\n`) }) as unknown as UseWorkflowActionDeps['git']

  const pending = <T,>() => {
    let resolve: (value: T) => void = () => undefined
    const promise = new Promise<T>((r) => { resolve = r })
    return { promise, resolve }
  }

  const flush = () => new Promise((resolve) => setImmediate(resolve))

  it('runs the network workflow on the injected cancellable git, rooted at the repo toplevel', async () => {
    const { git, factory } = cancellableFake()
    pullCurrentBranchMock.mockReset()
    pullCurrentBranchMock.mockResolvedValue({ ok: true, message: 'Pulled main from origin' })
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      git: frameGit('/repo'),
      createCancellableGit: factory,
      context: { branches: { localBranches: [localBranchForCancel], currentBranch: 'main' } } as never,
    }))

    await runWorkflowAction('pull-current-branch')

    expect(factory).toHaveBeenCalledWith('/repo')
    expect(pullCurrentBranchMock).toHaveBeenCalledWith(git)
  })

  it('Esc aborts the op and reports a cancellation instead of the raw abort error', async () => {
    const { op, factory } = cancellableFake()
    const hold = pending<{ ok: boolean; message: string }>()
    pullCurrentBranchMock.mockReset()
    pullCurrentBranchMock.mockImplementation(() => hold.promise)
    const dispatch = jest.fn()
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction, cancelRemoteOp } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      git: frameGit(),
      createCancellableGit: factory,
      context: { branches: { localBranches: [localBranchForCancel], currentBranch: 'main' } } as never,
    }))

    const run = runWorkflowAction('pull-current-branch')
    await flush() // let the toplevel lookup resolve and the op register
    cancelRemoteOp()
    expect(op.cancel).toHaveBeenCalledTimes(1)
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'setStatus', value: 'Cancelling…' }))

    // simple-git rejects the killed command; the runner turns it into a clear message.
    hold.resolve({ ok: false, message: 'Abort signal received' })
    await run

    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setStatus',
      value: 'Cancelled — the remote operation was stopped.',
      kind: 'error',
    }))
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ value: 'Abort signal received' }))
    // The loader is still cleared.
    expect(dispatch).toHaveBeenCalledWith({ type: 'setRemoteOp', value: undefined })
  })

  it('cancelRemoteOp is a no-op when nothing is in flight, and after the op finished', async () => {
    const { op, factory } = cancellableFake()
    pullCurrentBranchMock.mockReset()
    pullCurrentBranchMock.mockResolvedValue({ ok: true, message: 'Pulled main from origin' })
    const dispatch = jest.fn()
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction, cancelRemoteOp } = useWorkflowAction(harness.React, createDeps({
      dispatch,
      git: frameGit(),
      createCancellableGit: factory,
      context: { branches: { localBranches: [localBranchForCancel], currentBranch: 'main' } } as never,
    }))

    cancelRemoteOp()
    expect(dispatch).not.toHaveBeenCalled()

    await runWorkflowAction('pull-current-branch')
    dispatch.mockClear()
    cancelRemoteOp()
    expect(op.cancel).not.toHaveBeenCalled()
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('Esc stops every overlapping network op, not just the latest', async () => {
    const first = cancellableFake()
    const second = cancellableFake()
    const factory = jest.fn().mockReturnValueOnce(first.op).mockReturnValueOnce(second.op)
    const holdPull = pending<{ ok: boolean; message: string }>()
    const holdPush = pending<{ ok: boolean; message: string }>()
    pullCurrentBranchMock.mockReset()
    pullCurrentBranchMock.mockImplementation(() => holdPull.promise)
    pushBranchMock.mockReset()
    pushBranchMock.mockImplementation(() => holdPush.promise)
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction, cancelRemoteOp } = useWorkflowAction(harness.React, createDeps({
      git: frameGit(),
      createCancellableGit: factory,
      context: { branches: { localBranches: [localBranchForCancel], currentBranch: 'main' } } as never,
    }))

    const pullRun = runWorkflowAction('pull-current-branch')
    const pushRun = runWorkflowAction('push-selected-branch')
    await flush()
    cancelRemoteOp()

    expect(first.op.cancel).toHaveBeenCalledTimes(1)
    expect(second.op.cancel).toHaveBeenCalledTimes(1)
    holdPull.resolve({ ok: false, message: 'Abort signal received' })
    holdPush.resolve({ ok: false, message: 'Abort signal received' })
    await Promise.all([pullRun, pushRun])
  })

  it('does not build a cancellable git for a workflow that is not a network op', async () => {
    const { factory } = cancellableFake()
    ;(createStash as jest.Mock).mockResolvedValue({ ok: true, message: 'Stashed' })
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      git: frameGit(),
      createCancellableGit: factory,
    }))

    await runWorkflowAction('create-stash', 'wip')

    expect(factory).not.toHaveBeenCalled()
  })

  it('without a factory the frame git is used unchanged (not cancellable)', async () => {
    const git = frameGit()
    pullCurrentBranchMock.mockReset()
    pullCurrentBranchMock.mockResolvedValue({ ok: true, message: 'Pulled main from origin' })
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      git,
      context: { branches: { localBranches: [localBranchForCancel], currentBranch: 'main' } } as never,
    }))

    await runWorkflowAction('pull-current-branch')

    expect(pullCurrentBranchMock).toHaveBeenCalledWith(git)
  })
})

describe('stash-file (#2214)', () => {
  beforeEach(() => createStashMock.mockReset())

  it('stashes only the path the prompt pinned, with the typed message', async () => {
    createStashMock.mockResolvedValue({ ok: true, message: 'Stashed' })
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({}))

    await runWorkflowAction('stash-file', JSON.stringify({ path: 'src/my file.ts', message: 'wip' }))

    expect(createStashMock).toHaveBeenCalledWith(expect.anything(), 'wip', { paths: ['src/my file.ts'] })
  })

  it('refuses without a path instead of stashing everything', async () => {
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({}))

    await runWorkflowAction('stash-file', JSON.stringify({ message: 'wip' }))

    expect(createStashMock).not.toHaveBeenCalled()
  })
})

describe('add-worktree (#2214)', () => {
  it('adds the worktree beside the current one when only a branch is typed', async () => {
    const raw = jest.fn(async (args: string[]) => {
      if (args[0] === 'rev-parse') throw new Error('no such branch')
      return ''
    })
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({
      git: { raw } as never,
      context: { worktreeList: { currentPath: '/work/coco', worktrees: [] } } as never,
    }))

    await runWorkflowAction('add-worktree', 'feat/x')

    expect(raw).toHaveBeenCalledWith(['worktree', 'add', '-b', 'feat/x', '/work/coco-feat-x'])
  })

  it('does nothing risky while the worktree list has not loaded', async () => {
    const raw = jest.fn().mockResolvedValue('')
    const harness = createHookHarness()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({ git: { raw } as never, context: {} as never }))

    await runWorkflowAction('add-worktree', 'feat/x')

    expect(raw).not.toHaveBeenCalled()
  })
})

// `s` in the conflicts view stages the file as-is, marking the conflict
// resolved. With `<<<<<<<` lines still in it, it now asks first.
describe('resolve-conflict-stage checks for leftover conflict markers', () => {
  const findMarkerMock = findConflictMarkerLine as jest.MockedFunction<typeof findConflictMarkerLine>
  const stageMock = stageConflictResolved as jest.MockedFunction<typeof stageConflictResolved>

  beforeEach(() => {
    findMarkerMock.mockReset()
    stageMock.mockReset()
    stageMock.mockResolvedValue({ ok: true, message: 'Staged src/api.ts (marked resolved)' })
  })

  function useRun(id: string) {
    const harness = createHookHarness()
    const dispatch = jest.fn()
    harness.beginRender()
    const { runWorkflowAction } = useWorkflowAction(harness.React, createDeps({ dispatch }))
    return { dispatch, done: runWorkflowAction(id, 'src/api.ts') }
  }

  it('stages straight away when the markers are gone', async () => {
    findMarkerMock.mockResolvedValue(undefined)
    const { dispatch, done } = useRun('resolve-conflict-stage')
    await done

    expect(stageMock).toHaveBeenCalledWith(expect.anything(), 'src/api.ts')
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'setPendingConfirmation' }))
  })

  it('does not stage, and asks, when a marker is left', async () => {
    findMarkerMock.mockResolvedValue(12)
    const { dispatch, done } = useRun('resolve-conflict-stage')
    await done

    expect(stageMock).not.toHaveBeenCalled()
    expect(dispatch).toHaveBeenCalledWith({
      type: 'setPendingConfirmation',
      value: 'resolve-conflict-stage-with-markers',
      payload: 'src/api.ts',
    })
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'setStatus',
      kind: 'error',
      value: 'src/api.ts still has a conflict marker at line 12',
    }))
  })

  it('stages after the user confirms', async () => {
    const { done } = useRun('resolve-conflict-stage-with-markers')
    await done

    expect(findMarkerMock).not.toHaveBeenCalled()
    expect(stageMock).toHaveBeenCalledWith(expect.anything(), 'src/api.ts')
  })
})

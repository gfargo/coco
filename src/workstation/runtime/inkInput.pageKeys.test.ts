import { applyLogInkAction, createLogInkState, type LogInkState } from './inkViewModel'
import { getLogInkInputEvents, type LogInkInputContext, type LogInkInputEvent } from './inkInput'

// #2203 — PgUp / PgDn had no branch for the list views, so they fell through
// to the generic `{ type: 'page' }`, which moves the HISTORY cursor: invisible
// everywhere but History. Each list now pages its own cursor.
const rows = Array.from({ length: 30 }, (_, i) => ({
  type: 'commit', graph: '*', shortHash: `h${i}`, hash: `hash${i}`, parents: [], date: '2026-01-01',
  author: 'a', refs: [], message: `commit ${i}`,
})) as never

const ids = (n: number) => Array.from({ length: n }, (_, i) => `id${i}`)
const view = (activeView: string, extra: Partial<LogInkState> = {}) =>
  ({ ...createLogInkState(rows), activeView, focus: 'commits', viewStack: [activeView], ...extra }) as LogInkState

type Case = {
  name: string
  /** The action fields each emitted event must carry. */
  expected: Record<string, string>
  state: LogInkState
  context: LogInkInputContext
  index: keyof LogInkState
}
const CASES: Case[] = [
  { name: 'branches', expected: { type: 'moveList', list: 'branch' }, state: view('branches'), context: { branchCount: 25, branchIds: ids(25) }, index: 'selectedBranchIndex' },
  { name: 'tags', expected: { type: 'moveList', list: 'tag' }, state: view('tags'), context: { tagCount: 25, tagIds: ids(25) }, index: 'selectedTagIndex' },
  { name: 'stash', expected: { type: 'moveList', list: 'stash' }, state: view('stash'), context: { stashCount: 25, stashIds: ids(25) }, index: 'selectedStashIndex' },
  { name: 'reflog', expected: { type: 'moveList', list: 'reflog' }, state: view('reflog'), context: { reflogCount: 25 }, index: 'selectedReflogIndex' },
  { name: 'remotes', expected: { type: 'moveList', list: 'remote' }, state: view('remotes'), context: { remoteCount: 25, remoteListIds: ids(25) }, index: 'selectedRemoteIndex' },
  { name: 'submodules', expected: { type: 'moveList', list: 'submodule' }, state: view('submodules'), context: { submoduleCount: 25, submoduleListIds: ids(25) }, index: 'selectedSubmoduleIndex' },
  { name: 'issues', expected: { type: 'moveList', list: 'issue' }, state: view('issues'), context: { issueCount: 25, issueListIds: ids(25) }, index: 'selectedIssueIndex' },
  { name: 'pull-request-triage', expected: { type: 'moveList', list: 'pullRequestTriage' }, state: view('pull-request-triage'), context: { pullRequestTriageCount: 25, pullRequestTriageListIds: ids(25) }, index: 'selectedPullRequestTriageIndex' },
  { name: 'worktrees', expected: { type: 'moveList', list: 'worktreeList' }, state: view('worktrees'), context: { worktreeListCount: 25, worktreeListIds: ids(25) }, index: 'selectedWorktreeListIndex' },
  { name: 'status files', expected: { type: 'moveWorktreeFile' }, state: view('status'), context: { worktreeFileCount: 25 }, index: 'selectedWorktreeFileIndex' },
  { name: 'conflicts', expected: { type: 'moveList', list: 'conflictFile' }, state: view('conflicts'), context: { conflictFileCount: 25 }, index: 'selectedConflictFileIndex' },
]

const apply = (state: LogInkState, events: LogInkInputEvent[]) =>
  events.reduce((s, event) => (event.type === 'action' ? applyLogInkAction(s, event.action) : s), state)

describe('PgUp / PgDn on list views (#2203)', () => {
  it.each(CASES)('$name: PgDn / PgUp emit the list\'s own move, not the history `page`', ({ expected, state, context }) => {
    const down = getLogInkInputEvents(state, '', { pageDown: true }, context)
    const up = getLogInkInputEvents(state, '', { pageUp: true }, context)
    expect(down).toEqual([expect.objectContaining({ type: 'action', action: expect.objectContaining({ ...expected, delta: 10 }) })])
    expect(up).toEqual([expect.objectContaining({ type: 'action', action: expect.objectContaining({ ...expected, delta: -10 }) })])
    expect(JSON.stringify([down, up])).not.toContain('"type":"page"')
  })

  it.each(CASES)('$name: through the reducer the LIST cursor moves and the hidden history cursor does not', ({ state, context, index }) => {
    const events = getLogInkInputEvents(state, '', { pageDown: true }, context)
    const next = apply(state, events)
    expect(next[index] as number).toBe(10)
    expect(next.selectedIndex).toBe(state.selectedIndex)
  })

  it.each(CASES)('$name: paging past the end clamps to the last row', ({ state, context, index }) => {
    let next = state
    for (let i = 0; i < 5; i += 1) next = apply(next, getLogInkInputEvents(next, '', { pageDown: true }, context))
    expect(next[index] as number).toBe(24)
    // ...and back up to the first.
    for (let i = 0; i < 5; i += 1) next = apply(next, getLogInkInputEvents(next, '', { pageUp: true }, context))
    expect(next[index] as number).toBe(0)
  })

  it('carries the id of the target row for the id-mirrored lists', () => {
    const events = getLogInkInputEvents(view('branches'), '', { pageDown: true }, { branchCount: 25, branchIds: ids(25) })
    expect(events[0]).toMatchObject({ action: { type: 'moveList', list: 'branch', delta: 10, id: 'id10' } })
  })

  it('pages a sidebar tab list the same way as its dedicated view', () => {
    const sidebar = { ...createLogInkState(rows), activeView: 'history', focus: 'sidebar', sidebarTab: 'tags' } as LogInkState
    const events = getLogInkInputEvents(sidebar, '', { pageDown: true }, { tagCount: 25, tagIds: ids(25) })
    expect(events[0]).toMatchObject({ action: { type: 'moveList', list: 'tag', delta: 10 } })
  })

  describe('sidebar header focus', () => {
    const header = { ...createLogInkState(rows), activeView: 'history', focus: 'sidebar', sidebarTab: 'tags', sidebarHeaderFocused: true } as LogInkState
    const ctx: LogInkInputContext = { tagCount: 25, tagIds: ids(25) }

    it('PgUp is a no-op on the header, like ↑', () => {
      expect(getLogInkInputEvents(header, '', { pageUp: true }, ctx)).toEqual([])
    })

    it('PgDn drops the header focus first, then pages', () => {
      const events = getLogInkInputEvents(header, '', { pageDown: true }, ctx)
      expect(events[0]).toEqual({ type: 'action', action: { type: 'setSidebarHeaderFocused', value: false } })
      expect(events[1]).toMatchObject({ action: { type: 'moveList', list: 'tag', delta: 10 } })
    })
  })

  describe('swallowing and fallbacks', () => {
    it('conflicts with no files swallows the key instead of moving the history cursor', () => {
      expect(getLogInkInputEvents(view('conflicts'), '', { pageDown: true }, { conflictFileCount: 0 })).toEqual([])
    })

    it('History still pages the history cursor (the one view where it is visible)', () => {
      const history = view('history')
      expect(getLogInkInputEvents(history, '', { pageDown: true }, {})).toEqual([
        { type: 'action', action: { type: 'page', delta: 10 } },
      ])
      expect(getLogInkInputEvents(history, '', { pageUp: true }, {})).toEqual([
        { type: 'action', action: { type: 'page', delta: -10 } },
      ])
    })

    // The old fallback paged the hidden history list behind the view.
    it('a list view with no rows swallows the key', () => {
      const events = getLogInkInputEvents(view('branches'), '', { pageDown: true }, { branchCount: 0 })
      expect(events).toEqual([])
    })

    it.each(['pull-request', 'bisect'] as const)('%s does not move the hidden history cursor', (name) => {
      for (const [input, key] of [['j', {}], ['k', {}], ['', { pageDown: true }], ['', { pageUp: true }], ['', { end: true }]] as const) {
        const events = getLogInkInputEvents(view(name), input, key as never, {})
        expect(events).not.toContainEqual(expect.objectContaining({
          action: expect.objectContaining({ type: expect.stringMatching(/^(move|page|moveToTop|moveToBottom)$/) }),
        }))
      }
    })

    it('history still moves its own cursor', () => {
      expect(getLogInkInputEvents(view('history'), 'j', {}, {})).toEqual([{ type: 'action', action: { type: 'move', delta: 1 } }])
    })

    it('blame keeps its own paging', () => {
      const events = getLogInkInputEvents(view('blame'), '', { pageDown: true }, { blameLineCount: 40 })
      expect(events).toEqual([{ type: 'action', action: { type: 'moveList', list: 'blame', delta: 10, count: 40 } }])
    })
  })
})

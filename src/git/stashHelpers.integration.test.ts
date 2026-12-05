/**
 * #2159 — stash plumbing ("index on …", "untracked files on …") no longer
 * fills the TUI's history graph. Real repo, real `git stash`.
 */
import {
  bulkCommits,
  chain,
  createTempGitRepo,
  stashChanges,
  writeFiles,
  type TempGitRepo,
} from '@gfargo/git-scenarios'
import { computeGraphLayout } from '../workstation/chrome/graphLayout'
import type { LogArgv } from '../commands/log/config'
import { getCommitRows, getLogRows, getLogRowsAnchoredOn, hideStashHelperCommits, type GitLogRow } from './logData'
import { getStashCommitHashes } from './stashData'
import { applyLogInkAction, createLogInkState } from '../workstation/runtime/inkViewModel'

jest.setTimeout(30_000)

describe('stash helper commits in TUI history (#2159)', () => {
  // Every test here only reads the repo, so it is built once.
  let repo: TempGitRepo
  const argv = { interactive: true, all: true } as LogArgv

  beforeAll(async () => {
    repo = await createTempGitRepo()
    await chain(
      bulkCommits([
        { message: 'chore: initial', files: { 'a.txt': 'one\n' } },
        { message: 'chore: baseline', files: { 'a.txt': 'two\n' } },
      ]),
      writeFiles({ 'a.txt': 'stash me\n' }),
      stashChanges({ message: 'experiment-a' }),
      writeFiles({ 'a.txt': 'again\n', 'new.txt': 'untracked\n' }),
      stashChanges({ message: 'experiment-b', includeUntracked: true }),
    )(repo)
  })
  afterAll(() => repo.cleanup())

  it('keeps the stash tips and real commits in state, drops the helpers', async () => {
    const stashes = await getStashCommitHashes(repo.git)
    const rows = await getLogRows(repo.git, argv, { extraRefs: stashes })
    const state = createLogInkState(rows)
    const subjects = state.commits.map((commit) => commit.message)

    expect(subjects.some((s) => /^(index on|untracked files on) /.test(s))).toBe(false)
    expect(subjects.filter((s) => /^On main: experiment-/.test(s))).toHaveLength(2)
    expect(subjects).toEqual(expect.arrayContaining(['chore: initial', 'chore: baseline']))
    expect(state.commits).toHaveLength(4)
    for (const tip of state.commits.filter((c) => stashes.includes(c.hash))) expect(tip.parents).toHaveLength(1)
    expect(computeGraphLayout(state.commits).maxWidth).toBeLessThanOrEqual(3)
  })

  // Review follow-up: hiding inside getLogRows made a full page come back
  // short, which every caller reads as "no more history", so paging stopped
  // after the first page. getLogRows returns git's rows; the paging offset
  // counts them; only the graph hides the plumbing.
  it('keeps paging counts on git\'s rows, not the hidden ones', async () => {
    const stashes = await getStashCommitHashes(repo.git)
    const rows = await getLogRows(repo.git, argv, { extraRefs: stashes })
    const fetched = getCommitRows(rows).length
    expect(fetched).toBeGreaterThan(4)
    expect(createLogInkState(rows).mainHistoryCommitCount).toBe(fetched)

    const state = applyLogInkAction(createLogInkState([]), { type: 'replaceRows', rows })
    expect(state.mainHistoryCommitCount).toBe(fetched)
    expect(state.commits).toHaveLength(4)
  })

  it('hides the helpers when cursor-sync merges a stash-anchored load', async () => {
    const [tip] = await getStashCommitHashes(repo.git)
    const anchored = await getLogRowsAnchoredOn(repo.git, argv, tip)
    const state = applyLogInkAction(createLogInkState([]), { type: 'appendRows', rows: anchored })
    const subjects = state.commits.map((c) => c.message)
    expect(subjects[0]).toMatch(/^On main: experiment-b/)
    expect(subjects.some((s) => /^(index on|untracked files on) /.test(s))).toBe(false)
  })

  it('leaves plain coco log output alone (no stash roots)', async () => {
    const rows = await getLogRows(repo.git, { interactive: true } as LogArgv, {})
    expect(getCommitRows(rows).map((c) => c.message)).toEqual(['chore: baseline', 'chore: initial'])
  })
})

describe('hideStashHelperCommits', () => {
  const commit = (hash: string, message: string, parents: string[]): GitLogRow =>
    ({ type: 'commit', graph: '', shortHash: hash, hash, parents, date: '', author: '', refs: [], message })

  it('does not touch an ordinary merge', () => {
    const rows = [commit('m', "Merge branch 'feature'", ['a', 'b']), commit('a', 'feat: a', []), commit('b', 'feat: b', [])]
    expect(hideStashHelperCommits([...rows])).toEqual(rows)
  })

  it('does not treat a merge titled like a stash as one without a helper parent', () => {
    const rows = [commit('m', 'On main: release notes', ['a', 'b']), commit('a', 'x', []), commit('b', 'y', [])]
    expect(hideStashHelperCommits([...rows])).toEqual(rows)
  })
})

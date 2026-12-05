/**
 * #1823 — reading the PR draft's head and base from a real repository.
 */
import { execFileSync } from 'child_process'
import { addCommit, checkoutBranch, emptyCommit, switchToBranch, type TempGitRepo } from '@gfargo/git-scenarios'

import { createAgentRepo } from '../../test/builders/agentRepos'
import { createAgentOperationContext, readPullRequestBranches } from './context'

jest.setTimeout(30_000)

describe('readPullRequestBranches', () => {
  let repo: TempGitRepo
  let dir: string
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' })
  const read = async () => readPullRequestBranches(await createAgentOperationContext({ repoRoot: dir }))

  beforeEach(async () => {
    repo = await createAgentRepo(emptyCommit('one'), switchToBranch('feat/x'))
    dir = repo.path
  })
  afterEach(() => repo.cleanup())

  it('reads the current branch and falls back to main', async () => {
    await expect(read()).resolves.toEqual({ head: 'feat/x', defaultBase: 'main', defaultBaseRef: 'main' })
  })

  it('uses origin/HEAD without the remote prefix', async () => {
    git('update-ref', 'refs/remotes/origin/trunk', 'HEAD')
    git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk')
    // The diff runs against the remote-tracking ref; the PR targets the name.
    await expect(read()).resolves.toEqual({ head: 'feat/x', defaultBase: 'trunk', defaultBaseRef: 'origin/trunk' })
  })

  it('reports no head when detached', async () => {
    git('switch', '-q', '--detach')
    await expect(read()).resolves.toMatchObject({ head: undefined })
  })
})

// #1823 review: a branch comparison diffs from the merge-base, so commits
// the base gained after the branch left it do not appear (reversed) in it.
describe('branch scope diffs from the merge-base', () => {
  let repo: TempGitRepo | undefined

  afterEach(() => repo?.cleanup())

  it('leaves out commits the base gained after the branch forked', async () => {
    repo = await createAgentRepo(
      addCommit({ message: 'base', files: { 'a.txt': 'a\n' } }),
      switchToBranch('feat/x'),
      addCommit({ message: 'feature', files: { 'feature.txt': 'feature\n' } }),
      checkoutBranch('main'),
      addCommit({ message: 'main moved on', files: { 'main-only.txt': 'later on main\n' } }),
      checkoutBranch('feat/x'),
    )
    const dir = repo.path

    const { resolveChangeSource } = await import('./context')
    const resolved = await resolveChangeSource(
      { kind: 'repository', scope: { type: 'branch', base: 'main' } },
      await createAgentOperationContext({ repoRoot: dir }),
    )
    expect(resolved.text).toContain('feature.txt')
    expect(resolved.text).not.toContain('main-only.txt')
  })
})

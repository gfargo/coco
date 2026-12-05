/**
 * #2209 — the commit-graph probe against real git, including a linked
 * worktree, whose `objects/` live in the main checkout's common dir.
 */
import { bulkCommits, chain, createTempGitRepo, setConfig, type TempGitRepo } from '@gfargo/git-scenarios'
import { execFileSync } from 'child_process'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { probeCommitGraph } from './checks'

jest.setTimeout(30_000)

describe('probeCommitGraph (real git)', () => {
  let repo: TempGitRepo
  let dir: string
  // `commit-graph write` and `worktree add` stay raw git: they are the
  // behaviour under test, not fixture setup.
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } })

  beforeEach(async () => {
    repo = await createTempGitRepo()
    dir = repo.path
    await chain(
      // Keep git from writing a commit-graph on its own during the test.
      setConfig('gc.writeCommitGraph', 'false'),
      setConfig('fetch.writeCommitGraph', 'false'),
      bulkCommits([0, 1, 2].map((i) => ({ message: `c${i}` })))
    )(repo)
  })
  afterEach(() => repo.cleanup())

  it('counts commits and sees whether a commit-graph exists', async () => {
    await expect(probeCommitGraph(dir)).resolves.toEqual({ inRepo: true, commitCount: 3, hasCommitGraph: false })
    git(dir, 'commit-graph', 'write', '--reachable')
    await expect(probeCommitGraph(dir)).resolves.toEqual({ inRepo: true, hasCommitGraph: true })
  })

  it('finds the main checkout\'s commit-graph from a linked worktree', async () => {
    git(dir, 'commit-graph', 'write', '--reachable')
    const linked = join(dir, 'linked')
    git(dir, 'worktree', 'add', '-q', linked, '-b', 'side')
    await expect(probeCommitGraph(linked)).resolves.toMatchObject({ inRepo: true, hasCommitGraph: true })
  })

  it('reports a directory outside any repository', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'coco-not-a-repo-'))
    try {
      await expect(probeCommitGraph(outside)).resolves.toEqual({ inRepo: false })
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  })
})

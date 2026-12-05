import { addCommit, createTempGitRepo, stageFiles, writeFiles, type TempGitRepo } from '@gfargo/git-scenarios'
import { isEmptyRepo } from './isEmptyRepo'

// Every test spins up a real temp git repo. The default 5s budget is too
// tight for that subprocess I/O once the full suite saturates all jest
// workers in parallel (e.g. during `npm run release`), producing flaky
// timeouts that aren't real failures.
jest.setTimeout(30_000)

describe('isEmptyRepo', () => {
  let repo: TempGitRepo

  beforeEach(async () => {
    repo = await createTempGitRepo()
  })

  afterEach(async () => {
    await repo.cleanup()
  })

  describe('returns true', () => {
    it('on a freshly-initialized repo with no commits', async () => {
      await expect(isEmptyRepo(repo.git)).resolves.toBe(true)
    })

    it('even when there are untracked / staged files but no commits', async () => {
      await writeFiles({ 'staged.txt': 'staged content' })(repo)
      await stageFiles('staged.txt')(repo)
      await writeFiles({ 'untracked.txt': 'untracked content' })(repo)
      // Files exist but HEAD is still unborn — isEmptyRepo cares
      // about commits, not working-tree state.
      await expect(isEmptyRepo(repo.git)).resolves.toBe(true)
    })
  })

  describe('returns false', () => {
    it('once the repo has at least one commit', async () => {
      await addCommit({ message: 'chore: initial', files: { 'README.md': '# repo\n' } })(repo)
      await expect(isEmptyRepo(repo.git)).resolves.toBe(false)
    })
  })
})

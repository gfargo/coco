import { createTempGitRepo, writeFiles, type TempGitRepo } from '@gfargo/git-scenarios'
import { execFileSync } from 'child_process'
import { unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { stageFile } from './statusActions'
import type { WorktreeFile } from './statusData'

// #2201 — the user's own git process (or a refresh) holds index.lock for a
// moment; a TUI mutation must wait it out instead of surfacing the error.
describe('stageFile under a transient index.lock (#2201)', () => {
  let repo: TempGitRepo
  const run = (...args: string[]) => execFileSync('git', args, { cwd: repo.path, encoding: 'utf8' })
  const file: WorktreeFile = { path: 'a.txt', indexStatus: '?', worktreeStatus: '?', state: 'untracked' }

  beforeEach(async () => {
    repo = await createTempGitRepo()
    await writeFiles({ 'a.txt': 'a\n' })(repo)
  })
  afterEach(() => repo.cleanup())

  it('succeeds once the lock is released within the retry window', async () => {
    const lock = join(repo.path, '.git', 'index.lock')
    writeFileSync(lock, '')
    setTimeout(() => unlinkSync(lock), 100)

    const result = await stageFile(repo.git, file)

    expect(result).toEqual({ ok: true, message: 'Staged a.txt' })
    expect(run('status', '--porcelain')).toBe('A  a.txt\n')
  })

  it('reports the lock error when it never clears', async () => {
    writeFileSync(join(repo.path, '.git', 'index.lock'), '')

    const result = await stageFile(repo.git, file)

    expect(result.ok).toBe(false)
    expect(result.message).toMatch(/index\.lock/)
  })
})

import { bulkCommits, createTempGitRepo, type TempGitRepo } from '@gfargo/git-scenarios'
import { execFileSync } from 'child_process'
import { writeFileSync } from 'fs'
import { join } from 'path'
import { continueOperation } from './operationActions'

// #2198 — `rebase --continue` after resolving a conflicted `reword` pick
// opens the commit-message editor. `core.editor=false` stands in for a terminal editor that cannot run
// under simple-git's piped stdio: if coco let git launch it, the continue
// would fail ("problem with the editor").
// Note: an exported GIT_EDITOR outranks core.editor and would mask a
// regression here; CI does not set one.
describe('continueOperation never launches an editor (#2198)', () => {
  let repo: TempGitRepo
  let dir: string

  const run = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' })

  beforeEach(async () => {
    repo = await createTempGitRepo()
    dir = repo.path
    // Stands in for a terminal editor that cannot run under piped stdio.
    // Raw git: git-scenarios' setConfig goes through simple-git, which
    // refuses to set core.editor.
    run('config', 'core.editor', 'false')
    await bulkCommits([
      { message: 'init', files: { 'f.txt': 'a\n' } },
      { message: 'second', files: { 'f.txt': 'b\n' } },
      { message: 'third', files: { 'f.txt': 'c\n' } },
    ])(repo)
    const [third] = run('log', '-2', '--format=%h').trim().split('\n')
    const todo = join(dir, '..', `todo-${third}`)
    writeFileSync(todo, `reword ${third}\n`)
    // Replaying `third` without `second` conflicts on f.txt, stopping the
    // rebase at a reword pick; resolving it makes `--continue` ask for a
    // commit message, i.e. open the editor. git-scenarios' interactive
    // rebase atom only stops at an `edit`, so the custom todo stays raw git.
    try {
      execFileSync('git', ['rebase', '-i', 'HEAD~2'], {
        cwd: dir,
        stdio: 'pipe',
        env: { ...process.env, GIT_SEQUENCE_EDITOR: `cp ${todo}` },
      })
    } catch {
      // expected: conflict stops the rebase
    }
    await repo.writeFile('f.txt', 'resolved\n')
    run('add', 'f.txt')
  })

  afterEach(() => repo.cleanup())

  it('completes rebase --continue at a reword step without opening GIT_EDITOR', async () => {
    const result = await continueOperation(repo.git, 'rebase')
    expect(result).toEqual({ ok: true, message: 'Continued rebase' })
    expect(run('status', '--porcelain=v1', '--branch')).toContain('## main')
    expect(run('log', '-2', '--format=%s')).toContain('third')
  })
})

import {
  addSubmodule,
  bulkCommits,
  chain,
  createTempGitRepo,
  stashChanges,
  writeFiles,
  type TempGitRepo,
} from '@gfargo/git-scenarios'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { simpleGit } from 'simple-git'
import { getInProgressOperationType } from './operationData'
import { resolveGitPath, resolveRevParsePath } from './gitPath'

// #2205 — `git rev-parse --git-path X` answers relative to the directory
// git ran in, but callers existsSync'd it against process.cwd(). In a
// nested repo frame or a subdirectory those are different places.
describe('git path resolution in nested repos (#2205)', () => {
  // Built once. Tests only drop operation-marker files into a git dir,
  // which afterEach removes, plus a nested directory and a linked worktree
  // that no other test looks at.
  let repo: TempGitRepo
  let sup: string
  let sub: string
  let subGitDir: string
  let wtRoot: string

  const run = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' })

  beforeAll(async () => {
    repo = await createTempGitRepo()
    // The tests compare paths git prints, which are canonical (/private/var
    // on macOS), so use the canonical spelling of the temp dir too.
    sup = realpathSync(repo.path)
    await chain(
      bulkCommits([{ message: 'super', files: { 's.txt': 's\n' } }]),
      addSubmodule({
        path: 'libs/dep',
        setup: bulkCommits([{ message: 'dep', files: { 'd.txt': 'd\n' } }]),
      }),
    )(repo)
    sub = join(sup, 'libs', 'dep')
    subGitDir = run(sub, 'rev-parse', '--absolute-git-dir').trim()
    wtRoot = realpathSync(mkdtempSync(join(tmpdir(), 'coco-gitpath-wt-')))
  })

  afterEach(() => {
    for (const gitDir of [subGitDir, join(sup, '.git')]) {
      for (const marker of ['MERGE_HEAD', 'REVERT_HEAD']) rmSync(join(gitDir, marker), { force: true })
    }
  })

  afterAll(async () => {
    await repo.cleanup()
    rmSync(wtRoot, { recursive: true, force: true })
  })

  it('resolves a submodule frame\'s git path to ITS git dir, not the cwd repo\'s', async () => {
    expect(await resolveGitPath(simpleGit(sub), 'MERGE_HEAD')).toBe(join(subGitDir, 'MERGE_HEAD'))
  })

  it('sees an in-progress merge recorded in the submodule\'s git dir', async () => {
    writeFileSync(join(subGitDir, 'MERGE_HEAD'), 'abc123\n')
    await expect(getInProgressOperationType(simpleGit(sub))).resolves.toBe('merge')
  })

  it('does not report the SUPER repo\'s merge for a clean submodule frame', async () => {
    writeFileSync(join(sup, '.git', 'MERGE_HEAD'), 'abc123\n')
    await expect(getInProgressOperationType(simpleGit(sub))).resolves.toBe('none')
    await expect(getInProgressOperationType(simpleGit(sup))).resolves.toBe('merge')
  })

  it('resolves correctly from a subdirectory of a repo (relative answer starts with ../)', async () => {
    const dir = join(sup, 'nested', 'deeper')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(sup, '.git', 'REVERT_HEAD'), 'abc123\n')
    await expect(getInProgressOperationType(simpleGit(dir))).resolves.toBe('revert')
  })

  it('resolves --git-common-dir to the main repo\'s git dir from a linked worktree', async () => {
    const wt = join(wtRoot, 'wt')
    run(sup, 'worktree', 'add', '-q', '-b', 'feature', wt)
    const common = await resolveRevParsePath(simpleGit(wt), ['--git-common-dir'])
    expect(realpathSync(common)).toBe(realpathSync(join(sup, '.git')))
  })
})

// #2205 — stash file lists with names git would otherwise C-quote or that
// start/end with spaces.
describe('getStashOverview file names (#2205)', () => {
  let repo: TempGitRepo
  const names = ['café.txt', ' leading space.txt', 'trailing space .txt', 'tab\there.txt']
  const filesWith = (content: string) => Object.fromEntries(names.map((name) => [name, content]))

  beforeAll(async () => {
    repo = await createTempGitRepo()
    await chain(
      bulkCommits([{ message: 'init', files: filesWith('v1\n') }]),
      writeFiles(filesWith('v2\n')),
      stashChanges({ message: 'wip' }),
    )(repo)
  })
  afterAll(() => repo.cleanup())

  it('returns exact names for non-ASCII, quoted and space-padded files', async () => {
    const { getStashFiles, getStashOverview } = await import('./stashData')

    const overview = await getStashOverview(repo.git, { withFiles: true })

    expect(overview.stashes).toHaveLength(1)
    expect([...(overview.stashes[0].files ?? [])].sort()).toEqual([...names].sort())
    // The lazy loader the TUI uses reads the same exact names, by hash.
    expect([...(await getStashFiles(repo.git, overview.stashes[0].hash))].sort()).toEqual([...names].sort())
  })
})

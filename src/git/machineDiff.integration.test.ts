import {
  bulkCommits,
  chain,
  createBranch,
  createTempGitRepo,
  writeFiles,
  type TempGitRepo,
} from '@gfargo/git-scenarios'
import { execFileSync } from 'child_process'
import { getCompareDiff } from './compareData'
import type { WorktreeFile } from './statusData'
import { getWorktreeFileDiff } from './worktreeDiffData'
import { getWorktreeHunks, stageHunk } from './statusHunks'

const FILE: WorktreeFile = {
  path: 'app.txt',
  indexStatus: ' ',
  worktreeStatus: 'M',
  state: 'unstaged',
}

// Each entry is user config that used to corrupt machine-parsed diffs (#2200).
const HOSTILE_CONFIGS: Array<[string, string, string]> = [
  ['diff.external', 'diff.external', 'echo EXTERNAL-DIFF-TOOL'],
  ['color.ui=always', 'color.ui', 'always'],
  ['diff.noprefix', 'diff.noprefix', 'true'],
  ['diff.mnemonicPrefix', 'diff.mnemonicPrefix', 'true'],
]

describe.each(HOSTILE_CONFIGS)('machine-parsed diffs under %s (#2200)', (_label, key, value) => {
  // Fresh repo per test: staging a hunk and committing both change it.
  let repo: TempGitRepo

  const run = (...args: string[]) => execFileSync('git', args, { cwd: repo.path, encoding: 'utf8' })

  beforeEach(async () => {
    repo = await createTempGitRepo()
    await chain(
      bulkCommits([{ message: 'init', files: { 'app.txt': 'one\ntwo\nthree\n' } }]),
      createBranch('base'),
      writeFiles({ 'app.txt': 'one\nTWO\nthree\n' }),
    )(repo)
    // Raw git: git-scenarios' setConfig goes through simple-git, which
    // refuses to set diff.external.
    run('config', key, value)
  })

  afterEach(() => repo.cleanup())

  it('still parses hunks and stages one with git apply', async () => {
    const overview = await getWorktreeHunks(repo.git, FILE)
    expect(overview?.hunks).toHaveLength(1)

    await stageHunk(repo.git, overview!.hunks[0])
    expect(run('diff', '--cached', '--no-ext-diff', '--no-color', '--numstat')).toContain('app.txt')
  })

  it('returns a plain unified diff for the worktree view', async () => {
    const diff = await getWorktreeFileDiff(repo.git, FILE)
    const text = (diff?.lines ?? []).join('\n')
    expect(text).toContain('@@')
    expect(text).not.toContain('EXTERNAL-DIFF-TOOL')
    // eslint-disable-next-line no-control-regex
    expect(text).not.toMatch(/\u001b\[/)
  })

  it('returns a plain unified diff for compare', async () => {
    run('commit', '-q', '-am', 'change')
    const lines = await getCompareDiff(repo.git, 'base', 'HEAD')
    const text = lines.join('\n')
    expect(text).toContain('--- a/app.txt')
    expect(text).toContain('+++ b/app.txt')
    expect(text).not.toContain('EXTERNAL-DIFF-TOOL')
  })
})

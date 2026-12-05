/**
 * #1824 — the agent split-plan reads the staged state through the hardened
 * runner instead of the CLI's simple-git path.
 */
import { execFileSync } from 'child_process'
import { writeFileSync } from 'fs'
import { join } from 'path'
import { addCommit, type TempGitRepo } from '@gfargo/git-scenarios'

import { createAgentRepo } from '../../test/builders/agentRepos'
import { createAgentOperationContext, readStagedFileChanges, readStagedFileDiff } from './context'

jest.setTimeout(30_000)

describe('staged readers', () => {
  let repo: TempGitRepo
  let dir: string
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' })
  const write = (name: string, content: string) => writeFileSync(join(dir, name), content)

  beforeEach(async () => {
    repo = await createAgentRepo(addCommit({
      message: 'init',
      files: { 'keep.txt': 'one\ntwo\nthree\n', 'gone.txt': 'bye\n', 'old name.txt': 'a\nb\nc\nd\ne\n' },
    }))
    dir = repo.path
  })
  afterEach(() => repo.cleanup())

  it('lists staged files with status, including renames and spaces', async () => {
    write('keep.txt', 'one\nTWO\nthree\n')
    write('new file.txt', 'hello\n')
    git('rm', '-q', 'gone.txt')
    git('mv', 'old name.txt', 'new name.txt')
    git('add', 'keep.txt', 'new file.txt')
    const context = await createAgentOperationContext({ repoRoot: dir })

    const changes = await readStagedFileChanges(context)
    expect(changes.sort((a, b) => a.filePath.localeCompare(b.filePath))).toEqual([
      { filePath: 'gone.txt', status: 'deleted', summary: '' },
      { filePath: 'keep.txt', status: 'modified', summary: '' },
      { filePath: 'new file.txt', status: 'added', summary: '' },
      { filePath: 'new name.txt', oldFilePath: 'old name.txt', status: 'renamed', summary: '' },
    ])
  })

  it('reads one staged file\'s patch and nothing unstaged', async () => {
    write('keep.txt', 'one\nTWO\nthree\n')
    git('add', 'keep.txt')
    write('keep.txt', 'one\nTWO\nthree\nunstaged\n')
    const context = await createAgentOperationContext({ repoRoot: dir })

    const patch = await readStagedFileDiff(context, 'keep.txt')
    expect(patch).toContain('+TWO')
    expect(patch).not.toContain('unstaged')
  })

  it('returns nothing when the index is clean', async () => {
    const context = await createAgentOperationContext({ repoRoot: dir })
    await expect(readStagedFileChanges(context)).resolves.toEqual([])
  })
})

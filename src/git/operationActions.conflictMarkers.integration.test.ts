import {
  addCommit,
  bulkCommits,
  chain,
  checkoutBranch,
  createTempGitRepo,
  startMerge,
  switchToBranch,
  type TempGitRepo,
} from '@gfargo/git-scenarios'
import { findConflictMarkerLine } from './operationActions'

// `s` in the conflicts view stages a file as-is, which marks the conflict
// resolved. It used to do that with `<<<<<<<` lines still in the file.
describe('findConflictMarkerLine', () => {
  // The merge is built once; tests only rewrite f.txt in the worktree, so
  // each one starts from the conflicted content git wrote.
  let repo: TempGitRepo
  let conflicted: string

  beforeAll(async () => {
    repo = await createTempGitRepo()
    await chain(
      bulkCommits([{ message: 'init', files: { 'f.txt': 'header\nshared\n' } }]),
      switchToBranch('other'),
      addCommit({ message: 'other side', files: { 'f.txt': 'header\ntheirs\n' } }),
      checkoutBranch('main'),
      addCommit({ message: 'main side', files: { 'f.txt': 'header\nours\n' } }),
      // Stops on the f.txt conflict.
      startMerge('other'),
    )(repo)
    conflicted = await repo.readFile('f.txt')
  })
  beforeEach(() => repo.writeFile('f.txt', conflicted))
  afterAll(() => repo.cleanup())

  it('finds the first marker of a real merge conflict', async () => {
    expect(await findConflictMarkerLine(repo.git, 'f.txt')).toBe(2)
  })

  it('returns undefined once the markers are gone', async () => {
    await repo.writeFile('f.txt', 'header\nours and theirs\n')
    expect(await findConflictMarkerLine(repo.git, 'f.txt')).toBeUndefined()
  })

  it('does not count a lone ======= line (Markdown underline, banner comment)', async () => {
    await repo.writeFile('f.txt', 'Title\n=======\n')
    expect(await findConflictMarkerLine(repo.git, 'f.txt')).toBeUndefined()
  })

  it('returns undefined for a file it cannot read (deleted on one side)', async () => {
    expect(await findConflictMarkerLine(repo.git, 'missing.txt')).toBeUndefined()
  })
})

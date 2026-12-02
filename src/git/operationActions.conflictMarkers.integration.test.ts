import { execFileSync } from 'child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { simpleGit, type SimpleGit } from 'simple-git'
import { findConflictMarkerLine } from './operationActions'

// `s` in the conflicts view stages a file as-is, which marks the conflict
// resolved. It used to do that with `<<<<<<<` lines still in the file.
describe('findConflictMarkerLine', () => {
  let dir: string
  let git: SimpleGit

  const run = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' })

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'coco-markers-'))
    run('init', '-q', '-b', 'main')
    run('config', 'user.email', 't@example.com')
    run('config', 'user.name', 't')
    writeFileSync(join(dir, 'f.txt'), 'header\nshared\n')
    run('add', '.')
    run('commit', '-q', '-m', 'init')
    run('checkout', '-q', '-b', 'other')
    writeFileSync(join(dir, 'f.txt'), 'header\ntheirs\n')
    run('commit', '-q', '-am', 'other side')
    run('checkout', '-q', 'main')
    writeFileSync(join(dir, 'f.txt'), 'header\nours\n')
    run('commit', '-q', '-am', 'main side')
    try {
      run('merge', '-q', 'other')
    } catch {
      // Expected: the merge stops on the f.txt conflict.
    }
    git = simpleGit(dir)
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('finds the first marker of a real merge conflict', async () => {
    expect(await findConflictMarkerLine(git, 'f.txt')).toBe(2)
  })

  it('returns undefined once the markers are gone', async () => {
    writeFileSync(join(dir, 'f.txt'), 'header\nours and theirs\n')
    expect(await findConflictMarkerLine(git, 'f.txt')).toBeUndefined()
  })

  it('does not count a lone ======= line (Markdown underline, banner comment)', async () => {
    writeFileSync(join(dir, 'f.txt'), 'Title\n=======\n')
    expect(await findConflictMarkerLine(git, 'f.txt')).toBeUndefined()
  })

  it('returns undefined for a file it cannot read (deleted on one side)', async () => {
    expect(await findConflictMarkerLine(git, 'missing.txt')).toBeUndefined()
  })
})

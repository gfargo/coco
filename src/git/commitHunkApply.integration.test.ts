import { bulkCommits, createTempGitRepo, setConfig, type TempGitRepo } from '@gfargo/git-scenarios'
import { execFileSync } from 'child_process'
import { readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { extractDiffHunk } from '../workstation/chrome/hunkExtraction'
import { getCommitFilePreview } from './logData'

// #2204 follow-up. A commit's file-preview hunks are BOTH shown in the
// diff view and fed to `extractDiffHunk` -> `git apply` (the H / gH
// apply-hunk keys). Stripping control bytes from them at the data layer
// removes the `\r` of CRLF files, so applying such a hunk either fails to
// match or, for added lines, silently drops the line endings. Display
// sanitising therefore has to happen at render time.
describe('applying a hunk taken from a commit preview (#2204)', () => {
  let repo: TempGitRepo
  let dir: string
  const run = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' })

  beforeEach(async () => {
    repo = await createTempGitRepo()
    dir = repo.path
    await setConfig('core.autocrlf', 'false')(repo)
  })
  afterEach(() => repo.cleanup())

  async function previewHunkPatch(): Promise<string> {
    const hash = run('rev-parse', 'HEAD').trim()
    const preview = await getCommitFilePreview(repo.git, hash, { path: 'win.txt' } as never)
    const extracted = extractDiffHunk({
      lines: preview.hunks,
      cursorOffset: preview.hunks.findIndex((line) => line.startsWith('@@')),
      path: 'win.txt',
    })
    expect(extracted).not.toBeNull()
    return extracted!.patchText
  }

  it('keeps the carriage returns of a CRLF file so the patch still applies', async () => {
    await bulkCommits([
      { message: 'base', files: { 'win.txt': 'one\r\ntwo\r\n' } },
      { message: 'change', files: { 'win.txt': 'one\r\nTWO\r\nthree\r\n' } },
    ])(repo)
    const patch = await previewHunkPatch()

    // Revert to the base content and apply the previewed hunk back.
    run('checkout', '-q', 'HEAD~1', '--', 'win.txt')
    writeFileSync(join(dir, 'p.patch'), patch)
    run('apply', '--check', 'p.patch')
    run('apply', 'p.patch')

    expect(readFileSync(join(dir, 'win.txt'), 'utf8')).toBe('one\r\nTWO\r\nthree\r\n')
  })
})

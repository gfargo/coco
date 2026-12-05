import { bulkCommits, chain, createTempGitRepo, setConfig, type TempGitRepo } from '@gfargo/git-scenarios'
import { execFileSync } from 'child_process'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { autosquashRebase } from './historyActions'

// The TUI's autosquash workflow used to pass `-c sequence.editor=true`
// through simple-git, which refuses it ("Configuring sequence.editor is not
// permitted without enabling allowUnsafeEditor"), so it failed every time.
// A mocked `git.raw` could not see that; this runs the real thing.
describe('autosquashRebase against a real repo', () => {
  let repo: TempGitRepo
  let dir: string
  const run = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' })
  const write = (name: string, content: string) => writeFileSync(join(dir, name), content)
  const subjects = () => run('log', '--format=%s').trim().split('\n')

  beforeEach(async () => {
    repo = await createTempGitRepo()
    dir = repo.path
    await bulkCommits([{ message: 'base', files: { 'a.txt': 'base\n' } }])(repo)
  })
  afterEach(() => repo.cleanup())

  const commitRef = (hash: string) => ({ hash, shortHash: hash.slice(0, 7), message: 'feature' })

  // The fixup! / squash! commits below go through `git commit --fixup` /
  // `--squash` on purpose: their subjects are what autosquash matches on.
  async function commitFeature(content = 'base\nfeature\n'): Promise<string> {
    await bulkCommits([{ message: 'feature', files: { 'a.txt': content } }])(repo)
    return run('rev-parse', 'HEAD').trim()
  }

  it('folds a fixup! commit into its target', async () => {
    const target = await commitFeature()
    write('b.txt', 'extra\n')
    run('add', '.')
    run('commit', '-q', '--fixup', target)
    expect(subjects()).toEqual(['fixup! feature', 'feature', 'base'])

    const result = await autosquashRebase(repo.git, commitRef(target))

    expect(result).toMatchObject({ ok: true, message: `Autosquashed fixups into ${target.slice(0, 7)}` })
    expect(subjects()).toEqual(['feature', 'base'])
    // The fixup's change landed in the squashed commit.
    expect(readFileSync(join(dir, 'b.txt'), 'utf8')).toBe('extra\n')
    expect(run('show', '--stat', '--format=', 'HEAD')).toContain('b.txt')
  })

  it('does not wait on, or fail because of, editors the user has configured', async () => {
    const target = await commitFeature()
    write('b.txt', 'extra\n')
    run('add', '.')
    run('commit', '-q', '--fixup', target)
    // An editor that always fails would break the rebase if it were ever launched.
    await chain(
      setConfig('core.editor', 'false', { unsafe: true }),
      setConfig('sequence.editor', 'false', { unsafe: true }),
    )(repo)
    const saved = { GIT_EDITOR: process.env.GIT_EDITOR, GIT_SEQUENCE_EDITOR: process.env.GIT_SEQUENCE_EDITOR }
    process.env.GIT_EDITOR = 'false'
    process.env.GIT_SEQUENCE_EDITOR = 'false'
    try {
      const result = await autosquashRebase(repo.git, commitRef(target))
      expect(result.ok).toBe(true)
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
    expect(subjects()).toEqual(['feature', 'base'])
  })

  it('combines a squash! commit without opening a message editor', async () => {
    const target = await commitFeature()
    write('b.txt', 'extra\n')
    run('add', '.')
    run('commit', '-q', '--squash', target, '-m', 'extra note')
    await setConfig('core.editor', 'false', { unsafe: true })(repo)

    const result = await autosquashRebase(repo.git, commitRef(target))

    expect(result.ok).toBe(true)
    expect(subjects()).toEqual(['feature', 'base'])
  })

  it('reports a conflict with git\'s own message and leaves the rebase in progress', async () => {
    await bulkCommits([
      { message: 'feature', files: { 'a.txt': 'one\n' } },
      { message: 'later', files: { 'a.txt': 'two\n' } },
      { message: 'fixup! feature', files: { 'a.txt': 'three\n' } },
    ])(repo)
    const target = run('rev-parse', 'HEAD~2').trim()

    const result = await autosquashRebase(repo.git, commitRef(target))

    expect(result.ok).toBe(false)
    // The workflow layer classifies this with isOperationConflictError.
    expect([result.message, ...(result.details ?? [])].join('\n')).toMatch(/could not apply|CONFLICT/i)
    expect(existsSync(join(dir, '.git', 'rebase-merge'))).toBe(true)
  })

  it('refuses while another operation is already in progress, before touching anything', async () => {
    const target = await commitFeature()
    writeFileSync(join(dir, '.git', 'MERGE_HEAD'), `${target}\n`)

    const result = await autosquashRebase(repo.git, commitRef(target))

    expect(result).toMatchObject({ ok: false })
    expect(result.message).toMatch(/in-progress merge/)
  })
})

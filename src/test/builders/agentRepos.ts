/**
 * Repository fixtures for the agent operation tests (`src/operations/agent/`).
 *
 * Thin wrappers over `@gfargo/git-scenarios`: `createTempGitRepo()` costs one
 * git process (identity and signing come from the hermetic global config set
 * up in `src/test/setup/hermeticGitConfig.ts`), and the atoms passed in build
 * the history on top of it.
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { chain, createTempGitRepo, type Step, type TempGitRepo } from '@gfargo/git-scenarios'
import { simpleGit } from 'simple-git'

/**
 * Create a temp repo, apply `steps`, and return the handle with `path`
 * resolved through symlinks (macOS `/var` -> `/private/var`), so it compares
 * equal to the real paths the code under test reports.
 */
export async function createAgentRepo(...steps: Step[]): Promise<TempGitRepo> {
  const repo = await createTempGitRepo()
  await chain(...steps)(repo)
  return { ...repo, path: fs.realpathSync(repo.path) }
}

/**
 * Build a repo with `steps` and move it to `target`, for tests that need the
 * repository at a specific place relative to other directories (allowed-root
 * boundaries, siblings, symlink targets). Returns the real path of `target`.
 * The caller owns `target` and removes it with its parent temp directory.
 */
export async function createAgentRepoAt(target: string, ...steps: Step[]): Promise<string> {
  const repo = await createTempGitRepo()
  await chain(...steps)(repo)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.renameSync(repo.path, target)
  return fs.realpathSync(target)
}

/**
 * A `TempGitRepo` handle for an existing repository, so atoms can run against
 * a repo built by `createAgentRepoAt` (its original handle still points at the
 * pre-move path). git-scenarios has no public way to open a handle on an
 * existing directory, so this re-implements the file helpers; `snapshot` is
 * not supported and `cleanup` is a no-op (the caller owns the directory).
 */
export function atRepoPath(repoPath: string): TempGitRepo {
  const git = simpleGit(repoPath)
  const resolve = (filePath: string) => path.join(repoPath, filePath)
  return {
    path: repoPath,
    git,
    writeFile: async (filePath, content) => {
      fs.mkdirSync(path.dirname(resolve(filePath)), { recursive: true })
      fs.writeFileSync(resolve(filePath), content)
    },
    readFile: async (filePath) => fs.readFileSync(resolve(filePath), 'utf8'),
    exists: async (filePath) => fs.existsSync(resolve(filePath)),
    commitAll: async (message) => {
      await git.add('.')
      await git.commit(message)
    },
    snapshot: () => Promise.reject(new Error('snapshot is not supported on an atRepoPath handle')),
    cleanup: async () => undefined,
  }
}

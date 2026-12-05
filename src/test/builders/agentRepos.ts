/**
 * Repository fixtures for the agent operation tests (`src/operations/agent/`).
 *
 * Thin wrapper over `@gfargo/git-scenarios`: `createTempGitRepo()` costs one
 * git process (identity and signing come from the hermetic global config set
 * up in `src/test/setup/hermeticGitConfig.ts`), and the atoms passed in build
 * the history on top of it. `repo.path` is already canonical (symlinks
 * resolved), so it compares equal to the real paths the code under test
 * reports.
 */
import { chain, createTempGitRepo, type Step, type TempGitRepo } from '@gfargo/git-scenarios'

/** Create a temp repo and apply `steps`. */
export async function createAgentRepo(...steps: Step[]): Promise<TempGitRepo> {
  const repo = await createTempGitRepo()
  await chain(...steps)(repo)
  return repo
}

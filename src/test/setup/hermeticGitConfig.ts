/**
 * Keep the user's own git configuration out of the test run.
 *
 * Many suites create real repositories and commit in them. With a developer's
 * global config in play, `commit.gpgsign=true` makes every one of those commits
 * run gpg, and `release-it`'s `npm test` hook then times out on a busy laptop
 * while CI (which has no signing) stays green.
 *
 * `useHermeticGitConfig` from git-scenarios points git at a throwaway global
 * file (identity, signing off, `init.defaultBranch=main`), skips the system
 * file and clears the variables that redirect git, such as `GIT_DIR` when the
 * suite runs from a hook. It runs as jest's `globalSetup` so every worker and
 * every process a test spawns inherits it. Suites that exercise config or
 * signing set their own `GIT_CONFIG_*` and are unaffected. Set
 * `COCO_TEST_USE_USER_GIT_CONFIG` to run against your own config instead.
 *
 * The library does not delete the file on its own: it returns a `restore()`
 * handle. `globalSetup` and `globalTeardown` run in the same process, so the
 * handle is parked on `globalThis` and `hermeticGitConfigTeardown.ts` calls it.
 * Without that, every jest run left a `git-scenarios-config-*` dir in the OS
 * temp dir.
 */
// Renamed on import: the `use` prefix trips react-hooks/rules-of-hooks, but
// this is a plain function, not a React hook.
import { useHermeticGitConfig as applyHermeticGitConfig } from '@gfargo/git-scenarios'

export const HERMETIC_GIT_CONFIG_HANDLE = Symbol.for('coco.test.hermeticGitConfig')

type HandleHolder = { [HERMETIC_GIT_CONFIG_HANDLE]?: { restore: () => void } }

export default function globalSetup(): void {
  if (process.env.COCO_TEST_USE_USER_GIT_CONFIG) return
  ;(globalThis as HandleHolder)[HERMETIC_GIT_CONFIG_HANDLE] = applyHermeticGitConfig({
    config: {
      'user.name': 'Coco Test',
      'user.email': 'coco-test@example.com',
      'tag.forceSignAnnotated': 'false',
    },
  })
}

export function restoreHermeticGitConfig(): void {
  const holder = globalThis as HandleHolder
  holder[HERMETIC_GIT_CONFIG_HANDLE]?.restore()
  delete holder[HERMETIC_GIT_CONFIG_HANDLE]
}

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
 * every process a test spawns inherits it; the library removes the temp file
 * when the process exits. Suites that exercise config or signing set their
 * own `GIT_CONFIG_*` and are unaffected. Set `COCO_TEST_USE_USER_GIT_CONFIG`
 * to run against your own config instead.
 */
// Renamed on import: the `use` prefix trips react-hooks/rules-of-hooks, but
// this is a plain function, not a React hook.
import { useHermeticGitConfig as applyHermeticGitConfig } from '@gfargo/git-scenarios'

export default function globalSetup(): void {
  if (process.env.COCO_TEST_USE_USER_GIT_CONFIG) return
  applyHermeticGitConfig({
    config: {
      'user.name': 'Coco Test',
      'user.email': 'coco-test@example.com',
      'tag.forceSignAnnotated': 'false',
    },
  })
}

/**
 * Jest `globalTeardown` for `hermeticGitConfig.ts`: removes the throwaway
 * global git config and puts back the git env vars it cleared.
 */
import { restoreHermeticGitConfig } from './hermeticGitConfig'

export default function globalTeardown(): void {
  restoreHermeticGitConfig()
}

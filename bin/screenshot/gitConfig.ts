/**
 * Isolated global git config for a recording.
 *
 * Recordings need `safe.directory = *` so git accepts the temp scenario
 * repos. Writing that with `git config --global` would change the config of
 * whoever runs the pipeline, so each recording gets a throwaway file that the
 * tape exports as `GIT_CONFIG_GLOBAL`. The file includes the real global
 * config, which keeps the commit identity, signing, and aliases available.
 * Any `git config --global` write made inside the recording lands in the
 * throwaway file too.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join, resolve } from 'path'

/**
 * The files git would read as global config, in git's own order (later
 * wins). Setting `GIT_CONFIG_GLOBAL` replaces both defaults, so both have to
 * be included. An already-set `GIT_CONFIG_GLOBAL` is used instead, and an
 * empty one means "no global config".
 */
function resolveGlobalConfigPaths(env: NodeJS.ProcessEnv): string[] {
  if (env.GIT_CONFIG_GLOBAL !== undefined) {
    return env.GIT_CONFIG_GLOBAL ? [resolve(env.GIT_CONFIG_GLOBAL)] : []
  }
  const home = env.HOME || homedir()
  return [
    join(env.XDG_CONFIG_HOME || join(home, '.config'), 'git', 'config'),
    join(home, '.gitconfig'),
  ]
}

function quoteConfigValue(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

export function createIsolatedGitConfig(
  env: NodeJS.ProcessEnv = process.env
): { path: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'coco-gitconfig-'))
  const path = join(dir, 'gitconfig')
  // Git skips include paths that don't exist, so no existence check is needed.
  const includes = resolveGlobalConfigPaths(env).map(
    (file) => `[include]\n\tpath = ${quoteConfigValue(file)}\n`
  )
  writeFileSync(path, `${includes.join('')}[safe]\n\tdirectory = *\n`, 'utf8')
  return { path, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

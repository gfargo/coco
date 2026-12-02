/**
 * Default-command router for `coco` invoked with no positional
 * arguments. Decides where to send the user based on the state of
 * their machine:
 *
 *   ┌─────────────────────────┬─────────────────────┬──────────────┐
 *   │ Config present?         │ In a git repo?      │ Action       │
 *   ├─────────────────────────┼─────────────────────┼──────────────┤
 *   │ No (default-only)       │ —                   │ run `init`   │
 *   │ Yes                     │ Yes (worktree)      │ run `ui`     │
 *   │ Yes                     │ No                  │ run `ws`     │
 *   └─────────────────────────┴─────────────────────┴──────────────┘
 *
 * The pre-existing default — fall through to `commit` — was hostile
 * to first-time users: a fresh install with no config landed
 * straight in the API-key error path, with no hint that `coco init`
 * was the right next step. Routing fresh installs to `init` and
 * configured users to the workstation/UI matches what every other
 * git-aware CLI does (lazygit, tig, gitui all open their TUI on bare
 * invocation).
 *
 * `coco commit` keeps its dedicated subcommand entry so existing
 * scripts (`git aliases`, hook integrations, CI jobs) that call
 * `coco commit` continue to work unchanged.
 *
 * The router is a thin shim — it forwards to the existing handlers
 * via their public exports rather than re-implementing the logic.
 */


import { Arguments } from 'yargs'

import { CommandExitError } from '../lib/utils/commandExit'
import { CommandHandler } from '../lib/types'

import { handler as commitHandler } from './commit/handler'
import { handler as initHandler } from './init/handler'
import { handler as uiHandler } from './ui/handler'
import { handler as workspaceHandler } from './workspace/handler'

import { getConfigSources, loadConfig } from '../lib/config/utils/loadConfig'
import { applyRepoCwd } from './utils/applyRepoFlag'

import { Options } from 'yargs'

import { CommitArgv, options as commitOptions, validateCommitArgv } from './commit/config'
import { InitArgv } from './init/config'
import { UiArgv } from './ui/config'
import { WorkspaceArgv } from './workspace/config'

/**
 * Argv shape the default router receives. Loose-typed because yargs
 * routes everything through the `$0` command's argv contract; we
 * narrow into per-command argv shapes when forwarding.
 */
export interface DefaultRouteOptions {
  interactive: boolean
  verbose: boolean
  version: boolean
  help: boolean
  repo?: string
  cwd?: string
  /**
   * Escape hatch — any user who explicitly wants the legacy
   * "default to commit" behavior can pass `--commit` (or set
   * `COCO_DEFAULT=commit` in their env). Lets script integrations
   * stay unsurprised by the routing change while still letting
   * interactive users land in the more helpful default.
   */
  commit?: boolean
  /** Any `coco commit` flag (`--noDiff`, `-c`, `--append`, ...) can ride along; see COMMIT_FLAG_KEYS. */
  [commitFlag: string]: unknown
}

/**
 * `coco commit` options minus `--interactive`, which is already a global
 * flag. Canonical (long) names only: yargs mirrors aliases onto the same
 * value, so checking these is enough.
 */
export const COMMIT_FLAG_KEYS = Object.keys(commitOptions).filter((key) => key !== 'i')

/**
 * `coco commit`'s options re-registered on the `$0` router so the legacy
 * forms (`coco --noDiff`, `coco -c`, `coco --commit --append x`) parse under
 * strictOptions instead of failing with "Unknown argument". Defaults are
 * stripped so an absent flag stays `undefined` and an explicit one is
 * detectable (see {@link hasCommitFlags}); they're hidden to keep `coco
 * --help` about the router, not a second copy of `coco commit --help`.
 */
export function legacyCommitOptions(): Record<string, Options> {
  return Object.fromEntries(
    COMMIT_FLAG_KEYS.map((key) => {
      const option: Options = { ...commitOptions[key], hidden: true }
      delete option.default
      return [key, option]
    })
  )
}

/** True when the user explicitly passed at least one `coco commit` flag to bare `coco`. */
export function hasCommitFlags(argv: Record<string, unknown>): boolean {
  return COMMIT_FLAG_KEYS.some((key) => argv[key] !== undefined)
}

export type DefaultRouteArgv = Arguments<DefaultRouteOptions>

/**
 * Decision the router makes after probing the user's environment.
 * Exposed for tests so the routing logic stays asserted as data,
 * not as side effects of the dispatcher.
 */
export type DefaultRouteDecision =
  | { kind: 'init'; reason: 'no-config' }
  | { kind: 'ui'; reason: 'config-and-repo' }
  | { kind: 'workspace'; reason: 'config-no-repo' }
  | { kind: 'commit'; reason: 'explicit-flag' | 'env-override' | 'commit-flags' }

/**
 * Pure decision function — given probed signals (whether config
 * exists, whether the current directory is a git repo, whether the
 * user opted into legacy commit-by-default), decides which command
 * to invoke. Kept pure so unit tests can cover every quadrant of
 * the router table without spawning processes.
 *
 * "Config exists" is defined as: the loader detected at least one
 * source beyond `default` — i.e., the user has either a project
 * config, a git config `[coco]` section, an env var, or an XDG
 * config. A pure-defaults run is treated as "never been configured"
 * because `coco init` is the only way to populate any of those
 * sources.
 */
export function decideDefaultRoute(input: {
  hasConfigSource: boolean
  isGitRepo: boolean
  explicitCommit: boolean
  envOverride?: string
  /**
   * The user passed a commit-only flag (`coco --noDiff`). Those flags only
   * mean something to `commit`, so they imply it rather than being dropped
   * on the way to the TUI.
   */
  commitFlags?: boolean
}): DefaultRouteDecision {
  if (input.envOverride === 'commit' || input.explicitCommit) {
    return {
      kind: 'commit',
      reason: input.envOverride === 'commit' ? 'env-override' : 'explicit-flag',
    }
  }
  if (input.commitFlags) {
    return { kind: 'commit', reason: 'commit-flags' }
  }
  if (!input.hasConfigSource) {
    return { kind: 'init', reason: 'no-config' }
  }
  if (input.isGitRepo) {
    return { kind: 'ui', reason: 'config-and-repo' }
  }
  return { kind: 'workspace', reason: 'config-no-repo' }
}

/**
 * Probe whether the cwd (after `--repo` is honored) is inside a git
 * worktree. Tolerant of every error class — a thrown simple-git
 * call should never block the router; it should fall back to
 * "not a repo" so the user lands somewhere sensible (workspace
 * surface) rather than crashing on an empty machine.
 */
async function probeIsGitRepo(): Promise<boolean> {
  try {
    // Lazy-import simple-git so the cold-start path stays fast for
    // users running `coco --help` / `coco doctor` etc.
    const { createSimpleGit } = await import('../lib/simple-git/createSimpleGit')
    const git = createSimpleGit()
    return await git.checkIsRepo()
  } catch {
    return false
  }
}

/**
 * Build a synthetic argv for one of the targeted handlers. Each
 * handler reads its own typed argv contract (`CommitArgv`,
 * `InitArgv`, `UiArgv`, `WorkspaceArgv`) so we can't just spread the
 * raw default argv — we have to project the shared fields and let
 * the handler fill in command-specific defaults.
 *
 * Exported for testing: this is the path bare `coco` takes to the
 * workstation, and it intentionally does NOT set `all` — yargs's
 * `default: true` for `coco ui` never runs here, so the ui→log argv
 * mapping has to re-assert that default (#1169).
 *
 * `interactive` defaults to `true` (the `ui`/`workspace`/`init`
 * routes all expect it), but callers can override it — the legacy
 * `commit` route needs to inherit normal mode resolution instead of
 * being forced into interactive mode (#1442).
 */
export function buildSyntheticArgv<T>(
  argv: DefaultRouteArgv,
  overrides: Partial<{ interactive: boolean }> = {}
): T {
  return ({
    // Spread first so every global flag the user actually passed
    // (json, quiet, and anything else yargs put on `$0`'s argv)
    // reaches the routed-to handler by default. Previously this
    // hand-picked fields and silently dropped `json`/`quiet`, which
    // for the `commit` route flipped `coco --commit --json` (a
    // documented preview-only escape hatch) into a real commit,
    // since commit/handler.ts reads argv.json as that switch (#1877).
    ...argv,
    _: ['$0'],
    interactive: true,
    version: false,
    help: false,
    ...overrides,
  } as unknown) as T
}

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const current = [i]
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost)
    }
    previous = current
  }
  return previous[b.length]
}

/**
 * The error for `coco <word>` when `<word>` isn't a command, or `null` when
 * there is no stray positional. yargs hands an unknown word to the `$0`
 * route as a positional, which used to open the TUI and exit 0, so a typo
 * like `coco comit` in a script looked like success.
 */
export function unknownCommandMessage(
  positionals: ReadonlyArray<string | number>,
  knownCommands: readonly string[],
): string | null {
  const stray = positionals.map(String).filter((token) => token !== '$0')
  if (stray.length === 0) return null
  const word = stray[0]
  const closest = knownCommands
    .map((name) => ({ name, distance: editDistance(word, name) }))
    .filter(({ distance }) => distance <= Math.max(1, Math.floor(word.length / 3)))
    .sort((a, b) => a.distance - b.distance)[0]
  const hint = closest ? `Did you mean \`coco ${closest.name}\`?` : 'Run `coco --help` to see the commands.'
  return `Unknown command: ${word}. ${hint}`
}

/**
 * Default-command handler installed under yargs's `$0` slot. Probes
 * the environment, computes the right route, and forwards to the
 * matching command handler. Falls through to commit if any
 * unexpected error blocks routing — preserves backwards-compat
 * for users on weird setups while still giving newcomers the
 * onboarding path they deserve.
 */
export const defaultRouteHandler: CommandHandler<DefaultRouteArgv> = async (
  argv,
  logger
) => {
  // The `--repo` flag has to land before any probe runs — otherwise
  // we'd sniff the launcher's cwd instead of the targeted repo.
  applyRepoCwd(argv)

  // Trigger a config load so `getConfigSources()` returns the active
  // source list. We discard the config object — the decision only
  // cares about which sources contributed.
  void loadConfig(argv)
  const sources = getConfigSources()
  const hasConfigSource = sources.some((source) => source.source !== 'default')

  const isGitRepo = await probeIsGitRepo()

  const decision = decideDefaultRoute({
    hasConfigSource,
    isGitRepo,
    explicitCommit: Boolean(argv.commit),
    commitFlags: hasCommitFlags(argv),
    envOverride: process.env.COCO_DEFAULT,
  })

  switch (decision.kind) {
    case 'init':
      // Friendly hint before the wizard kicks in — sets expectations
      // that the user is being walked through setup, not silently
      // routed to a different command.
      logger.log('No coco config detected — running `coco init` to set up your provider + key.', { color: 'cyan' })
      logger.log('')
      await initHandler(buildSyntheticArgv<InitArgv>(argv), logger)
      return
    case 'ui':
      await uiHandler(buildSyntheticArgv<UiArgv>(argv), logger)
      return
    case 'workspace':
      await workspaceHandler(buildSyntheticArgv<WorkspaceArgv>(argv), logger)
      return
    case 'commit':
    default:
      // Don't force interactive mode here — the legacy escape hatch
      // promises scripts the same stdout-by-default behavior as
      // `coco commit`, so let commitHandler's own
      // `argv.interactive || isInteractive(config)` resolution decide (#1442).
      // Pass the flag through unset: `undefined` means "use the configured
      // mode", while `false` would override it like `--no-interactive`.
      const commitArgv = buildSyntheticArgv<CommitArgv>(argv, { interactive: argv.interactive as boolean })
      // This route skips `coco commit`'s yargs builder, so re-apply its
      // cross-flag rules (e.g. `--apply` requires `--split`).
      validateCommitArgv(commitArgv)
      await commitHandler(commitArgv, logger)
      return
  }
}

/**
 * Re-export `CommandExitError` so callers (tests, the launcher) can
 * import the router and the exit shape from one place without
 * crossing into `lib/utils`.
 */
export { CommandExitError }

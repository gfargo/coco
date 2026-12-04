#!/usr/bin/env node
import yargs, { type Argv } from 'yargs'
import agent from './commands/agent'
import amend from './commands/amend'
import blame from './commands/blame'
import cache from './commands/cache'
import changelog from './commands/changelog'
import commit from './commands/commit'
import configCmd from './commands/config'
import doctor from './commands/doctor'
import hooks from './commands/hooks'
import init from './commands/init'
import issues from './commands/issues'
import lint from './commands/lint'
import log from './commands/log'
import mcp from './commands/mcp'
import prCreate from './commands/prCreate'
import prs from './commands/prs'
import recap from './commands/recap'
import resolve from './commands/resolve'
import review from './commands/review'
import stack from './commands/stack'
import ui from './commands/ui'
import watch from './commands/watch'
import workspace from './commands/workspace'

import { AgentCommandOptions } from './commands/agent/config'
import { AmendOptions } from './commands/amend/config'
import { BlameOptions } from './commands/blame/config'
import { CacheOptions } from './commands/cache/config'
import { ChangelogOptions } from './commands/changelog/config'
import { CommitOptions } from './commands/commit/config'
import { ConfigOptions as ConfigCmdOptions } from './commands/config/config'
import {
  CommandExitError,
  defaultRouteHandler,
  legacyCommitOptions,
  unknownCommandMessage,
  type DefaultRouteArgv,
} from './commands/defaultRouter'
import { DoctorOptions } from './commands/doctor/config'
import { HooksOptions } from './commands/hooks/config'
import { InitOptions } from './commands/init/config'
import { IssuesOptions } from './commands/issues/config'
import { LintOptions } from './commands/lint/config'
import { LogOptions } from './commands/log/config'
import { McpOptions } from './commands/mcp/config'
import { PrCreateOptions } from './commands/prCreate/config'
import { PrsOptions } from './commands/prs/config'
import { RecapOptions } from './commands/recap/config'
import { ResolveOptions } from './commands/resolve/config'
import { ReviewOptions } from './commands/review/config'
import { StackOptions } from './commands/stack/config'
import { UiOptions } from './commands/ui/config'
import { WatchOptions } from './commands/watch/config'
import { WorkspaceOptions } from './commands/workspace/config'
import { Config } from './lib/config/types'
import * as types from './lib/types'
import { handleFatalError } from './lib/ui/handleFatalError'
import { getCommandUsageHeader } from './lib/ui/helpers'
import { normalizeNegatedFlags } from './lib/ui/negatedFlags'
import { formatUsageFailure, rejectNaN, USAGE_EXIT_CODE, UsageError } from './lib/ui/usageFailure'
import { applyColorChoice, resolveColorChoice } from './lib/ui/colorMode'
import { emitVersionJson } from './lib/ui/versionInfo'
import commandExecutor from './lib/utils/commandExecutor'
import { exitQuietlyOnBrokenPipe } from './lib/utils/brokenPipe'

/**
 * Subcommand `--help` opens with the usage line and the command's own
 * description (design review 2026-12). Applied here, where each command's
 * `desc` is in hand, after the command's builder has set its options.
 */
function withCommandHelp(cmd: { command: string | readonly string[]; desc: string; builder: (yargs: Argv) => unknown }) {
  return (yargs: Argv) => {
    const built = (cmd.builder(yargs) as Argv).usage(getCommandUsageHeader(cmd.command, cmd.desc))
    // The command's own options first, then the flags every command
    // inherits under their own heading, so the globals don't crowd them.
    // `getOptions()` exists at runtime but isn't in the public Argv type.
    const options = (
      built as unknown as {
        getOptions: () => { key: Record<string, unknown>; alias: Record<string, string[]>; number: string[] }
      }
    ).getOptions()
    const globalNames = new Set(GLOBAL_OPTION_KEYS.flatMap((key) => [key, ...(options.alias[key] || [])]))
    const isGlobal = (key: string) =>
      globalNames.has(key) || (options.alias[key] || []).some((alias) => globalNames.has(alias))
    // One entry per option: an alias of a key already listed would print
    // the option twice.
    const own: string[] = []
    const listed = new Set<string>()
    for (const key of Object.keys(options.key)) {
      if (isGlobal(key) || listed.has(key)) continue
      own.push(key)
      listed.add(key)
      for (const alias of options.alias[key] || []) listed.add(alias)
    }
    // A non-numeric value for a number flag is a usage error, not NaN.
    for (const key of own) {
      if (options.number.includes(key)) built.coerce(key, rejectNaN(key))
    }
    return built.group(own, 'Options:').group([...GLOBAL_OPTION_KEYS], 'Global options:')
  }
}

const GLOBAL_OPTION_KEYS: readonly string[] = ['repo', 'verbose', 'quiet', 'json', 'color', 'ascii', 'help', 'version']

const y = yargs()

y.scriptName('coco')

// Global `--repo <dir>` (alias `--cwd`) — every subcommand inherits
// it. The shared `applyRepoFlag` helper handlers call up-front
// chdir's to this directory + binds the simple-git instance so every
// downstream read (config lookup, simple-git baseDir, commitlint
// discovery) sees the same root. Lets users / scripts / editor
// integrations target arbitrary repos without `cd`-ing first.
y.option('repo', {
  type: 'string',
  alias: 'cwd',
  description: 'Target a specific repository directory instead of the current working directory.',
  global: true,
})

// Global `--verbose` (alias `-v`) — every subcommand inherits it.
// Flips `argv.verbose: true` so `commandExecutor` and `Logger` print
// stack traces / debug spans. Previously only settable via the
// `COCO_VERBOSE=true` env var or `coco.verbose` git/json config —
// `BaseArgvOptions.verbose` was typed but never declared as a yargs
// option, so passing `--verbose` from the CLI was a silent no-op.
y.option('verbose', {
  type: 'boolean',
  alias: 'v',
  description: 'Print verbose diagnostic output (stack traces on errors, debug spans).',
  global: true,
})

// Global `--quiet` (alias `-q`) — silences coco's chrome (banners, status
// lines, spinners) by flipping the Logger into silent mode. Results still
// reach stdout: `handleResult`'s stdout path and `emitJson` write to
// `process.stdout` directly, independent of the logger.
y.option('quiet', {
  type: 'boolean',
  alias: 'q',
  description: 'Suppress non-error status output. Results (and --json) still print to stdout.',
  default: false,
  global: true,
})

// Global `--json` — declared globally so it's a recognized, documented flag
// on every command. Commands that produce structured output (issues, prs,
// log, changelog, recap, review, commit) read `argv.json` and emit via
// `emitJson`.
y.option('json', {
  type: 'boolean',
  description: 'Emit machine-readable JSON to stdout (supported commands only).',
  default: false,
  global: true,
})

// Global `--ascii` — forces the workstation TUI (`coco ui`, `coco log -i`,
// `coco workspace`) into ASCII-only rendering. Auto-detected from the
// locale / TERM / COCO_ASCII env var when unset (see
// `workstation/chrome/asciiMode.ts`); the flag is for terminals that slip
// past detection or users who just want it on.
// Global `--color` / `--no-color`. Applied in `main()` from the raw args
// (see `lib/ui/colorMode.ts`); declared here so yargs accepts and documents it.
y.option('color', {
  type: 'boolean',
  description: 'Colorize output. --no-color (or NO_COLOR) turns it off; default: auto.',
  global: true,
})

y.option('ascii', {
  type: 'boolean',
  description: 'Render the TUI with ASCII-only glyphs (for non-UTF-8 terminals).',
  global: true,
})

// `$0` (no positional args) routes through the smart default router
// rather than aliasing directly to `coco commit`. The router probes
// the user's environment (config presence, git-repo presence) and
// forwards to `init` / `ui` / `workspace` / `commit` based on which
// of those is most likely to be helpful. Mirrors what other modern
// git-aware CLIs do (lazygit / tig / gitui) — fresh installs land in
// a setup wizard, configured users land in the TUI, scripts that
// rely on `coco commit` keep their dedicated subcommand entry.
y.command<DefaultRouteArgv>(
  '$0',
  'Smart entry point — routes to init / ui / workspace / commit based on your environment.',
  (yargs) => yargs
    .option('commit', {
      type: 'boolean',
      description: 'Force the legacy default — run `coco commit` regardless of routing.',
      default: false,
    })
    // Legacy forms like `coco --noDiff` / `coco -c` still reach `commit`.
    .options(legacyCommitOptions()),
  // `commandExecutor` wraps every command with config loading, error
  // formatting, and exit-code handling. The router is a regular
  // command so it lights up the same plumbing for free.
  commandExecutor<DefaultRouteArgv>(async (argv, logger) => {
    // A word yargs didn't match lands here as a positional. Fail with a
    // usage error instead of opening the TUI and exiting 0.
    const unknown = unknownCommandMessage(argv._, [
      ...FISH_COMPLETION_SUBCOMMANDS.map(({ name }) => name),
      'completion',
    ])
    if (unknown) {
      process.stderr.write(`${unknown}\n`)
      throw new CommandExitError(2, unknown)
    }
    await defaultRouteHandler(argv, logger)
  })
)

y.command<AgentCommandOptions>(
  agent.command,
  agent.desc,
  withCommandHelp(agent),
  agent.handler
)

y.command<McpOptions>(
  mcp.command,
  mcp.desc,
  withCommandHelp(mcp),
  mcp.handler
)

y.command<CommitOptions>(
  commit.command,
  commit.desc,
  withCommandHelp(commit),
  commit.handler
)

y.command<AmendOptions>(
  amend.command,
  amend.desc,
  withCommandHelp(amend),
  amend.handler
)

y.command<ChangelogOptions>(
  changelog.command,
  changelog.desc,
  withCommandHelp(changelog),
  changelog.handler
)

y.command<RecapOptions>(
  recap.command,
  recap.desc,
  withCommandHelp(recap),
  recap.handler
)

y.command<ReviewOptions>(
  review.command,
  review.desc,
  withCommandHelp(review),
  review.handler
)

y.command<ResolveOptions>(
  resolve.command,
  resolve.desc,
  withCommandHelp(resolve),
  resolve.handler
)

y.command<InitOptions>(
  init.command,
  init.desc,
  withCommandHelp(init),
  init.handler
)

y.command<DoctorOptions>(
  doctor.command,
  doctor.desc,
  withCommandHelp(doctor),
  doctor.handler
)

y.command<LogOptions>(
  log.command,
  log.desc,
  withCommandHelp(log),
  log.handler
)

y.command<BlameOptions>(
  blame.command,
  blame.desc,
  withCommandHelp(blame),
  blame.handler
)

y.command<LintOptions>(
  lint.command,
  lint.desc,
  withCommandHelp(lint),
  lint.handler
)

y.command<UiOptions>(
  ui.command,
  ui.desc,
  withCommandHelp(ui),
  ui.handler
)

y.command<WorkspaceOptions>(
  workspace.command,
  workspace.desc,
  withCommandHelp(workspace),
  workspace.handler
)

y.command<WatchOptions>(
  watch.command,
  watch.desc,
  withCommandHelp(watch),
  watch.handler
)

y.command<CacheOptions>(
  cache.command,
  cache.desc,
  withCommandHelp(cache),
  cache.handler
)

y.command<ConfigCmdOptions>(
  configCmd.command,
  configCmd.desc,
  withCommandHelp(configCmd),
  configCmd.handler
)

y.command<HooksOptions>(
  hooks.command,
  hooks.desc,
  withCommandHelp(hooks),
  hooks.handler
)

y.command<IssuesOptions>(
  issues.command,
  issues.desc,
  withCommandHelp(issues),
  issues.handler
)

y.command<PrCreateOptions>(
  prCreate.command,
  prCreate.desc,
  withCommandHelp(prCreate),
  prCreate.handler
)

y.command<PrsOptions>(
  prs.command,
  prs.desc,
  withCommandHelp(prs),
  prs.handler
)

y.command<StackOptions>(
  stack.command,
  stack.desc,
  withCommandHelp(stack),
  stack.handler
)

// #1587 — shell completions. yargs generates bash/zsh scripts natively
// (auto-detected from $SHELL at generation time) and answers
// `--get-yargs-completions` for live tab-completion in both. Fish has
// no yargs template, so `coco completion fish` is special-cased below
// to print a static script covering subcommands + global flags —
// intercepted before `y.parse()` runs so it can't collide with yargs'
// own hidden `completion` command.
y.completion(
  'completion',
  'Generate a shell completion script. Auto-detects bash/zsh from $SHELL; run `coco completion fish` for Fish.'
)

const FISH_COMPLETION_SUBCOMMANDS: Array<{ name: string; desc: string }> = [
  { name: firstCommandToken(agent.command), desc: agent.desc },
  { name: firstCommandToken(mcp.command), desc: mcp.desc },
  { name: firstCommandToken(commit.command), desc: commit.desc },
  { name: firstCommandToken(amend.command), desc: amend.desc },
  { name: firstCommandToken(changelog.command), desc: changelog.desc },
  { name: firstCommandToken(recap.command), desc: recap.desc },
  { name: firstCommandToken(review.command), desc: review.desc },
  { name: firstCommandToken(resolve.command), desc: resolve.desc },
  { name: firstCommandToken(init.command), desc: init.desc },
  { name: firstCommandToken(doctor.command), desc: doctor.desc },
  { name: firstCommandToken(log.command), desc: log.desc },
  { name: firstCommandToken(blame.command), desc: blame.desc },
  { name: firstCommandToken(lint.command), desc: lint.desc },
  { name: firstCommandToken(ui.command), desc: ui.desc },
  { name: firstCommandToken(watch.command), desc: watch.desc },
  { name: firstCommandToken(workspace.command), desc: workspace.desc },
  { name: firstCommandToken(cache.command), desc: cache.desc },
  { name: firstCommandToken(configCmd.command), desc: configCmd.desc },
  { name: firstCommandToken(hooks.command), desc: hooks.desc },
  { name: firstCommandToken(issues.command), desc: issues.desc },
  { name: firstCommandToken(prCreate.command), desc: prCreate.desc },
  { name: firstCommandToken(prs.command), desc: prs.desc },
  { name: firstCommandToken(stack.command), desc: stack.desc },
]

const DOCS_URL = 'https://github.com/gfargo/coco/wiki/Command-Reference'

const KNOWN_COMMANDS = [...FISH_COMPLETION_SUBCOMMANDS.map(({ name }) => name), 'completion']

const FISH_COMPLETION_GLOBAL_FLAGS: Array<{ name: string; desc: string }> = [
  { name: 'repo', desc: 'Target a specific repository directory instead of the current working directory.' },
  { name: 'verbose', desc: 'Print verbose diagnostic output.' },
  { name: 'quiet', desc: 'Suppress non-error status output.' },
  { name: 'json', desc: 'Emit machine-readable JSON to stdout (supported commands only).' },
  { name: 'no-color', desc: 'Turn off colored output.' },
  { name: 'ascii', desc: 'Render the TUI with ASCII-only glyphs (for non-UTF-8 terminals).' },
  { name: 'help', desc: 'Show help.' },
]

function firstCommandToken(command: string | readonly string[]): string {
  const first = Array.isArray(command) ? command[0] : (command as string)
  return first.split(' ')[0]
}

function fishCompletionArgTriggered(rawArgs: string[]): boolean {
  if (rawArgs[0] !== 'completion') return false
  const rest = rawArgs.slice(1)
  return rest.includes('fish') || rest.includes('--shell=fish') ||
    (rest.includes('--shell') && rest[rest.indexOf('--shell') + 1] === 'fish')
}

// `coco --version --json` short-circuits before yargs too — yargs owns plain
// `--version` (prints the bare version string via its built-in handler, left
// untouched) and doesn't support combining it with another flag, so the JSON
// form is handled as its own static path rather than fighting yargs for it.
// `-V` is intentionally not checked here: yargs doesn't register it as a
// `--version` alias, so plain `coco -V` isn't a version flag either — treating
// it as one here would make `-V --json` behave differently from `-V` alone.
function versionJsonTriggered(rawArgs: string[]): boolean {
  const hasVersionFlag = rawArgs.includes('--version')
  const hasJsonFlag = rawArgs.includes('--json')
  return hasVersionFlag && hasJsonFlag
}

// Escapes backslashes BEFORE quotes — reversing the order would let a
// description ending in a backslash consume the closing quote's own escape
// (`foo\` -> `"foo\"` reads as unterminated to fish), breaking out of the
// quoted string.
function fishQuoteEscape(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function generateFishCompletionScript(): string {
  const subcommandLines = FISH_COMPLETION_SUBCOMMANDS
    .map(({ name, desc }) =>
      `complete -c coco -n "__fish_use_subcommand" -a "${name}" -d "${fishQuoteEscape(desc)}"`
    )
    .join('\n')
  const flagLines = FISH_COMPLETION_GLOBAL_FLAGS
    .map(({ name, desc }) => `complete -c coco -l ${name} -d "${fishQuoteEscape(desc)}"`)
    .join('\n')

  return `###-begin-coco-completions-###
#
# coco fish completion script
#
# Installation: coco completion fish > ~/.config/fish/completions/coco.fish
#
# Static subcommand + global-flag completion (no live --get-yargs-completions
# support, unlike the bash/zsh scripts from \`coco completion\`).
${subcommandLines}
${flagLines}
###-end-coco-completions-###
`
}

// `COCO_PREFETCH` hook (#933 phase 3). When set, downloads any
// requested lazy-load tree-sitter parsers into the user's cache
// dir before yargs hands control to a subcommand. No-op when
// unset, so the typical CLI path pays zero overhead.
//
// Errors here are non-fatal: a failed download prints a warning
// to stderr; the subcommand still runs (just with the regex
// fallback for that language).
import { runPrefetchFromEnv } from './lib/parsers/default/__tree_sitter__/prefetch'

async function main(): Promise<void> {
  // `--no-verify` / `--no-diff` / `--no-merges` would otherwise parse as
  // negations of flags that don't exist.
  const rawArgs = normalizeNegatedFlags(process.argv.slice(2))
  exitQuietlyOnBrokenPipe(process.stdout)
  // Before anything prints, so help and usage errors honor it too.
  applyColorChoice(resolveColorChoice(rawArgs, process.env))

  // `coco completion fish` short-circuits before yargs ever parses —
  // yargs' own hidden `completion` command only knows the bash/zsh
  // templates, so this is handled as a distinct, static code path
  // rather than fighting yargs for control of its own command.
  if (fishCompletionArgTriggered(rawArgs)) {
    process.stdout.write(generateFishCompletionScript())
    return
  }

  // `--version --json` is likewise handled before yargs sees it — plain
  // `--version` keeps yargs' own bare-string behavior unchanged.
  if (versionJsonTriggered(rawArgs)) {
    emitVersionJson()
    return
  }

  await runPrefetchFromEnv()
  // .strictOptions() rejects unknown option names (e.g. `--interactve` typos)
  // with a clear "Unknown argument" error and non-zero exit. We use
  // .strictOptions() rather than .strict() so that positional arguments
  // (e.g. `cache <subcommand>`) are still accepted.
  // --no-<flag> negations of declared booleans are automatically allowed by
  // yargs and are not affected by this setting.
  // Usage errors print one line plus a pointer to the command's help and
  // exit 2, instead of the full help screen and exit 1 (design review
  // 2026-12). Errors thrown by a handler are not usage errors; rethrow them
  // to the existing handling.
  y.fail((message, error) => {
    // yargs wraps a throwing `coerce` in its own YError; handler errors
    // never carry that name.
    if (error instanceof UsageError || error?.name === 'YError') message = error.message
    else if (error) throw error
    process.stderr.write(`${formatUsageFailure(message || 'Invalid arguments', rawArgs, KNOWN_COMMANDS)}\n`)
    throw new CommandExitError(USAGE_EXIT_CODE, message || 'usage error')
  })
  y
    .strictOptions()
    .help()
    .alias('h', 'help')
    .example('coco', 'Open the TUI (or setup on first run)')
    .example('coco commit', 'Write a commit message for the staged changes')
    .example('coco changelog > CHANGELOG.md', 'Write a changelog for the current branch to a file')
    .epilogue(`Docs: ${DOCS_URL}`)
    .parse(rawArgs)
}

main().catch((error) => {
  process.exit(handleFatalError(error))
})

export {
  agent,
  blame,
  cache,
  changelog,
  commit,
  type Config,
  configCmd,
  doctor,
  hooks,
  init,
  issues,
  log,
  mcp,
  prs,
  recap,
  types,
  ui,
  workspace,
}

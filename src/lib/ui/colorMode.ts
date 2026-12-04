/**
 * Color for the plain CLI (design review 2026-12). chalk 4's color
 * detection (supports-color 7) doesn't read `NO_COLOR`, and `--no-color`
 * was rejected as an unknown argument, so neither turned color off outside
 * the TUI. The TUI already honors `NO_COLOR`, `FORCE_COLOR=0` and
 * `TERM=dumb` through its own theme.
 */
import chalk from 'chalk'

export type ColorChoice = 'off' | 'on' | 'auto'

/** What the flags and environment ask for; the last of `--color` / `--no-color` wins. */
export function resolveColorChoice(rawArgs: readonly string[], env: NodeJS.ProcessEnv): ColorChoice {
  let flag: ColorChoice | undefined
  for (const arg of rawArgs) {
    if (arg === '--') break
    if (arg === '--no-color' || arg === '--color=false') flag = 'off'
    else if (arg === '--color' || arg === '--color=true') flag = 'on'
  }
  if (flag) return flag
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') return 'off'
  if (env.FORCE_COLOR === '0' || env.TERM === 'dumb') return 'off'
  return 'auto'
}

/**
 * Applies the choice to chalk, and mirrors `--no-color` into `NO_COLOR` so
 * the TUI and any child process that honors it agree.
 */
export function applyColorChoice(choice: ColorChoice, env: NodeJS.ProcessEnv = process.env): void {
  if (choice === 'off') {
    chalk.level = 0
    env.NO_COLOR = '1'
    // Node warns when a child sees both; the explicit "off" wins.
    delete env.FORCE_COLOR
  } else if (choice === 'on' && chalk.level === 0) {
    chalk.level = 1
  }
}

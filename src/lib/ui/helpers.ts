import chalk from 'chalk'
import { BUILD_VERSION } from '../buildInfo'
import { loadConfig } from '../config/utils/loadConfig'

export const isInteractive = (config: ReturnType<typeof loadConfig>) => {
  return config?.mode === 'interactive' || !!config?.interactive
}

export type TerminalStreams = {
  stdin?: { isTTY?: boolean }
  stdout?: { isTTY?: boolean }
  env?: Record<string, string | undefined>
}

const isCiEnv = (value: string | undefined): boolean =>
  value !== undefined && value !== '' && value !== '0' && value.toLowerCase() !== 'false'

/** True when stdin and stdout are both a terminal and `CI` isn't set. */
export const isInteractiveTerminal = ({
  stdin = process.stdin,
  stdout = process.stdout,
  env = process.env,
}: TerminalStreams = {}): boolean => Boolean(stdin?.isTTY && stdout?.isTTY) && !isCiEnv(env.CI)

/**
 * Whether a command should prompt. An explicit `-i` or `--no-interactive`
 * wins. Otherwise `mode: 'interactive'` applies only in a terminal, so
 * `coco changelog > CHANGELOG.md` writes the changelog instead of the logo
 * and a prompt nobody can answer.
 */
export const resolveInteractive = (
  flag: boolean | undefined,
  config: ReturnType<typeof loadConfig>,
  terminal?: TerminalStreams,
): boolean => {
  if (flag !== undefined) return flag
  return isInteractive(config) && isInteractiveTerminal(terminal)
}

export const SEPERATOR = chalk.blue('─────────────')
export const DIVIDER = chalk.dim(`\\`)

export const LOGO = chalk.green(
  `┌──────┐
│┏┏┓┏┏┓│
│┗┗┛┗┗┛│
└──────┘`
)

export const LOGO_SMALL = chalk.green(
  `┌────┐
│coco│
└────┘`
)

export const bannerWithHeader = (banner: string) => {
  return chalk.green(`┌────┐
│coco│ ${banner}
└────┘`)
}

export const USAGE_BANNER = chalk.green(
  `${LOGO}
${BUILD_VERSION ? chalk.bgGreen(`\xa0v${BUILD_VERSION}\xa0`) : ''}
`
)

/**
 * Header for a subcommand's `--help`: the usage line, then the command's
 * description. It used to open with the 6-line logo and left the
 * description out (design review 2026-12).
 */
export const getCommandUsageHeader = (command: string | readonly string[], description?: string) => {
  const spec = Array.isArray(command) ? command[0] : command
  const usage = `Usage: $0 ${chalk.greenBright(spec)} [options]`
  return description ? `${usage}\n\n${description}` : usage
}

export const CONFIG_ALREADY_EXISTS = (path: string) => {
  return `existing config found in '${path}', do you want to override it?`
}

const severityColors = [
  chalk.greenBright, // 1
  chalk.green, // 2
  chalk.cyan, // 3
  chalk.yellowBright, // 4
  chalk.yellow, // 5
  chalk.bgYellow, // 6
  chalk.red, // 7
  chalk.redBright, // 8
  chalk.bgRed, // 9
  chalk.bgRedBright, // 10
]

export const severityColor = (severity: number) => {
  return severityColors[Math.min(severity - 1, severityColors.length - 1)]
}

export const statusColor = (status: string) => {
  switch (status) {
    case 'completed':
      return chalk.green
    case 'skipped':
      return chalk.yellow
    case 'omitted':
      return chalk.red
    default:
      return chalk.blue
  }
}

export const hotKey = (key: string) => chalk.dim(`(${key})`)

/**
 * One-line usage errors (design review 2026-12). yargs' default failure
 * printed the whole help screen (about 40 lines) before the actual message
 * and exited 1, the same code as a crash. A script can't tell a typo'd
 * flag from a failed run that way, and a person has to scroll up to find
 * what went wrong.
 */

/** Exit code for a usage error, the conventional value (`EX_USAGE`-style 2). */
export const USAGE_EXIT_CODE = 2

/**
 * The command the user was running, for the "--help" pointer: the first
 * positional that names a known command, or undefined for a top-level
 * failure.
 */
export function usageCommand(rawArgs: readonly string[], knownCommands: readonly string[]): string | undefined {
  for (const arg of rawArgs) {
    if (arg === '--') break
    if (arg.startsWith('-')) continue
    return knownCommands.includes(arg) ? arg : undefined
  }
  return undefined
}

export function formatUsageFailure(
  message: string,
  rawArgs: readonly string[],
  knownCommands: readonly string[]
): string {
  const command = usageCommand(rawArgs, knownCommands)
  const helpCommand = command ? `coco ${command} --help` : 'coco --help'
  return `coco: ${message.trim()}\nRun \`${helpCommand}\` for usage.`
}

/**
 * Flags whose canonical name starts with "no" (`noVerify`, `noDiff`,
 * `noMerges`). yargs treats `--no-verify` as the negation of a `verify`
 * flag, so the git-style spelling failed with "Unknown argument: verify"
 * (or, for `log`, quietly set the unrelated `merges` flag to false) while
 * only the camelCase `--noVerify` worked.
 *
 * Rewriting the token before yargs parses it keeps boolean negation for
 * every other flag (`--no-color`, `--no-interactive`) intact.
 */
export const NEGATED_FLAG_KEYS = ['noVerify', 'noDiff', 'noMerges'] as const

function toKebab(key: string): string {
  return key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)
}

const KEBAB_TO_CAMEL: ReadonlyMap<string, string> = new Map(
  NEGATED_FLAG_KEYS.map((key) => [`--${toKebab(key)}`, `--${key}`])
)

/**
 * Maps `--no-verify` to `--noVerify` (and `--no-verify=false` to
 * `--noVerify=false`) for the keys above. Tokens after `--` are left alone.
 */
export function normalizeNegatedFlags(rawArgs: readonly string[]): string[] {
  const out: string[] = []
  let passthrough = false
  for (const arg of rawArgs) {
    if (passthrough || arg === '--') {
      passthrough = true
      out.push(arg)
      continue
    }
    const eq = arg.indexOf('=')
    const name = eq === -1 ? arg : arg.slice(0, eq)
    const camel = KEBAB_TO_CAMEL.get(name)
    out.push(camel ? camel + (eq === -1 ? '' : arg.slice(eq)) : arg)
  }
  return out
}

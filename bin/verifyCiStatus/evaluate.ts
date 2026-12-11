// Pure logic for `bin/verifyCiStatus.ts`, kept apart from the script so jest
// (which compiles tests to CommonJS) can import it without `import.meta`.

/** Jobs in `.github/workflows/ci.yml` that must have passed on the commit. */
export const REQUIRED_CHECKS = ['Quality & package', 'Tests & coverage'] as const

const PASSING = new Set(['success', 'skipped', 'neutral'])

export type CheckRun = {
  id: number
  name: string
  status: string
  conclusion: string | null
}

export type CiVerdict =
  | { state: 'pass' }
  | { state: 'pending'; pending: string[] }
  | { state: 'fail'; reasons: string[] }

/** Keep the latest run of each check name (re-runs add a new check run). */
export function latestRuns(runs: CheckRun[]): CheckRun[] {
  const byName = new Map<string, CheckRun>()
  for (const run of runs) {
    const seen = byName.get(run.name)
    if (!seen || run.id > seen.id) byName.set(run.name, run)
  }
  return [...byName.values()]
}

export function evaluateChecks(runs: CheckRun[], required: readonly string[] = REQUIRED_CHECKS): CiVerdict {
  const latest = latestRuns(runs)
  const reasons: string[] = []
  const pending: string[] = []

  for (const run of latest) {
    if (run.status !== 'completed') pending.push(run.name)
    else if (!PASSING.has(run.conclusion ?? '')) reasons.push(`${run.name}: ${run.conclusion ?? 'no conclusion'}`)
  }
  for (const name of required) {
    const run = latest.find((r) => r.name === name)
    if (!run) pending.push(name)
    else if (run.status === 'completed' && run.conclusion !== 'success') {
      if (!reasons.some((r) => r.startsWith(`${name}:`))) reasons.push(`${name}: ${run.conclusion ?? 'no conclusion'}`)
    }
  }

  if (reasons.length > 0) return { state: 'fail', reasons }
  if (pending.length > 0) return { state: 'pending', pending: [...new Set(pending)] }
  return { state: 'pass' }
}

export function parseTimeoutMinutes(argv: string[]): number {
  const i = argv.indexOf('--timeout')
  if (i === -1) return 20
  const value = Number(argv[i + 1])
  if (!Number.isFinite(value) || value < 0) throw new Error(`--timeout needs a number of minutes, got "${argv[i + 1]}"`)
  return value
}

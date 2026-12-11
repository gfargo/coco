#!/usr/bin/env tsx
// Release gate: refuse to cut a release unless GitHub CI passed on the exact
// commit being released.
//
// This replaces running the full jest suite on the release machine. That
// machine also hosts self-hosted Actions runners, and under their load the
// git-heavy integration suites timed out (load average 200+ on 10 cores) even
// though the same commit was green in CI. CI runs the full suite on every push
// to main, so the release checks that result instead of repeating it.
//
//   tsx bin/verifyCiStatus.ts                 # wait up to 20 min for pending checks
//   tsx bin/verifyCiStatus.ts --timeout 0     # fail at once if anything is pending
//
// Requires the GitHub CLI (`gh`), signed in. Exit 0 when every required check
// passed and nothing failed; non-zero (with the reason) otherwise.
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { evaluateChecks, parseTimeoutMinutes, REQUIRED_CHECKS, type CheckRun } from './verifyCiStatus/evaluate'

function sh(cmd: string, args: string[]): string {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function fetchRuns(repo: string, sha: string): CheckRun[] {
  const out = sh('gh', [
    'api',
    '--paginate',
    `repos/${repo}/commits/${sha}/check-runs`,
    '--jq',
    '.check_runs[] | {id, name, status, conclusion}',
  ])
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as CheckRun)
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function main(): Promise<void> {
  const log = (m: string) => process.stdout.write(`${m}\n`)
  const die = (m: string): never => {
    process.stderr.write(`\n✗ ${m}\n`)
    process.exit(1)
  }

  const timeoutMinutes = parseTimeoutMinutes(process.argv.slice(2))

  const sha = sh('git', ['rev-parse', 'HEAD'])
  let upstream = ''
  try {
    upstream = sh('git', ['rev-parse', '@{u}'])
  } catch {
    die('HEAD has no upstream branch, so CI cannot have run on it.')
  }
  if (sha !== upstream) die(`HEAD (${sha.slice(0, 8)}) is not what is pushed (${upstream.slice(0, 8)}). Push or pull first; CI only ran on the pushed commit.`)
  if (sh('git', ['status', '--porcelain']) !== '') die('The working tree has changes that CI did not test. Commit, stash or discard them first.')

  let repo = ''
  try {
    repo = sh('gh', ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'])
  } catch {
    die('The GitHub CLI (gh) is missing or not signed in. Install it and run `gh auth login`.')
  }

  const deadline = Date.now() + timeoutMinutes * 60_000
  log(`Checking CI on ${repo}@${sha.slice(0, 8)} (required: ${REQUIRED_CHECKS.join(', ')})`)
  for (;;) {
    const verdict = evaluateChecks(fetchRuns(repo, sha))
    if (verdict.state === 'pass') {
      log('✓ CI passed on this commit.')
      return
    }
    if (verdict.state === 'fail') die(`CI did not pass on ${sha.slice(0, 8)}:\n  ${verdict.reasons.join('\n  ')}`)
    if (verdict.state === 'pending' && Date.now() >= deadline) {
      die(`CI has not finished on ${sha.slice(0, 8)} (waiting on: ${verdict.pending.join(', ')}). Re-run the release once it has.`)
    }
    if (verdict.state === 'pending') log(`… waiting on: ${verdict.pending.join(', ')}`)
    await sleep(30_000)
  }
}

if (fileURLToPath(import.meta.url) === path.resolve(process.argv[1] ?? '')) {
  main().catch((error: unknown) => {
    process.stderr.write(`\n✗ ${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  })
}

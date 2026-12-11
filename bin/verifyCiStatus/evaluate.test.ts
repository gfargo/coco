import { evaluateChecks, latestRuns, parseTimeoutMinutes, type CheckRun } from './evaluate'

let nextId = 1
function run(name: string, conclusion: string | null, status = 'completed', id = nextId++): CheckRun {
  return { id, name, status, conclusion }
}

const greenRequired = () => [run('Quality & package', 'success'), run('Tests & coverage', 'success')]

describe('evaluateChecks', () => {
  it('passes when the required checks succeeded and the rest passed or were skipped', () => {
    expect(
      evaluateChecks([...greenRequired(), run('Docker image build & smoke test', 'success'), run('alert', 'skipped'), run('CodeQL', 'neutral')]),
    ).toEqual({ state: 'pass' })
  })

  it('fails when a required check failed', () => {
    expect(evaluateChecks([run('Quality & package', 'success'), run('Tests & coverage', 'failure')])).toEqual({
      state: 'fail',
      reasons: ['Tests & coverage: failure'],
    })
  })

  it('fails when a required check was skipped', () => {
    expect(evaluateChecks([run('Quality & package', 'success'), run('Tests & coverage', 'skipped')])).toEqual({
      state: 'fail',
      reasons: ['Tests & coverage: skipped'],
    })
  })

  it('fails when any other check failed or was cancelled', () => {
    const verdict = evaluateChecks([...greenRequired(), run('Docker image build & smoke test', 'cancelled')])
    expect(verdict).toEqual({ state: 'fail', reasons: ['Docker image build & smoke test: cancelled'] })
  })

  it('reports a required check that has not been created yet as pending', () => {
    expect(evaluateChecks([run('Quality & package', 'success')])).toEqual({ state: 'pending', pending: ['Tests & coverage'] })
  })

  it('reports in-progress checks as pending', () => {
    expect(evaluateChecks([run('Quality & package', 'success'), run('Tests & coverage', null, 'in_progress')])).toEqual({
      state: 'pending',
      pending: ['Tests & coverage'],
    })
  })

  it('reports nothing at all as pending on every required check', () => {
    expect(evaluateChecks([])).toEqual({ state: 'pending', pending: ['Quality & package', 'Tests & coverage'] })
  })

  it('judges a re-run by its latest attempt', () => {
    const failed = run('Tests & coverage', 'failure', 'completed', 10)
    const rerun = run('Tests & coverage', 'success', 'completed', 11)
    expect(evaluateChecks([run('Quality & package', 'success'), rerun, failed])).toEqual({ state: 'pass' })
  })
})

describe('latestRuns', () => {
  it('keeps the highest id per check name', () => {
    const runs = latestRuns([run('a', 'failure', 'completed', 1), run('a', 'success', 'completed', 3), run('b', 'success', 'completed', 2)])
    expect(runs.map((r) => [r.name, r.id])).toEqual([
      ['a', 3],
      ['b', 2],
    ])
  })
})

describe('parseTimeoutMinutes', () => {
  it('defaults to 20 minutes', () => {
    expect(parseTimeoutMinutes([])).toBe(20)
  })

  it('reads --timeout', () => {
    expect(parseTimeoutMinutes(['--timeout', '0'])).toBe(0)
    expect(parseTimeoutMinutes(['--timeout', '5'])).toBe(5)
  })

  it('rejects a value that is not a non-negative number', () => {
    expect(() => parseTimeoutMinutes(['--timeout', 'soon'])).toThrow(/--timeout/)
    expect(() => parseTimeoutMinutes(['--timeout', '-1'])).toThrow(/--timeout/)
  })
})

import { normalizeNegatedFlags } from './negatedFlags'

describe('normalizeNegatedFlags', () => {
  it('maps the git-style spelling to the canonical flag', () => {
    expect(normalizeNegatedFlags(['commit', '--no-verify', '--no-diff'])).toEqual(['commit', '--noVerify', '--noDiff'])
    expect(normalizeNegatedFlags(['log', '--no-merges'])).toEqual(['log', '--noMerges'])
  })

  it('keeps an explicit value', () => {
    expect(normalizeNegatedFlags(['commit', '--no-verify=false'])).toEqual(['commit', '--noVerify=false'])
  })

  it('leaves other negations and anything after -- alone', () => {
    expect(normalizeNegatedFlags(['--no-color', '--no-interactive', '--', '--no-verify'])).toEqual([
      '--no-color',
      '--no-interactive',
      '--',
      '--no-verify',
    ])
  })
})

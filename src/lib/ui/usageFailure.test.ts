import { USAGE_EXIT_CODE, formatUsageFailure, usageCommand } from './usageFailure'

const KNOWN = ['commit', 'log', 'review']

describe('usageCommand', () => {
  it('returns the first positional when it is a known command', () => {
    expect(usageCommand(['--verbose', 'commit', '--bogus'], KNOWN)).toBe('commit')
  })

  it('returns undefined when the first positional is not a command', () => {
    expect(usageCommand(['comit'], KNOWN)).toBeUndefined()
  })

  it('stops at --', () => {
    expect(usageCommand(['--', 'commit'], KNOWN)).toBeUndefined()
  })
})

describe('formatUsageFailure', () => {
  it('prints one line plus a pointer to the command help', () => {
    expect(formatUsageFailure('Unknown argument: bogus\n', ['commit', '--bogus'], KNOWN)).toBe(
      'coco: Unknown argument: bogus\nRun `coco commit --help` for usage.'
    )
  })

  it('points at the top-level help when no command was named', () => {
    expect(formatUsageFailure('Unknown argument: x', ['--x'], KNOWN)).toBe(
      'coco: Unknown argument: x\nRun `coco --help` for usage.'
    )
  })

  it('uses exit code 2', () => {
    expect(USAGE_EXIT_CODE).toBe(2)
  })
})

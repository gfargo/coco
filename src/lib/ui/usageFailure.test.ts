import { USAGE_EXIT_CODE, UsageError, formatUsageFailure, rejectNaN, usageCommand } from './usageFailure'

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

describe('rejectNaN', () => {
  it('passes numbers and absent values through', () => {
    expect(rejectNaN('limit')(5)).toBe(5)
    expect(rejectNaN('limit')(undefined)).toBeUndefined()
  })

  it('turns NaN (from `-n abc`) into a usage error naming the flag', () => {
    expect(() => rejectNaN('limit')(Number.NaN)).toThrow(new UsageError('--limit needs a number'))
    expect(() => rejectNaN('limit')([1, Number.NaN])).toThrow(UsageError)
  })
})

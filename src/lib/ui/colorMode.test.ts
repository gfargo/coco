import chalk from 'chalk'
import { applyColorChoice, resolveColorChoice } from './colorMode'

describe('resolveColorChoice', () => {
  it('is auto with no flags and a plain environment', () => {
    expect(resolveColorChoice([], {})).toBe('auto')
  })

  it.each([
    [{ NO_COLOR: '1' }],
    [{ FORCE_COLOR: '0' }],
    [{ TERM: 'dumb' }],
  ])('turns color off for %p', (env) => {
    expect(resolveColorChoice([], env)).toBe('off')
  })

  it('ignores an empty NO_COLOR', () => {
    expect(resolveColorChoice([], { NO_COLOR: '' })).toBe('auto')
  })

  it('lets the last flag win, and flags beat the environment', () => {
    expect(resolveColorChoice(['--color', '--no-color'], {})).toBe('off')
    expect(resolveColorChoice(['--no-color', '--color'], { NO_COLOR: '1' })).toBe('on')
    expect(resolveColorChoice(['--color=false'], {})).toBe('off')
  })

  it('ignores flags after --', () => {
    expect(resolveColorChoice(['--', '--no-color'], {})).toBe('auto')
  })
})

describe('applyColorChoice', () => {
  const original = chalk.level
  afterEach(() => {
    chalk.level = original
  })

  it('off sets chalk level 0, sets NO_COLOR and drops FORCE_COLOR', () => {
    chalk.level = 2
    const env: NodeJS.ProcessEnv = { FORCE_COLOR: '1' }
    applyColorChoice('off', env)
    expect(chalk.level).toBe(0)
    expect(env.NO_COLOR).toBe('1')
    expect(env.FORCE_COLOR).toBeUndefined()
  })

  it('on raises chalk from level 0 but keeps a higher level', () => {
    chalk.level = 0
    applyColorChoice('on', {})
    expect(chalk.level).toBe(1)
    chalk.level = 3
    applyColorChoice('on', {})
    expect(chalk.level).toBe(3)
  })

  it('auto leaves chalk and the environment alone', () => {
    chalk.level = 2
    const env: NodeJS.ProcessEnv = {}
    applyColorChoice('auto', env)
    expect(chalk.level).toBe(2)
    expect(env).toEqual({})
  })
})

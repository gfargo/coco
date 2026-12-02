import { isInteractiveTerminal, resolveInteractive } from './helpers'

const interactiveConfig = { mode: 'interactive' } as Parameters<typeof resolveInteractive>[1]
const stdoutConfig = { mode: 'stdout' } as Parameters<typeof resolveInteractive>[1]
const tty = { stdin: { isTTY: true }, stdout: { isTTY: true }, env: {} }

describe('isInteractiveTerminal', () => {
  it('is true when stdin and stdout are terminals outside CI', () => {
    expect(isInteractiveTerminal(tty)).toBe(true)
  })

  it('is false when stdout is redirected', () => {
    expect(isInteractiveTerminal({ ...tty, stdout: { isTTY: false } })).toBe(false)
  })

  it('is false when stdin is not a terminal', () => {
    expect(isInteractiveTerminal({ ...tty, stdin: {} })).toBe(false)
  })

  it('is false when CI is set, and ignores CI=false or CI=0', () => {
    expect(isInteractiveTerminal({ ...tty, env: { CI: 'true' } })).toBe(false)
    expect(isInteractiveTerminal({ ...tty, env: { CI: 'false' } })).toBe(true)
    expect(isInteractiveTerminal({ ...tty, env: { CI: '0' } })).toBe(true)
  })
})

describe('resolveInteractive', () => {
  it('keeps mode: interactive in a terminal', () => {
    expect(resolveInteractive(undefined, interactiveConfig, tty)).toBe(true)
  })

  // `coco init` writes mode: interactive; `coco changelog > CHANGELOG.md`
  // then wrote the logo and a prompt into the file and appeared to hang.
  it('drops mode: interactive when stdout is redirected', () => {
    expect(resolveInteractive(undefined, interactiveConfig, { ...tty, stdout: { isTTY: false } })).toBe(false)
  })

  it('lets --no-interactive override mode: interactive', () => {
    expect(resolveInteractive(false, interactiveConfig, tty)).toBe(false)
  })

  it('lets an explicit -i win even without a terminal', () => {
    expect(resolveInteractive(true, stdoutConfig, { ...tty, stdout: { isTTY: false } })).toBe(true)
  })

  it('stays non-interactive for mode: stdout', () => {
    expect(resolveInteractive(undefined, stdoutConfig, tty)).toBe(false)
  })
})

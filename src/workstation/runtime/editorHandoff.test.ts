/**
 * #1871 — keystrokes typed while a non-terminal editor (`code -w`) is open
 * used to be delivered to the workstation as commands once the spawn
 * returned. A real `PassThrough` stands in for the TTY so `'readable'` and
 * `read()` behave as Node's streams do, which Ink's input relies on.
 */
import { PassThrough } from 'node:stream'
import {
  EDITOR_HANDOFF_FLUSH_MS,
  isTerminalHandedOff,
  registerHandoffHost,
  runWithTerminalHandedOff,
  type SuspendTerminalFor,
} from './editorHandoff'

class FakeTty extends PassThrough {
  rawModeCalls: boolean[] = []
  setRawMode(value: boolean): this {
    this.rawModeCalls.push(value)
    return this
  }
}

function setup() {
  const tty = new FakeTty()
  tty.setEncoding('utf8')
  const received: string[] = []
  // Ink-style reader: a 'readable' listener draining stdin.read().
  const inkListener = () => {
    let chunk
    while ((chunk = tty.read()) !== null) received.push(chunk as string)
  }
  tty.on('readable', inkListener)
  const writes: string[] = []
  const out = { write: (data: string) => { writes.push(data); return true } }
  const io = { stdin: tty as unknown as NodeJS.ReadStream, out }
  return { tty, received, writes, io, inkListener }
}

/** Let queued stream events run (fake timers are on, so no real waiting). */
async function tick(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => process.nextTick(resolve))
}

describe('runWithTerminalHandedOff', () => {
  beforeEach(() => jest.useFakeTimers({ doNotFake: ['nextTick'] }))
  afterEach(() => jest.useRealTimers())

  it('drops keystrokes typed while the editor was open, then delivers later ones', async () => {
    const { tty, received, io } = setup()

    runWithTerminalHandedOff(io, () => {
      // The editor does not read the terminal; the user types anyway.
      tty.write('xyz')
      tty.write('q\n')
    })
    await tick()
    jest.advanceTimersByTime(EDITOR_HANDOFF_FLUSH_MS + 1)
    await tick()

    expect(received).toEqual([])

    tty.write('j')
    await tick()
    expect(received).toEqual(['j'])
  })

  it('detaches the readable listeners while the editor runs and restores the same ones', async () => {
    const { tty, io, inkListener } = setup()
    let duringRun = -1

    runWithTerminalHandedOff(io, () => {
      duringRun = tty.listenerCount('readable')
    })
    expect(duringRun).toBe(0)

    jest.advanceTimersByTime(EDITOR_HANDOFF_FLUSH_MS + 1)
    expect(tty.listeners('readable')).toEqual([inkListener])
  })

  it('toggles raw mode off then on and brackets the run with the alt-screen escapes', () => {
    const { tty, writes, io } = setup()

    runWithTerminalHandedOff(io, () => writes.push('<editor>'))

    expect(tty.rawModeCalls).toEqual([false, true])
    expect(writes).toEqual(['\x1b[?25h\x1b[?1049l', '<editor>', '\x1b[?1049h\x1b[?25l'])
  })

  it('returns the editor result', () => {
    const { io } = setup()
    expect(runWithTerminalHandedOff(io, () => 42)).toBe(42)
  })

  it('gives the terminal back and restores the listeners even if the spawn throws', () => {
    const { tty, writes, io, inkListener } = setup()

    expect(() =>
      runWithTerminalHandedOff(io, () => {
        throw new Error('spawn failed')
      })
    ).toThrow('spawn failed')

    expect(tty.rawModeCalls).toEqual([false, true])
    expect(writes[writes.length - 1]).toBe('\x1b[?1049h\x1b[?25l')
    jest.advanceTimersByTime(EDITOR_HANDOFF_FLUSH_MS + 1)
    expect(tty.listeners('readable')).toEqual([inkListener])
  })

  it('works on a stdin without setRawMode (piped input)', () => {
    const { tty, io } = setup()
    const piped = { ...io, stdin: Object.assign(tty, { setRawMode: undefined }) as unknown as NodeJS.ReadStream }
    expect(() => runWithTerminalHandedOff(piped, () => undefined)).not.toThrow()
  })
})

// H2 (Dec 2026 review): the editor and pinentry handoffs wrote ?1049h and
// nudged React on the way back, but Ink skips a frame whose output didn't
// change, so the user returned to a blank alt screen. With a host registered
// the handoff goes through Ink's suspendTerminal, which forces a redraw.
describe('runWithTerminalHandedOff through Ink', () => {
  beforeEach(() => jest.useFakeTimers({ doNotFake: ['nextTick'] }))
  afterEach(() => {
    registerHandoffHost(undefined)
    jest.useRealTimers()
  })

  function inkSuspend() {
    const events: string[] = []
    const suspend = jest.fn(async (callback?: () => void | Promise<void>) => {
      events.push('suspend')
      try {
        await callback?.()
      } finally {
        events.push('resume')
      }
    }) as unknown as SuspendTerminalFor & jest.Mock
    return { suspend, events }
  }

  it('runs the editor inside Ink\'s suspend and leaves the screen to Ink', async () => {
    const { tty, writes, io } = setup()
    const { suspend, events } = inkSuspend()
    registerHandoffHost({ suspendTerminal: () => suspend, mouse: false })

    const result = runWithTerminalHandedOff(io, () => {
      events.push('editor')
      return 'saved'
    })

    expect(result).toBe('saved')
    expect(suspend).toHaveBeenCalledWith(expect.any(Function))
    await tick()
    expect(events).toEqual(['suspend', 'editor', 'resume'])
    // Ink owns raw mode and the alt screen on this path.
    expect(tty.rawModeCalls).toEqual([])
    expect(writes).toEqual([])
  })

  it('still drops keystrokes typed while the editor was open', async () => {
    const { tty, received, io } = setup()
    const { suspend } = inkSuspend()
    registerHandoffHost({ suspendTerminal: () => suspend, mouse: false })

    runWithTerminalHandedOff(io, () => {
      tty.write('xyz')
    })
    await tick()
    jest.advanceTimersByTime(EDITOR_HANDOFF_FLUSH_MS + 1)
    await tick()
    expect(received).toEqual([])

    tty.write('j')
    await tick()
    expect(received).toEqual(['j'])
  })

  it('rethrows an editor failure after Ink resumes', async () => {
    const { io } = setup()
    const { suspend, events } = inkSuspend()
    registerHandoffHost({ suspendTerminal: () => suspend, mouse: false })

    expect(() =>
      runWithTerminalHandedOff(io, () => {
        throw new Error('spawn failed')
      })
    ).toThrow('spawn failed')
    await tick()
    expect(events).toEqual(['suspend', 'resume'])
  })

  it('falls back to the manual path when Ink refuses to suspend', () => {
    const { tty, io } = setup()
    // Ink throws on a nested suspend; inside an async function that is a
    // rejection, and the callback never runs.
    const refuse = jest.fn(() => Promise.reject(new Error('already suspended'))) as unknown as SuspendTerminalFor
    registerHandoffHost({ suspendTerminal: () => refuse, mouse: false })

    expect(runWithTerminalHandedOff(io, () => 'ran')).toBe('ran')
    expect(tty.rawModeCalls).toEqual([false, true])
  })

  it('uses the manual path before Ink has mounted', () => {
    const { tty, io } = setup()
    registerHandoffHost({ suspendTerminal: () => null, mouse: false })
    runWithTerminalHandedOff(io, () => undefined)
    expect(tty.rawModeCalls).toEqual([false, true])
  })

  it('turns mouse reporting off for the editor and back on after', () => {
    // Left on, clicks in nano or less arrived as `[<0;x;yM` text.
    const { writes, io } = setup()
    const { suspend } = inkSuspend()
    registerHandoffHost({ suspendTerminal: () => suspend, mouse: true })

    let duringEditor: string[] = []
    runWithTerminalHandedOff(io, () => {
      duringEditor = [...writes]
    })

    expect(duringEditor).toEqual(['\x1b[?1000l\x1b[?1006l'])
    expect(writes).toEqual(['\x1b[?1000l\x1b[?1006l', '\x1b[?1000h\x1b[?1006h'])
  })

  it('reports the handoff, flush window included, so SIGINT can be ignored', async () => {
    const { io } = setup()
    const { suspend } = inkSuspend()
    registerHandoffHost({ suspendTerminal: () => suspend, mouse: false })

    let during = false
    runWithTerminalHandedOff(io, () => {
      during = isTerminalHandedOff()
    })
    expect(during).toBe(true)
    await tick()
    expect(isTerminalHandedOff()).toBe(true)
    jest.advanceTimersByTime(EDITOR_HANDOFF_FLUSH_MS + 1)
    expect(isTerminalHandedOff()).toBe(false)
  })
})

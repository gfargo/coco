import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { PassThrough } from 'stream'
import { installTerminalLifecycle, requestSuspend } from './terminalLifecycle'

const ENABLE_MOUSE = '\x1b[?1000h\x1b[?1006h'
const DISABLE_MOUSE = '\x1b[?1000l\x1b[?1006l'

function makeOutput(): { stream: NodeJS.WriteStream; written: string } {
  const state = { written: '' }
  const stream = Object.assign(new PassThrough(), {
    columns: 120,
    rows: 40,
  }) as unknown as NodeJS.WriteStream
  const originalWrite = stream.write.bind(stream)
  stream.write = ((chunk: unknown, ...rest: unknown[]) => {
    state.written += String(chunk)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return originalWrite(chunk as any, ...(rest as any))
  }) as typeof stream.write
  return {
    stream,
    get written() {
      return state.written
    },
  } as unknown as { stream: NodeJS.WriteStream; written: string }
}

function makeInput(): NodeJS.ReadStream {
  return Object.assign(new PassThrough(), { isTTY: true, setRawMode: jest.fn() }) as unknown as NodeJS.ReadStream
}

describe('installTerminalLifecycle mouse mode (OSS-1608)', () => {
  it('writes the SGR mouse-enable sequence on install when mouse is on', () => {
    const output = makeOutput()
    const input = makeInput()
    const lifecycle = installTerminalLifecycle({
      input,
      output: output.stream,
      instance: { unmount: jest.fn() },
      mouse: true,
    })

    expect(output.written).toContain(ENABLE_MOUSE)
    lifecycle.dispose()
  })

  it('writes nothing when mouse is off (byte-identical to no mouse support)', () => {
    const output = makeOutput()
    const input = makeInput()
    const lifecycle = installTerminalLifecycle({
      input,
      output: output.stream,
      instance: { unmount: jest.fn() },
    })

    expect(output.written).toBe('')
    lifecycle.dispose()
    expect(output.written).toBe('')
  })

  it('writes the SGR mouse-disable sequence on dispose (clean exit) when mouse is on', () => {
    const output = makeOutput()
    const input = makeInput()
    const lifecycle = installTerminalLifecycle({
      input,
      output: output.stream,
      instance: { unmount: jest.fn() },
      mouse: true,
    })

    lifecycle.dispose()
    expect(output.written).toContain(DISABLE_MOUSE)
  })

  it('disables mouse mode before exiting on SIGTERM when mouse is on', () => {
    const output = makeOutput()
    const input = makeInput()
    const exitSpy = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    const lifecycle = installTerminalLifecycle({
      input,
      output: output.stream,
      instance: { unmount: jest.fn() },
      mouse: true,
    })

    process.emit('SIGTERM')

    expect(output.written).toContain(DISABLE_MOUSE)
    expect(exitSpy).toHaveBeenCalledWith(143)

    lifecycle.dispose()
    exitSpy.mockRestore()
  })
})

describe('external SIGINT / SIGQUIT', () => {
  // Raw mode makes Ctrl+C a keystroke, so these signals come from outside
  // (or from a Ctrl+C typed into an editor). Without handlers Node exited
  // with raw mode on and the alt screen up.
  it.each([
    ['SIGINT', 130],
    ['SIGQUIT', 131],
  ] as const)('restores the terminal and exits on %s', (signal, code) => {
    const output = makeOutput()
    const input = makeInput()
    const unmount = jest.fn()
    const exitSpy = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    const lifecycle = installTerminalLifecycle({ input, output: output.stream, instance: { unmount } })

    process.emit(signal)

    expect(unmount).toHaveBeenCalled()
    expect(output.written).toContain('\x1b[?1049l')
    expect(exitSpy).toHaveBeenCalledWith(code)
    lifecycle.dispose()
    exitSpy.mockRestore()
  })

  it('ignores SIGINT while an editor owns the terminal', () => {
    // A Ctrl+C typed into the editor reaches the whole foreground group.
    const output = makeOutput()
    const input = makeInput()
    const unmount = jest.fn()
    const exitSpy = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    const lifecycle = installTerminalLifecycle({
      input,
      output: output.stream,
      instance: { unmount },
      isTerminalHandedOff: () => true,
    })

    process.emit('SIGINT')

    expect(unmount).not.toHaveBeenCalled()
    expect(exitSpy).not.toHaveBeenCalled()
    lifecycle.dispose()
    exitSpy.mockRestore()
  })

  it('removes the handlers on dispose', () => {
    const before = process.listenerCount('SIGINT')
    const lifecycle = installTerminalLifecycle({
      input: makeInput(),
      output: makeOutput().stream,
      instance: { unmount: jest.fn() },
    })
    expect(process.listenerCount('SIGINT')).toBe(before + 1)
    lifecycle.dispose()
    expect(process.listenerCount('SIGINT')).toBe(before)
  })
})

// #2206: an unhandled rejection used to end the session, and with it any
// commit draft in progress. The handlers are registered with process.on, so the
// tests read them off a spy and call them directly rather than emitting a real
// process event into Jest.
describe('installTerminalLifecycle error handling (#2206)', () => {
  const originalCache = process.env.XDG_CACHE_HOME
  let cache: string
  let handlers: Map<string, (...args: unknown[]) => void>
  let exit: jest.SpyInstance
  let stderr: jest.SpyInstance

  beforeEach(() => {
    cache = fs.mkdtempSync(path.join(os.tmpdir(), 'coco-lifecycle-'))
    process.env.XDG_CACHE_HOME = cache
    handlers = new Map()
    jest.spyOn(process, 'on').mockImplementation(((event: string, handler: (...args: unknown[]) => void) => {
      handlers.set(event, handler)
      return process
    }) as never)
    jest.spyOn(process, 'off').mockImplementation((() => process) as never)
    exit = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    stderr = jest.spyOn(process.stderr, 'write').mockImplementation((() => true) as never)
  })

  afterEach(() => {
    jest.restoreAllMocks()
    if (originalCache === undefined) delete process.env.XDG_CACHE_HOME
    else process.env.XDG_CACHE_HOME = originalCache
    fs.rmSync(cache, { recursive: true, force: true })
  })

  function install(extra: Partial<Parameters<typeof installTerminalLifecycle>[0]> = {}) {
    const instance = { unmount: jest.fn() }
    installTerminalLifecycle({ input: makeInput(), output: makeOutput().stream, instance, ...extra })
    return instance
  }

  it('hands an unhandled rejection to the caller and keeps running', () => {
    const onUnhandledRejection = jest.fn()
    const instance = install({ onUnhandledRejection })
    handlers.get('unhandledRejection')?.(new Error('workflow failed'))

    expect(onUnhandledRejection).toHaveBeenCalledWith(expect.objectContaining({ message: 'workflow failed' }))
    expect(exit).not.toHaveBeenCalled()
    // The terminal was not torn down.
    expect(instance.unmount).not.toHaveBeenCalled()
  })

  it('still treats a rejection as a panic when nobody asked to handle it', () => {
    const instance = install()
    handlers.get('unhandledRejection')?.(new Error('nobody caught this'))

    expect(instance.unmount).toHaveBeenCalled()
    expect(exit).toHaveBeenCalledWith(1)
  })

  it('always treats an uncaught exception as a panic, whatever the rejection option is', () => {
    const onUnhandledRejection = jest.fn()
    install({ onUnhandledRejection })
    handlers.get('uncaughtException')?.(new Error('thrown in a handler'))

    expect(onUnhandledRejection).not.toHaveBeenCalled()
    expect(exit).toHaveBeenCalledWith(1)
  })

  it('writes a crash log on a panic and points at it, so the stack no longer needs --verbose', () => {
    install()
    handlers.get('uncaughtException')?.(new Error('thrown in a handler'))

    const dir = path.join(cache, 'coco', 'crashes')
    const [name] = fs.readdirSync(dir)
    expect(fs.readFileSync(path.join(dir, name), 'utf8')).toContain('thrown in a handler')
    expect(fs.readFileSync(path.join(dir, name), 'utf8')).toContain('source:   uncaughtException')
    expect(stderr.mock.calls.map(([text]) => String(text)).join('')).toContain(`coco crashed. Details: ${path.join(dir, name)}`)
  })
})

// Ctrl+Z → SIGTSTP, `fg` → SIGCONT. Resuming by writing `?1049h` and bumping
// React state left an empty alt screen, because Ink skips a frame whose output
// didn't change. With Ink's suspendTerminal in `suspendRef`, both directions
// go through Ink, which redraws in full on resume.
describe('installTerminalLifecycle suspend and resume', () => {
  let handlers: Map<string, (...args: unknown[]) => void>
  let kill: jest.SpyInstance

  beforeEach(() => {
    handlers = new Map()
    jest.spyOn(process, 'on').mockImplementation(((event: string, handler: (...args: unknown[]) => void) => {
      handlers.set(event, handler)
      return process
    }) as never)
    jest.spyOn(process, 'off').mockImplementation((() => process) as never)
    kill = jest.spyOn(process, 'kill').mockImplementation((() => true) as never)
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  const flush = () => new Promise((resolve) => setImmediate(resolve))

  it('suspends through Ink, then stops the process', async () => {
    const resume = jest.fn(async () => undefined)
    const suspendTerminal = jest.fn(async () => ({ resume }))
    const output = makeOutput()
    installTerminalLifecycle({
      input: makeInput(),
      output: output.stream,
      instance: { unmount: jest.fn() },
      suspendRef: { current: suspendTerminal },
    })

    handlers.get('SIGTSTP')?.()
    await flush()

    expect(suspendTerminal).toHaveBeenCalledTimes(1)
    expect(kill).toHaveBeenCalledWith(process.pid, 'SIGSTOP')
    // Ink leaves the alt screen itself; the manual path's escapes are not written.
    expect(output.written).not.toContain('\x1b[?1049l')
  })

  it('resumes through Ink on SIGCONT and then nudges React', async () => {
    const order: string[] = []
    const resume = jest.fn(async () => { order.push('ink-resume') })
    const onResume = jest.fn(() => { order.push('onResume') })
    const output = makeOutput()
    installTerminalLifecycle({
      input: makeInput(),
      output: output.stream,
      instance: { unmount: jest.fn() },
      onResume,
      suspendRef: { current: async () => ({ resume }) },
    })

    handlers.get('SIGTSTP')?.()
    await flush()
    handlers.get('SIGCONT')?.()
    await flush()

    expect(order).toEqual(['ink-resume', 'onResume'])
    // Ink re-enters the alt screen; the manual `?1049h` (which cleared it) is not written.
    expect(output.written).not.toContain('\x1b[?1049h')
  })

  it('ignores a second SIGTSTP while a suspension is pending', async () => {
    const suspendTerminal = jest.fn(async () => ({ resume: jest.fn(async () => undefined) }))
    installTerminalLifecycle({
      input: makeInput(),
      output: makeOutput().stream,
      instance: { unmount: jest.fn() },
      suspendRef: { current: suspendTerminal },
    })

    handlers.get('SIGTSTP')?.()
    handlers.get('SIGTSTP')?.()
    await flush()

    expect(suspendTerminal).toHaveBeenCalledTimes(1)
    expect(kill).toHaveBeenCalledTimes(1)
  })

  it('turns mouse reporting off for the suspension and back on after', async () => {
    const output = makeOutput()
    installTerminalLifecycle({
      input: makeInput(),
      output: output.stream,
      instance: { unmount: jest.fn() },
      mouse: true,
      suspendRef: { current: async () => ({ resume: async () => undefined }) },
    })

    handlers.get('SIGTSTP')?.()
    await flush()
    expect(output.written.endsWith(DISABLE_MOUSE)).toBe(true)

    handlers.get('SIGCONT')?.()
    await flush()
    expect(output.written.endsWith(ENABLE_MOUSE)).toBe(true)
  })

  it('falls back to the manual escapes when Ink is not mounted yet', () => {
    const input = makeInput()
    const output = makeOutput()
    installTerminalLifecycle({
      input,
      output: output.stream,
      instance: { unmount: jest.fn() },
      suspendRef: { current: null },
    })

    handlers.get('SIGTSTP')?.()

    expect(input.setRawMode).toHaveBeenCalledWith(false)
    expect(output.written).toContain('\x1b[?1049l')
    expect(kill).toHaveBeenCalledWith(process.pid, 'SIGSTOP')
  })

  it('falls back to the manual escapes when Ink refuses to suspend', async () => {
    const output = makeOutput()
    installTerminalLifecycle({
      input: makeInput(),
      output: output.stream,
      instance: { unmount: jest.fn() },
      suspendRef: { current: async () => { throw new Error('already suspended') } },
    })

    handlers.get('SIGTSTP')?.()
    await flush()

    expect(output.written).toContain('\x1b[?1049l')
    expect(kill).toHaveBeenCalledWith(process.pid, 'SIGSTOP')
  })
})

describe('requestSuspend', () => {
  it('raises SIGTSTP on the current process', () => {
    const kill = jest.fn()
    requestSuspend(kill, 'darwin')
    expect(kill).toHaveBeenCalledWith(process.pid, 'SIGTSTP')
  })

  it('does nothing on Windows, which has no job control', () => {
    const kill = jest.fn()
    requestSuspend(kill, 'win32')
    expect(kill).not.toHaveBeenCalled()
  })

  it('swallows a refused signal', () => {
    expect(() => requestSuspend(() => { throw new Error('EPERM') }, 'linux')).not.toThrow()
  })
})

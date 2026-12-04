import { installStderrCapture, stripAnsi } from './stderrCapture'

function fakeStream(isTTY: boolean) {
  const written: string[] = []
  const stream = {
    isTTY,
    write: ((chunk: unknown) => {
      written.push(String(chunk))
      return true
    }) as (...args: never[]) => boolean,
  }
  return { stream, written }
}

describe('installStderrCapture', () => {
  it('routes a library error to the status line instead of the terminal', () => {
    const { stream, written } = fakeStream(true)
    const messages: string[] = []
    const restore = installStderrCapture({ stream, onMessage: (m) => (messages.push(m), true) })

    // What getDiffForBranch / Logger.error used to draw over the frame.
    ;(stream.write as unknown as (s: string) => boolean)('\u001b[31mError in getDiffForBranch: bad revision\u001b[39m\n')

    expect(messages).toEqual(['Error in getDiffForBranch: bad revision'])
    expect(written).toEqual([])
    restore()
  })

  it('passes the write through while nothing can show it yet', () => {
    const { stream, written } = fakeStream(true)
    const restore = installStderrCapture({ stream, onMessage: () => false })
    ;(stream.write as unknown as (s: string) => boolean)('early warning\n')
    expect(written).toEqual(['early warning\n'])
    restore()
  })

  it('leaves a redirected stderr alone', () => {
    const { stream } = fakeStream(false)
    const original = stream.write
    const onMessage = jest.fn(() => true)
    const restore = installStderrCapture({ stream, onMessage })
    expect(stream.write).toBe(original)
    restore()
    expect(onMessage).not.toHaveBeenCalled()
  })

  it('drops blank writes and restores the original write', () => {
    const { stream } = fakeStream(true)
    const original = stream.write
    const onMessage = jest.fn(() => true)
    const restore = installStderrCapture({ stream, onMessage })
    ;(stream.write as unknown as (s: string) => boolean)('\n  \n')
    expect(onMessage).not.toHaveBeenCalled()
    restore()
    expect(stream.write).toBe(original)
  })

  it('calls a write callback so awaiting writers do not hang', async () => {
    const { stream } = fakeStream(true)
    const restore = installStderrCapture({ stream, onMessage: () => true })
    const done = jest.fn()
    ;(stream.write as unknown as (s: string, cb: () => void) => boolean)('x\n', done)
    await Promise.resolve()
    expect(done).toHaveBeenCalled()
    restore()
  })
})

describe('stripAnsi', () => {
  it('removes color and OSC sequences', () => {
    expect(stripAnsi('\u001b[1;31mfail\u001b[0m \u001b]8;;http://x\u0007link\u001b]8;;\u0007')).toBe('fail link')
  })
})

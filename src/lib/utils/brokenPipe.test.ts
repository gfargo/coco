import { EventEmitter } from 'events'
import { exitQuietlyOnBrokenPipe } from './brokenPipe'

const errnoError = (code: string): NodeJS.ErrnoException => Object.assign(new Error(code), { code })

describe('exitQuietlyOnBrokenPipe', () => {
  // `coco log | head`: head exits, the next write fails with EPIPE.
  it('exits 0 on EPIPE', () => {
    const stream = new EventEmitter()
    const exit = jest.fn()
    exitQuietlyOnBrokenPipe(stream, exit)

    stream.emit('error', errnoError('EPIPE'))

    expect(exit).toHaveBeenCalledWith(0)
  })

  it('rethrows other errors', () => {
    const stream = new EventEmitter()
    const exit = jest.fn()
    exitQuietlyOnBrokenPipe(stream, exit)

    expect(() => stream.emit('error', errnoError('EIO'))).toThrow('EIO')
    expect(exit).not.toHaveBeenCalled()
  })
})

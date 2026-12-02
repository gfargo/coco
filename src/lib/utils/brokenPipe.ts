/**
 * `coco log | head` closes the pipe early. Without a listener the next write
 * raised an unhandled 'error' event and printed a Node stack trace; a closed
 * reader means the output is no longer wanted, so exit quietly.
 */
export function exitQuietlyOnBrokenPipe(
  stream: NodeJS.EventEmitter,
  exit: (code: number) => void = (code) => process.exit(code),
): void {
  stream.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EPIPE') {
      exit(0)
      return
    }
    throw error
  })
}

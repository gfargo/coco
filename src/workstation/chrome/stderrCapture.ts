/**
 * Keeps stray stderr writes off the full-screen frame (design review
 * 2026-12). Library code shared with the CLI reports failures with
 * `Logger.error` (which writes to stderr whatever `silent` says) or
 * `console.error`, and Ink runs with `patchConsole: false`, so those lines
 * were drawn straight over the TUI and stayed there until the next full
 * redraw.
 *
 * While installed, writes to `process.stderr` go to `onMessage` instead:
 * the runtime puts the first line on the status line. `console.error` and
 * `console.warn` write through `process.stderr.write`, so they are caught
 * too. Only a terminal stderr is captured. When stderr is redirected
 * (`coco ui 2> log`) the user asked for the text there, so it passes
 * through untouched.
 */

type StderrLike = {
  isTTY?: boolean
  write: (...args: never[]) => boolean
}

export type StderrCaptureOptions = {
  /** Receives one message per write, with ANSI codes removed and blank lines dropped. */
  onMessage: (message: string) => boolean
  /** Test seam. Defaults to `process.stderr`. */
  stream?: StderrLike
}

// eslint-disable-next-line no-control-regex
const ANSI_PATTERN = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*(?:\x07|\x1b\\)/g

export function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, '')
}

/**
 * Replaces `stream.write` and returns a function that puts it back. When
 * `onMessage` returns false (nothing could show the message yet, e.g.
 * before the app mounted) the write goes to the real stream instead, so
 * no error is lost.
 */
export function installStderrCapture(options: StderrCaptureOptions): () => void {
  const stream = options.stream ?? (process.stderr as unknown as StderrLike)
  if (!stream.isTTY) return () => undefined

  const original = stream.write
  const capture = function (this: unknown, chunk: unknown, ...rest: unknown[]): boolean {
    const text = typeof chunk === 'string'
      ? chunk
      : chunk instanceof Uint8Array ? Buffer.from(chunk).toString('utf8') : String(chunk)
    const message = stripAnsi(text)
      .split(/\r?\n/)
      .map((line) => line.trimEnd())
      .filter((line) => line.trim() !== '')
      .join('\n')
    if (!message || options.onMessage(message)) {
      // Honor a write callback (`write(chunk, cb)` or `write(chunk, encoding, cb)`).
      const callback = rest.find((arg) => typeof arg === 'function') as (() => void) | undefined
      if (callback) queueMicrotask(callback)
      return true
    }
    return (original as (...args: unknown[]) => boolean).call(stream, chunk, ...rest)
  }
  stream.write = capture as StderrLike['write']

  return () => {
    // Only restore if nobody replaced it after us.
    if (stream.write === (capture as StderrLike['write'])) stream.write = original
  }
}

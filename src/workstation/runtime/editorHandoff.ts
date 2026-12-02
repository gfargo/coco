/**
 * Hand the terminal to an external editor and take it back (#1871).
 *
 * The workstation runs in the alt screen with the TTY in raw mode and Ink
 * reading stdin through a `'readable'` listener. To run `$EDITOR` it has to
 * leave the alt screen and drop to cooked mode, then undo both afterwards.
 *
 * The part that is easy to get wrong is input. `spawnSync` blocks the event
 * loop, so anything typed while the editor is open sits in the TTY queue.
 * An editor that reads the terminal (vim, nano) consumes it. One that does
 * not (`code -w`, `subl -w`: the window is elsewhere, the terminal still has
 * focus) leaves it there, and the next time stdin is read Ink delivers those
 * keystrokes to the workstation as if they were commands.
 *
 * `stdin.pause()` does not help: Node ignores it while a `'readable'`
 * listener is attached, which is how Ink reads. Instead the listeners are
 * detached for the duration, and once raw mode is back on whatever queued is
 * read and thrown away before they are re-attached.
 *
 * When the runtime has registered a host (`registerHandoffHost`), the
 * screen side goes through Ink's `suspendTerminal`: it erases the frame,
 * leaves the alt screen, turns raw mode and bracketed paste off, and on the
 * way back forces a full redraw. Writing `?1049h` ourselves and nudging React
 * painted nothing, because Ink skips a frame whose output didn't change, so
 * the user came back from the editor to a blank alt screen. Mouse reporting
 * is switched off for the handoff, or clicks in nano or less arrive as
 * `[<0;x;yM` text.
 */

/**
 * The callback form of Ink's `suspendTerminal`: hand the terminal over for
 * the callback, then take it back and redraw.
 */
export type SuspendTerminalFor = (callback: () => void | Promise<void>) => Promise<void>

const ENTER_ALT = '\x1b[?1049h'
const EXIT_ALT = '\x1b[?1049l'
const SHOW_CURSOR = '\x1b[?25h'
const HIDE_CURSOR = '\x1b[?25l'
const ENABLE_MOUSE = '\x1b[?1000h\x1b[?1006h'
const DISABLE_MOUSE = '\x1b[?1000l\x1b[?1006l'

/**
 * How long the discarding listener stays attached after raw mode is back.
 * The queued bytes are already in the TTY, so they arrive on the next poll;
 * this only has to outlast that, and a genuine keystroke inside the window
 * is lost, so it is kept short.
 */
export const EDITOR_HANDOFF_FLUSH_MS = 50

export type EditorHandoffIO = {
  stdin: NodeJS.ReadStream
  out: Pick<NodeJS.WriteStream, 'write'>
}

export type HandoffHost = {
  /** Ink's `suspendTerminal` once the tree has mounted, else null. */
  suspendTerminal: () => SuspendTerminalFor | null | undefined
  /** Whether SGR mouse reporting is on for this session. */
  mouse: boolean
}

let host: HandoffHost | undefined
let handedOff = false

/** Set by the runtime while it is mounted; cleared on exit. */
export function registerHandoffHost(next: HandoffHost | undefined): void {
  host = next
}

/**
 * True while an editor or pinentry owns the terminal, and for the flush
 * window after. The lifecycle ignores SIGINT then: a Ctrl+C typed into the
 * child reaches coco too, since they share the foreground process group.
 */
export function isTerminalHandedOff(): boolean {
  return handedOff
}

type ReadableListener = (...args: unknown[]) => void

function suspendReadableListeners(stdin: NodeJS.ReadStream): () => void {
  const listeners = stdin.listeners('readable') as ReadableListener[]
  for (const listener of listeners) stdin.removeListener('readable', listener)

  return () => {
    const discard = () => {
      while (stdin.read() !== null) {
        // Typed while another program owned the terminal: drop it.
      }
    }
    stdin.on('readable', discard)
    setTimeout(() => {
      stdin.removeListener('readable', discard)
      for (const listener of listeners) stdin.on('readable', listener)
      handedOff = false
    }, EDITOR_HANDOFF_FLUSH_MS).unref?.()
  }
}

/**
 * Run `run` (a blocking editor spawn) with the terminal handed over, and
 * give it back afterwards even when `run` throws. Returns whatever `run`
 * returns.
 */
export function runWithTerminalHandedOff<T>(io: EditorHandoffIO, run: () => T): T {
  const mouse = host?.mouse === true
  handedOff = true
  if (mouse) io.out.write(DISABLE_MOUSE)
  try {
    const suspendTerminal = host?.suspendTerminal()
    const viaInk = suspendTerminal ? handOffThroughInk(io, suspendTerminal, run) : undefined
    if (viaInk) {
      if ('error' in viaInk) throw viaInk.error
      return viaInk.value
    }
    return handOffManually(io, run)
  } finally {
    if (mouse) io.out.write(ENABLE_MOUSE)
  }
}

type Outcome<T> = { value: T } | { error: unknown }

/**
 * Ink's `suspendTerminal(callback)` hands the terminal over and calls the
 * callback synchronously, so a blocking spawn finishes before this returns.
 * Ink takes the terminal back a microtask later and redraws. Returns
 * undefined when Ink refused to suspend (it throws on a nested suspend), so
 * the caller can fall back to the manual path.
 */
function handOffThroughInk<T>(
  { stdin }: EditorHandoffIO,
  suspendTerminal: SuspendTerminalFor,
  run: () => T
): Outcome<T> | undefined {
  let outcome: Outcome<T> | undefined
  let restoreListeners: (() => void) | undefined
  const settled = suspendTerminal(() => {
    restoreListeners = suspendReadableListeners(stdin)
    try {
      outcome = { value: run() }
    } catch (error) {
      outcome = { error }
    }
  })
  // Ink turns raw mode back on when it resumes; drain what queued after that.
  const restore = () => restoreListeners?.()
  settled.then(restore, restore)
  return outcome
}

function handOffManually<T>({ stdin, out }: EditorHandoffIO, run: () => T): T {
  let restoreListeners: (() => void) | undefined
  try {
    // Drop into the primary buffer + cooked mode so the editor doesn't
    // inherit our raw-mode keystrokes.
    stdin.setRawMode?.(false)
    out.write(`${SHOW_CURSOR}${EXIT_ALT}`)
    restoreListeners = suspendReadableListeners(stdin)
    return run()
  } finally {
    out.write(`${ENTER_ALT}${HIDE_CURSOR}`)
    stdin.setRawMode?.(true)
    if (restoreListeners) restoreListeners()
    else handedOff = false
  }
}

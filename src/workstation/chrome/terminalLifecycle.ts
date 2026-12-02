/**
 * Install panic + suspend handlers around an Ink instance so the terminal
 * never gets left in alt-screen / raw-mode / hidden-cursor state when:
 *
 *   - an uncaught exception throws past Ink's render loop (P1.4)
 *   - the user hits Ctrl+Z and the kernel raises SIGTSTP (P1.5)
 *
 * `dispose()` removes every registered listener so a clean exit doesn't
 * leak global handlers on subsequent runs.
 *
 * The escape sequences here are the standard ANSI/xterm trio:
 *   - `\x1b[?25h`  — show the cursor
 *   - `\x1b[?25l`  — hide the cursor
 *   - `\x1b[?1049l` — exit alt screen
 *   - `\x1b[?1049h` — enter alt screen
 *
 * Mouse reporting (opt-in via `options.mouse`, OSS-1608) piggybacks on
 * this same guaranteed-cleanup machinery: `?1000h` asks the terminal to
 * report button press/release, `?1006h` switches to SGR encoding (safe
 * coordinates past column/row 223, unlike the legacy X10 encoding). Both
 * must be disabled on every exit path — a crash or forced-kill that skips
 * the disable sequence leaves the user's terminal emitting mouse escape
 * codes into every subsequent program until they run `reset`.
 */

import { writeCrashLog, type CrashSource } from '../../lib/utils/crashLog'

const SHOW_CURSOR = '\x1b[?25h'
const HIDE_CURSOR = '\x1b[?25l'
const ENTER_ALT_SCREEN = '\x1b[?1049h'
const EXIT_ALT_SCREEN = '\x1b[?1049l'
const ENABLE_MOUSE = '\x1b[?1000h\x1b[?1006h'
const DISABLE_MOUSE = '\x1b[?1000l\x1b[?1006l'

/** The no-callback form of Ink's `suspendTerminal`. */
export type SuspendTerminal = () => Promise<{ resume: () => Promise<void> }>

export type TerminalLifecycleOptions = {
  output: NodeJS.WriteStream
  input: NodeJS.ReadStream
  instance: { unmount: () => void }
  /**
   * Called after the terminal is restored on `SIGCONT`. The runtime
   * uses this to nudge React into re-rendering so the user comes back
   * from `fg` to a painted screen instead of an empty alt buffer.
   */
  onResume?: () => void
  /**
   * Ink's `useApp().suspendTerminal`, filled in by the React tree once it
   * mounts. When set, SIGTSTP hands the terminal over through Ink (frame
   * erased, alt screen left, raw mode and bracketed paste off) and SIGCONT
   * resumes through Ink, which forces a full redraw. Writing `?1049h` and
   * bumping React state alone painted nothing, because Ink skips a frame
   * whose output didn't change, so `fg` came back to an empty alt screen.
   */
  suspendRef?: { current: SuspendTerminal | null }
  /**
   * Called when a panic is observed and the terminal has been restored,
   * just before `process.exit(1)`. Lets the caller log the error
   * however it sees fit (defaults to printing the stack to stderr).
   */
  onPanic?: (error: unknown) => void
  /**
   * Called for an unhandled promise rejection instead of ending the session
   * (#2206): a workflow that fails with nothing to catch it should say so, not
   * close the workstation and the commit draft with it. When absent, a
   * rejection is a panic as before. Uncaught exceptions always are.
   */
  onUnhandledRejection?: (reason: unknown) => void
  /**
   * Enable SGR mouse reporting for the lifetime of this instance
   * (OSS-1608, `logTui.mouse`). Off by default — when falsy, no mouse
   * escape sequences are ever written and this module's behavior is
   * byte-identical to before mouse support existed.
   */
  mouse?: boolean
  /**
   * True while another program owns the terminal (an editor or pinentry,
   * plus a short grace period after). A Ctrl+C typed there goes to the
   * whole foreground process group, so coco sees a SIGINT that was meant
   * for the child; it is ignored instead of ending the session.
   */
  isTerminalHandedOff?: () => boolean
}

export type TerminalLifecycle = {
  dispose: () => void
}

const tryWrite = (output: NodeJS.WriteStream, sequence: string): void => {
  try {
    output.write(sequence)
  } catch {
    // stream may already be closed during shutdown; ignore
  }
}

const trySetRawMode = (input: NodeJS.ReadStream, value: boolean): void => {
  try {
    input.setRawMode?.(value)
  } catch {
    // stdin may not be a TTY; ignore
  }
}

const tryUnmount = (instance: { unmount: () => void }): void => {
  try {
    instance.unmount()
  } catch {
    // Ink may have already cleaned up; ignore
  }
}

export function installTerminalLifecycle(
  options: TerminalLifecycleOptions
): TerminalLifecycle {
  const { input, instance, mouse, output } = options

  if (mouse) {
    tryWrite(output, ENABLE_MOUSE)
  }

  const restoreTerminal = (): void => {
    // Belt-and-suspenders: tell Ink to unmount AND write the escape
    // sequences directly. Ink's unmount handles most cases but we've
    // seen it leave artifacts when a render is in flight at panic time.
    tryUnmount(instance)
    trySetRawMode(input, false)
    tryWrite(output, `${mouse ? DISABLE_MOUSE : ''}${SHOW_CURSOR}${EXIT_ALT_SCREEN}`)
  }

  const handlePanic = (error: unknown, source: CrashSource): void => {
    restoreTerminal()
    // The stack used to need --verbose; keep it where it can be read (#2206).
    const { logPath } = writeCrashLog({ source, error })
    if (options.onPanic) {
      options.onPanic(error)
    } else if (error instanceof Error) {
      process.stderr.write(`\n${error.stack || error.message}\n`)
    } else {
      process.stderr.write(`\n${String(error)}\n`)
    }
    if (logPath) process.stderr.write(`\ncoco crashed. Details: ${logPath}\n`)
    // Exit with non-zero so callers (CI, scripts) see the failure.
    process.exit(1)
  }

  const onUncaughtException = (error: Error): void => handlePanic(error, 'uncaughtException')
  const onUnhandledRejection = (reason: unknown): void => {
    if (options.onUnhandledRejection) {
      options.onUnhandledRejection(reason)
      return
    }
    handlePanic(reason, 'unhandledRejection')
  }

  // Ctrl+Z: leave the alt screen + restore the cursor + drop raw mode
  // BEFORE the kernel actually suspends us. We don't unmount Ink — the
  // tree stays alive so SIGCONT can repaint without re-mounting.
  // `suspendTerminal` is a held suspension waiting for SIGCONT; `suspending`
  // covers the gap before Ink hands it back, so a second SIGTSTP in that
  // window doesn't try to suspend twice (Ink throws on a nested suspend).
  let suspension: { resume: () => Promise<void> } | null = null
  let suspending = false

  const stopProcess = (): void => {
    process.kill(process.pid, 'SIGSTOP')
  }

  const suspendManually = (): void => {
    trySetRawMode(input, false)
    tryWrite(output, `${mouse ? DISABLE_MOUSE : ''}${SHOW_CURSOR}${EXIT_ALT_SCREEN}`)
    stopProcess()
  }

  const onSigtstp = (): void => {
    if (suspension || suspending) return
    const suspendTerminal = options.suspendRef?.current
    if (!suspendTerminal) {
      suspendManually()
      return
    }
    suspending = true
    if (mouse) tryWrite(output, DISABLE_MOUSE)
    suspendTerminal().then(
      (held) => {
        suspending = false
        suspension = held
        stopProcess()
      },
      () => {
        suspending = false
        suspendManually()
      },
    )
  }

  // Resume: re-enter alt screen + hide cursor + raw mode back on, then
  // ask the runtime to nudge React so the user lands on a painted screen
  // instead of an empty alt buffer. A suspension Ink is holding resumes
  // through Ink instead, which restores its own state and redraws in full.
  const onSigcont = (): void => {
    const held = suspension
    if (held) {
      suspension = null
      if (mouse) tryWrite(output, ENABLE_MOUSE)
      held.resume().then(() => options.onResume?.(), () => options.onResume?.())
      return
    }
    tryWrite(output, `${ENTER_ALT_SCREEN}${HIDE_CURSOR}${mouse ? ENABLE_MOUSE : ''}`)
    trySetRawMode(input, true)
    options.onResume?.()
  }

  // External termination (`kill <pid>`, terminal manager closing the
  // pane, session logout raising SIGHUP): installing a handler replaces
  // Node's default hard-exit, so we get to leave the alt screen and
  // re-show the cursor before going down. Without these, the user's
  // shell came back inside a stale alt buffer with an invisible cursor.
  // Exit codes follow the 128+signum convention so callers still see a
  // signal death.
  const onSigterm = (): void => {
    restoreTerminal()
    process.exit(143)
  }
  const onSighup = (): void => {
    restoreTerminal()
    process.exit(129)
  }
  // Raw mode turns Ctrl+C into a keystroke, so a SIGINT here comes from
  // outside (`kill -INT`, a process manager) or from a Ctrl+C typed while
  // an editor had the terminal in cooked mode. Without a handler Node exited
  // with raw mode still on and the alt screen up.
  const onSigint = (): void => {
    if (options.isTerminalHandedOff?.()) return
    restoreTerminal()
    process.exit(130)
  }
  const onSigquit = (): void => {
    restoreTerminal()
    process.exit(131)
  }

  process.on('uncaughtException', onUncaughtException)
  process.on('unhandledRejection', onUnhandledRejection)
  process.on('SIGTSTP', onSigtstp)
  process.on('SIGCONT', onSigcont)
  process.on('SIGTERM', onSigterm)
  process.on('SIGHUP', onSighup)
  process.on('SIGINT', onSigint)
  process.on('SIGQUIT', onSigquit)

  return {
    dispose: (): void => {
      process.off('uncaughtException', onUncaughtException)
      process.off('unhandledRejection', onUnhandledRejection)
      process.off('SIGTSTP', onSigtstp)
      process.off('SIGCONT', onSigcont)
      process.off('SIGTERM', onSigterm)
      process.off('SIGHUP', onSighup)
      process.off('SIGINT', onSigint)
      process.off('SIGQUIT', onSigquit)
      // Clean exit (user quit normally) never goes through
      // `restoreTerminal` — Ink's own unmount handles alt-screen/cursor,
      // but it has no notion of mouse mode, so this is the only path
      // that disables it on a normal quit.
      if (mouse) {
        tryWrite(output, DISABLE_MOUSE)
      }
    },
  }
}

/**
 * Ctrl+Z from the keyboard. Raw mode turns off the terminal's ISIG, so the
 * keystroke arrives as input instead of SIGTSTP; raising the signal ourselves
 * runs the same suspend path as an external `kill -TSTP`. Windows has no job
 * control, so it is a no-op there.
 */
export function requestSuspend(
  kill: (pid: number, signal: NodeJS.Signals) => void = (pid, signal) => { process.kill(pid, signal) },
  platform: NodeJS.Platform = process.platform,
): void {
  if (platform === 'win32') return
  try {
    kill(process.pid, 'SIGTSTP')
  } catch {
    // Best effort: a sandbox that forbids signals leaves the app running.
  }
}

/**
 * Ink runtime entry point for `coco log -i` and `coco ui`.
 *
 * This file is the boot sequence — it picks the TTY vs non-TTY path,
 * dynamically imports the ESM-only `ink` + `react` modules, mounts the
 * `LogInkApp` component (which lives in `src/workstation/runtime/app.ts`),
 * and installs SIGTSTP / SIGCONT lifecycle handlers around the Ink
 * instance.
 *
 * Every render concern — surfaces, chrome, overlays, dispatchers — lives
 * under `src/workstation/`. This file is intentionally small: anything
 * the user can see is in workstation/.
 */

import type * as ReactTypes from 'react'
import { SimpleGit } from 'simple-git'
import { GitLogRow } from '../../git/logData'
import { startInteractiveLog } from './interactive'
import { LogInkView } from './inkViewModel'
import { LogInkApp } from '../runtime/app'
import { createLogInkTheme, LogInkThemeConfig } from '../chrome/theme'
import { setAsciiDialect } from '../chrome/text'
import { installTerminalLifecycle, type SuspendTerminal } from '../chrome/terminalLifecycle'
import { registerTerminalHandoff } from '../../lib/simple-git/signingHandover'
import { summarizeError, writeCrashLog } from '../../lib/utils/crashLog'
import { installStderrCapture } from '../chrome/stderrCapture'
import { createErrorBoundary, type RecoveryRef } from './errorBoundary'
import { isTerminalHandedOff, registerHandoffHost, runWithTerminalHandedOff, type SuspendTerminalFor } from './editorHandoff'
import { canStartLogInkTui, getLogInkRenderOptions } from '../chrome/terminal'
import type { LogInkRuntime } from '../runtime/types'
import { LogArgv } from '../../commands/log/config'

type DynamicImport = <T>(specifier: string) => Promise<T>
const dynamicImport = new Function('specifier', 'return import(specifier)') as DynamicImport

type LogInkStreams = {
  input?: NodeJS.ReadStream
  output?: NodeJS.WriteStream
  error?: NodeJS.WriteStream
}

type LogInkOptions = {
  appLabel?: string
  /**
   * Idle tip rotation, ON by default (#1355 — it was opt-in, so the
   * audience who needed it never saw it). Forwarded from
   * `logTui.idleTips` in the user's config; set `false` to opt out.
   * The runtime starts a tip cycle when `state.statusMessage` is empty
   * for >10s; the tip lives in the footer's status slot until the next
   * user action sets a real message.
   */
  idleTips?: boolean
  /**
   * Toggle the history surface's date bucket headers (`── Today ──`,
   * `── April 2026 ──`). Forwarded from `logTui.dateBucketing` in the
   * user's config. `undefined` means "use the default" — the runtime
   * resolves undefined to `true` so users get bucketing without opting
   * in. Pass an explicit `false` to fall back to the per-row date
   * column. Bucketing always suppresses itself while a search filter
   * is active regardless of this flag.
   */
  dateBucketing?: boolean
  /**
   * Toggle tree-sitter syntax highlighting in the diff view. Forwarded
   * from `logTui.syntaxHighlight`. `undefined` → the runtime resolves to
   * `true` (on by default); pass an explicit `false` to opt out.
   */
  syntaxHighlight?: boolean
  /**
   * Enable mouse support (OSS-1608): click a pane to focus it, click a
   * commit row to select it, scroll the wheel to move the list cursor /
   * page the diff preview. Forwarded from `logTui.mouse`. Off by default
   * — when falsy, `installTerminalLifecycle` never writes a mouse escape
   * sequence and the runtime's stdin handling is unchanged.
   */
  mouse?: boolean
  /**
   * Restore the pre-#2157 behavior where Tab-ing into the sidebar or
   * inspector widens that pane automatically. Forwarded from
   * `logTui.focusExpand`. Off by default — Tab leaves widths alone and
   * the `=` zoom key is the explicit path to a wider pane.
   */
  focusExpand?: boolean
  initialView?: LogInkView
  logArgv?: LogArgv
  /**
   * Deferred commit-log loader (#808). When set, the runtime mounts
   * Ink immediately with whatever `rows` was passed (typically `[]`)
   * and runs `loadRows` in a useEffect. The history surface shows a
   * "Loading commits…" placeholder while the load is in flight; the
   * loader's result is dispatched via `replaceRows` which clears the
   * boot flag. Without this option the runtime keeps the previous
   * eager behavior (caller awaits the rows before mount).
   */
  loadRows?: () => Promise<GitLogRow[]>
  theme?: LogInkThemeConfig
}

async function loadInkRuntime(): Promise<LogInkRuntime> {
  const [ink, React] = await Promise.all([
    dynamicImport<LogInkRuntime['ink']>('ink'),
    dynamicImport<typeof ReactTypes>('react'),
  ])

  return {
    ink,
    React,
  }
}

export async function startInkInteractiveLog(
  git: SimpleGit,
  rows: GitLogRow[],
  streams: LogInkStreams = {},
  options: LogInkOptions = {}
): Promise<void> {
  const input = streams.input || process.stdin
  const output = streams.output || process.stdout
  const error = streams.error || process.stderr

  // Non-TTY fallback (CI logs, piped output) needs the rows up-front
  // because the renderer just dumps a static snapshot. Run the
  // deferred loader synchronously here when present so callers get
  // the same shape regardless of the entry path.
  if (!canStartLogInkTui(input, output)) {
    const fallbackRows = options.loadRows && rows.length === 0
      ? await options.loadRows()
      : rows
    await startInteractiveLog(git, fallbackRows, {
      appLabel: options.appLabel,
      input,
      output,
    })
    return
  }

  const runtime = await loadInkRuntime()
  const { ink, React } = runtime

  // Forward declared so the lifecycle handler can call back into the React
  // tree on SIGCONT to force a repaint after the user `fg`s.
  const resumeRef: { current: (() => void) | null } = { current: null }
  // Filled with Ink's suspendTerminal once the tree mounts (Ctrl+Z / `fg`).
  const suspendRef: { current: SuspendTerminal | null } = { current: null }
  // Filled by the app: how to put an error on the status line, and the commit
  // draft in progress for the error boundary to save (#2206).
  const reportErrorRef: { current: ((message: string) => void) | null } = { current: null }
  const recoveryRef: RecoveryRef = { current: {} }

  const theme = createLogInkTheme(options.theme)
  // Process-wide default so the ~200 `truncateCells` / `formatLogInkLoading`
  // call sites that don't thread an explicit `ascii` flag still render the
  // right ellipsis/dash dialect (see `chrome/text.ts`'s `setAsciiDialect`).
  setAsciiDialect(theme.ascii)

  const { Boundary } = createErrorBoundary(React, ink)
  const app = React.createElement(Boundary, { recoveryRef }, React.createElement(LogInkApp, {
    appLabel: options.appLabel || 'coco log',
    git,
    // Default-ON (#1355): the tip rotation is activity-suppressed with
    // a grace period, and the audience who needs it never finds an
    // opt-in. `logTui.idleTips: false` remains the opt-out.
    idleTipsEnabled: options.idleTips !== false,
    // Resolve undefined → true so the default flips on automatically.
    // An explicit `false` from config opts out.
    dateBucketingEnabled: options.dateBucketing !== false,
    // Undefined → on; explicit `false` opts out.
    syntaxHighlightEnabled: options.syntaxHighlight !== false,
    // Off by default (unlike the flags above) — see `LogInkOptions.mouse`.
    mouseEnabled: options.mouse === true,
    // Off by default — see `LogInkOptions.focusExpand`.
    focusExpandEnabled: options.focusExpand === true,
    ink,
    initialView: options.initialView || 'history',
    logArgv: options.logArgv,
    loadRows: options.loadRows,
    React,
    rows,
    theme,
    themeConfig: options.theme,
    resumeRef,
    suspendRef,
    reportErrorRef,
    recoveryRef,
  }))
  const instance = ink.render(app, getLogInkRenderOptions({ input, output, error, ascii: theme.ascii }))
  // Library errors (`Logger.error`, `console.error`) go on the status line
  // instead of over the frame. Before the app can report them they pass
  // through, so nothing is lost.
  const restoreStderr = installStderrCapture({
    onMessage: (message) => {
      const report = reportErrorRef.current
      if (!report) return false
      report(message)
      return true
    },
  })

  const lifecycle = installTerminalLifecycle({
    input,
    output,
    instance,
    onResume: () => resumeRef.current?.(),
    suspendRef,
    // A rejection nothing caught (a workflow that failed) goes on the status
    // line with a pointer to the log, instead of ending the session (#2206).
    onUnhandledRejection: (reason) => {
      const { logPath } = writeCrashLog({ source: 'unhandledRejection', error: reason })
      const where = logPath ? ` (details: ${logPath})` : ''
      reportErrorRef.current?.(`${summarizeError(reason)}${where}`)
    },
    mouse: options.mouse === true,
    isTerminalHandedOff,
  })

  // Editor and pinentry handoffs go through Ink's suspend once it is mounted.
  registerHandoffHost({
    // The ref holds Ink's overloaded `suspendTerminal`; the lifecycle types it
    // by its no-callback form, the handoff uses the callback form.
    suspendTerminal: () => suspendRef.current as unknown as SuspendTerminalFor | null,
    mouse: options.mouse === true,
  })

  // A signed commit may need a pinentry on the terminal (#2199): git work
  // that does gets the screen the way an editor does, then a repaint.
  registerTerminalHandoff((run) => {
    try {
      return runWithTerminalHandedOff({ stdin: input, out: output }, run)
    } finally {
      resumeRef.current?.()
    }
  })

  try {
    await instance.waitUntilExit()
  } finally {
    restoreStderr()
    registerTerminalHandoff(undefined)
    registerHandoffHost(undefined)
    lifecycle.dispose()
  }
}

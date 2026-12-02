/**
 * Points the runtime's `suspendRef` at Ink's `useApp().suspendTerminal`, so
 * the terminal lifecycle can suspend (Ctrl+Z / SIGTSTP) and resume (`fg` /
 * SIGCONT) through Ink. Ink then erases its frame, leaves the alt screen and
 * hands raw mode back on suspend, and forces a full redraw on resume. The ref
 * is cleared on unmount so a late signal falls back to the manual path.
 *
 * `React` is injected (per the runtime's convention) because the workstation
 * never statically imports React.
 */

import type * as ReactTypes from 'react'
import type { SuspendTerminal } from '../../chrome/terminalLifecycle'

export type UseSuspendRefDeps = {
  /** The runtime's suspend slot. Absent in test seams, where this is a no-op. */
  suspendRef?: { current: SuspendTerminal | null }
  /** Ink's `useApp().suspendTerminal`. Absent on Ink versions without it. */
  suspendTerminal?: SuspendTerminal
}

export function useSuspendRef(React: typeof ReactTypes, deps: UseSuspendRefDeps): void {
  const { suspendRef, suspendTerminal } = deps
  React.useEffect(() => {
    if (!suspendRef || !suspendTerminal) {
      return
    }
    suspendRef.current = suspendTerminal
    return () => {
      suspendRef.current = null
    }
  }, [suspendRef, suspendTerminal])
}

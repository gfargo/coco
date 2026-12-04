/**
 * Status-bar / footer renderer. Two-row layout, using the full
 * `height: 2` the footer already reserves:
 *
 *   Row 1 — keyboard hint band:
 *     ┌──── contextual hints ────┐                ┌──── globals ────┐
 *     ↑/↓ branches  ←/→ tab  …                    ? help · : cmds · q
 *
 *   Row 2 — status / feedback band:
 *     ⠋ main has no upstream — nothing to fetch.
 *
 * Row 2 is empty when there's no status message, idle tip, or error.
 * This is a behaviour change from the pre-0.54.2 single-row layout
 * where the status message sat awkwardly between the contextual and
 * global hints, getting visually crushed.
 *
 * The separation matters because:
 *   - status text and key hints serve different cognitive purposes
 *     (read vs. scan) and competing for the same row makes both
 *     harder to use,
 *   - long status messages (especially errors / multi-clause loading
 *     copy) no longer push global hints off screen or wrap into the
 *     hint cluster,
 *   - errors now keep the global hints visible — the user often
 *     needs `?` / `:` / `q` to *recover* from the error.
 *
 * Idle tips fill row 2 only when no real status message is set so the
 * tip cycle never overwrites genuine workflow feedback.
 *
 * Row 2 styling is kind-aware. Each statusKind gets its own theme
 * color and glyph prefix so the message is identifiable at a glance
 * — even with NO_COLOR set, the glyph alone communicates kind:
 *
 *   loading  →  spinner + accent  + bold
 *   error    →  ✗ / !  + danger   + bold
 *   warning  →  ⚠ / !  + warning  + bold
 *   success  →  ✓ / +  + success  + bold
 *   info     →  ℹ / i  + info     + bold
 *   idle tip →  no glyph + dim muted (passive)
 *
 * Pre-redesign success and loading both used `accent` (cyan), so the
 * user couldn't tell "done" from "in progress" by color alone. Each
 * kind now uses its dedicated theme color and ships an ASCII glyph
 * fallback for `theme.ascii` mode (TERM=dumb / vt100).
 *
 * Extracted from `src/workstation/runtime/inkRuntime.ts` as part of phase
 * 5a.7 of #890. Two-row layout introduced post-0.54.2; per-kind
 * colors + glyphs added in the same pass.
 */

import type * as ReactTypes from 'react'
import { pickThemedSpinnerFrame } from '../chrome/spinner'
import { cellWidth, truncateCells } from '../chrome/text'
import type { LogInkTheme } from '../chrome/theme'
import { en } from '../../lib/i18n/en'
import { t } from '../../lib/i18n/t'
import { getLogInkFooterHints } from '../../workstation/runtime/inkKeymap'
import type { LogInkState } from '../../workstation/runtime/inkViewModel'
import type { LogInkComponents, LogInkContext } from './types'

const CONTEXTUAL_SEPARATOR = '   '
const GLOBAL_SEPARATOR = ' · '

/**
 * Split a fitted hint cluster into styled spans: each hint's key (the text
 * before its first space) in the terminal's default foreground, its label
 * and the separators in `muted`. The whole band used to be muted AND dim,
 * which stacked two reductions and fell below readable contrast on most
 * presets (nord measured 1.69:1). Keys carry the information the eye scans
 * for, so they get full contrast; labels recede one step, not two.
 *
 * Splitting happens after width fitting, so a cluster that was truncated
 * mid-hint still renders: the cut hint just has a shorter label.
 */
function hintSpans(
  h: typeof ReactTypes.createElement,
  Text: LogInkComponents['Text'],
  text: string,
  separator: string,
  theme: LogInkTheme,
  keyPrefix: string
): ReactTypes.ReactNode[] {
  if (!text) return []
  const muted = theme.colors.muted
  const hints = text.split(separator)
  const spans: ReactTypes.ReactNode[] = []
  hints.forEach((hint, index) => {
    const space = hint.indexOf(' ')
    const key = space === -1 ? hint : hint.slice(0, space)
    // The separator rides on the label span so each hint is two spans.
    const tail = `${space === -1 ? '' : hint.slice(space)}${index < hints.length - 1 ? separator : ''}`
    spans.push(h(Text, { key: `${keyPrefix}k${index}` }, key))
    if (tail) spans.push(h(Text, { key: `${keyPrefix}l${index}`, color: muted }, tail))
  })
  return spans
}

export function renderFooter(
  h: typeof ReactTypes.createElement,
  components: LogInkComponents,
  state: LogInkState,
  context: LogInkContext,
  theme: LogInkTheme,
  idleTip?: string,
  spinnerFrame: number = 0,
  singlePane: boolean = false,
  /**
   * Terminal column count (#1354). When provided, row 1 is FITTED to
   * the width: contextual hints drop lowest-priority-first (each
   * view's hint list leads with its essentials, so the tail is the
   * exotic end) until both clusters fit on one line, and each cluster
   * renders as a single truncated Text so the row can never wrap —
   * wrapping pushed the height-2 box's status row (errors, spinners,
   * cancel hints) off-screen entirely at the default 120 columns.
   */
  width?: number
): ReactTypes.ReactElement {
  const { Box, Text } = components
  // Sidebar item count drives the per-tab footer hints — when items are
  // present the footer surfaces in-sidebar ops (checkout / apply / pop /
  // drop), otherwise it falls back to the generic "enter open" hint.
  const sidebarItemCount = (() => {
    switch (state.sidebarTab) {
      case 'branches': return context.branches?.localBranches.length
      case 'tags': return context.tags?.tags.length
      case 'stashes': return context.stashes?.stashes.length
      case 'worktrees': return context.worktreeList?.worktrees.length
      default: return undefined
    }
  })()
  // The single-pane pane switcher only makes sense in the plain
  // per-pane states. While an overlay or filter owns the screen the
  // visible pane is forced (split-plan → main; help / palette / theme /
  // gitignore / input prompt / confirmation / chord → inspector) or
  // input is captured, and Tab does something else — so the switcher
  // would point at a pane that isn't on screen. Suppress it then. Mirror
  // of the runtime's `forcedPane` derivation in `app.ts`.
  const overlayForcesPane = Boolean(
    state.splitPlan ||
      state.showHelp ||
      state.showViewKeys ||
      state.showCommandPalette ||
      state.showThemePicker ||
      state.gitignorePicker ||
      state.inputPrompt ||
      state.pendingConfirmationId ||
      state.pendingChoice ||
      state.pendingKey ||
      state.filterMode
  )
  const hints = getLogInkFooterHints({
    activeView: state.activeView,
    diffSource: state.diffSource,
    diffViewMode: state.diffViewMode,
    filterMode: state.filterMode,
    focus: state.focus,
    pendingKey: state.pendingKey,
    showCommandPalette: state.showCommandPalette,
    showHelp: state.showHelp,
    helpFilterMode: state.helpFilterMode,
    sidebarTab: state.sidebarTab,
    sidebarItemCount,
    bisectActive: Boolean(context.bisect?.active),
    compareBaseSet: Boolean(state.compareBase),
    splitPlanStatus: state.splitPlan?.status,
    singlePane: singlePane && !overlayForcesPane,
    // Peeking (#1135 v2) is a single-pane glance with focus on the
    // sidebar; the footer shows `v/esc → main` instead of the switcher.
    // Suppressed under an overlay (which owns the footer) just like the
    // switcher.
    peeking: Boolean(state.peekReturnFocus) && singlePane && !overlayForcesPane,
    undoStackSize: state.undoStack.length,
  })
  // Real status messages always win; idle tips only fill the slot when it
  // would otherwise be empty.
  const hasStatusMessage = Boolean(state.statusMessage)
  const isLoading = Boolean(state.statusLoading && hasStatusMessage)
  const isError = state.statusKind === 'error'
  const isWarning = state.statusKind === 'warning'
  const isSuccess = state.statusKind === 'success'
  // 'info' is the implicit kind when statusKind is undefined but
  // statusMessage is set — it's a deliberate status update, not an
  // idle tip, so it gets info treatment rather than the dim fallback.
  const isInfo = hasStatusMessage && !isError && !isWarning && !isSuccess && !isLoading
  const rawTrailing = state.statusMessage || idleTip || ''

  // Glyphs per kind so the message is identifiable even before reading
  // the color — improves scan-ability and degrades gracefully when the
  // terminal lacks color. ASCII fallback for `theme.ascii` mode (TERM
  // = dumb / vt100) where unicode glyphs render as garbage.
  //   loading  →  spinner (animated)
  //   error    →  ✗  / !
  //   warning  →  ⚠  / !
  //   success  →  ✓  / +
  //   info     →  ℹ  / i
  //   idle tip →  no glyph (passive)
  const glyph = ((): string => {
    if (isLoading) return pickThemedSpinnerFrame(spinnerFrame, theme.ascii)
    if (isError) return theme.ascii ? '!' : '✗'
    if (isWarning) return theme.ascii ? '!' : '⚠'
    if (isSuccess) return theme.ascii ? '+' : '✓'
    if (isInfo) return theme.ascii ? 'i' : 'ℹ'
    return ''
  })()
  // The status row is one row tall. A multi-line message (git stderr)
  // shows its first line plus a count of the rest, cut to the width, so
  // it can't wrap past the footer. `copy-last-error` copies the full text.
  const statusLines = rawTrailing.split(/\r?\n/).filter((line) => line.trim() !== '')
  const extraLines = statusLines.length - 1
  const firstLine = (statusLines[0] ?? '') + (extraLines > 0 ? ` (+${extraLines} more ${extraLines === 1 ? 'line' : 'lines'})` : '')
  const fullStatusBody = firstLine
    ? glyph
      ? `${glyph} ${firstLine}`
      : firstLine
    : ''
  const statusBody = width !== undefined
    ? truncateCells(fullStatusBody, Math.max(0, width - 2))
    : fullStatusBody

  // Row 2 color picks. Each kind gets its own theme color so success
  // and loading are visually distinct (was conflated under `accent`
  // pre-redesign — users couldn't tell "done" from "in progress").
  //   loading → accent  (cyan / preset blue)
  //   error   → danger  (red / preset red)
  //   warning → warning (yellow)
  //   success → success (green)
  //   info    → info    (blue / preset accent in light themes)
  //   idle    → undefined + dim (passive, blends with chrome)
  const statusColor = isError
    ? theme.colors.danger
    : isWarning
      ? theme.colors.warning
      : isSuccess
        ? theme.colors.success
        : isLoading
          ? theme.colors.accent
          : isInfo
            ? theme.colors.info
            : undefined
  const statusBold = isError || isWarning || isSuccess || isLoading || isInfo
  const statusDim = !statusBold

  // `g? more` (#2160) closes the contextual cluster whenever hints were left
  // out, by the per-view cap or by the width fit below, so the truncation
  // is discoverable instead of silent.
  const moreHint = t(en, 'keymap.footer.gMore')
  const withMore = (contextual: string[], more: boolean) =>
    (more ? [...contextual, moreHint] : contextual).join(CONTEXTUAL_SEPARATOR)
  let hintsText = withMore(hints.contextual, Boolean(hints.more))
  let globalText = hints.global.join(GLOBAL_SEPARATOR)
  if (width !== undefined) {
    // paddingX eats 2 cells; keep a minimum 2-cell space-between gap.
    const budget = Math.max(20, width - 2)
    const gap = 2
    // Globals are the recovery cluster (? / : / q) — they keep their
    // cells, clamped to the row as a last resort.
    globalText = truncateCells(globalText, budget)
    const fits = (text: string) => cellWidth(text) + gap + cellWidth(globalText) <= budget
    const contextual = [...hints.contextual]
    let dropped = Boolean(hints.more)
    while (contextual.length > 0 && !fits(contextual.join(CONTEXTUAL_SEPARATOR))) {
      contextual.pop()
      dropped = true
    }
    // `g? more` only goes in when it fits beside the hints that survived:
    // it must never be the reason a real hint is dropped.
    const more = dropped && fits(withMore(contextual, true))
    hintsText = truncateCells(
      withMore(contextual, more),
      Math.max(0, budget - gap - cellWidth(globalText))
    )
  }

  return h(Box, { flexDirection: 'column', height: 2, paddingX: 1 },
    // Row 1: contextual ↔ global hints. justifyContent pushes them
    // to opposite edges so the eye can scan each cluster as one
    // block instead of hunting through a single concatenated line.
    h(Box, { flexDirection: 'row', justifyContent: 'space-between' },
      h(Text, {}, ...hintSpans(h, Text, hintsText, CONTEXTUAL_SEPARATOR, theme, 'c')),
      h(Text, {}, ...hintSpans(h, Text, globalText, GLOBAL_SEPARATOR, theme, 'g'))
    ),
    // Row 2: status / loading / idle tip / error. Empty Text keeps
    // the row reserved when nothing's set so the surrounding layout
    // doesn't shift as status flips on/off.
    h(Text, {
      color: statusColor,
      dimColor: statusDim,
      bold: statusBold,
    }, statusBody)
  )
}

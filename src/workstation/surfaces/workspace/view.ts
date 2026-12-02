/**
 * React/Ink view layer for the workspace surface (#880).
 *
 * Translates the pure `render.ts` models into `<Text>` / `<Box>`
 * elements. Kept in its own module so `runtime.ts` doesn't carry
 * Ink-shaped JSX details and the pure model layer never imports
 * React.
 */

import type * as ReactTypes from 'react'
import type { TextProps } from 'ink'

import type { LogInkTheme } from '../../chrome/theme'
import { pickWorkstationGlyph } from '../../chrome/glyphs'
import { renderThemePickerOverlay } from '../../runtime/overlays'
import { focusBorderColor, panelTitle } from '../../runtime/utils'
import { padCells, truncateCells } from '../../chrome/text'
import { selectionRowProps } from '../../chrome/selection'

import type { WorkspaceComponents } from './runtime'
import { type PathCompletionResult } from './pathCompletion'
import {
    buildWorkspaceColumnHeaders,
    buildWorkspaceFooter,
    buildWorkspaceHeaderChips,
    buildWorkspaceHelpSections,
    buildWorkspaceListWindow,
    buildWorkspaceOnboarding,
    buildWorkspaceSidebar,
    shouldRailWorkspaceSidebar,
    type WorkspaceHeaderChip,
    type WorkspaceHelpRow,
    type WorkspaceListColumn,
    type WorkspaceListRow,
} from './render'
import { selectVisibleRepos, type WorkspaceState } from './state'

type RenderWorkspaceAppDeps = {
  React: typeof ReactTypes
  ink: WorkspaceComponents
  state: WorkspaceState
  theme: LogInkTheme
  appLabel: string
  filterDraft: string
  addRepoDraft: string
  addRepoCompletion: PathCompletionResult
  /** Clone-repo modal (`c`) state. */
  cloneUrl: string
  cloneTarget: string
  cloneField: 'url' | 'target'
  cloneCompletion: PathCompletionResult
  cloning: boolean
  /** Terminal width in cells. Caller resolves via Ink's useWindowSize. */
  columns: number
  /** Terminal height in rows. Caller resolves via Ink's useWindowSize. */
  rows: number
  /**
   * Tick counter for the per-row PR-fetch spinner. Caller increments
   * this on a setInterval while any row is mid-fetch.
   */
  spinnerTick: number
  /**
   * Reference timestamp for the list's relative-date column. The view
   * layer omits it (defaults to `new Date()`); tests pin it so the
   * "Xw ago" snapshots don't drift with real calendar time.
   */
  now?: Date
}

function toneColor(tone: WorkspaceListColumn['tone'], theme: LogInkTheme): string | undefined {
  if (theme.noColor) {
    return undefined
  }
  switch (tone) {
    case 'warn':
      return theme.colors.warning
    case 'ok':
      return theme.colors.success
    case 'dim':
      return theme.colors.muted
    case 'default':
    default:
      return undefined
  }
}

function focusLabel(focus: WorkspaceState['focus']): string {
  switch (focus) {
    case 'sidebar':
      return 'Tabs'
    case 'list':
      return 'List'
    case 'filter':
      return 'Filter'
    case 'add-repo':
      return 'Add'
    case 'clone-repo':
      return 'Clone'
    case 'confirm-delete':
      return 'Confirm'
    default:
      return 'List'
  }
}

function chipColor(tone: WorkspaceHeaderChip['tone'], theme: LogInkTheme): string | undefined {
  if (theme.noColor) return undefined
  switch (tone) {
    case 'accent':
      return theme.colors.accent
    case 'warn':
      return theme.colors.warning
    case 'dim':
      return theme.colors.muted
    case 'default':
    default:
      return undefined
  }
}

function renderHeader(deps: RenderWorkspaceAppDeps): ReactTypes.ReactElement {
  const { React, ink, state, theme, appLabel } = deps
  const { Box, Text } = ink
  const chips = buildWorkspaceHeaderChips(state, {
    appLabel,
    focusLabel: focusLabel(state.focus),
    now: deps.now,
  })
  const separator = ' · '
  // Interleave chips with a dim separator. Each chip gets its own Text
  // so its color survives the render — same shape as `coco ui`'s
  // chip header.
  const nodes: ReactTypes.ReactNode[] = []
  chips.forEach((chip, index) => {
    if (index > 0) {
      nodes.push(
        React.createElement(Text, { key: `sep-${index}`, dimColor: true }, separator)
      )
    }
    nodes.push(
      React.createElement(
        Text,
        {
          key: chip.id,
          bold: chip.bold,
          dimColor: chip.tone === 'dim',
          color: chipColor(chip.tone, theme),
        },
        chip.label
      )
    )
  })
  return React.createElement(
    Box,
    {
      borderColor: focusBorderColor(theme, true),
      borderStyle: theme.borderStyle,
      paddingX: 1,
    },
    ...nodes
  )
}

const SIDEBAR_WIDTH_EXPANDED = 22
const SIDEBAR_WIDTH_RAILED = 5
const SIDEBAR_LABEL_WIDTH = 9 // " Dirty " etc. — enough for the longest tab label

function sidebarWidthFor(deps: RenderWorkspaceAppDeps): number {
  const focused = deps.state.focus === 'sidebar'
  return shouldRailWorkspaceSidebar(deps.columns, focused)
    ? SIDEBAR_WIDTH_RAILED
    : SIDEBAR_WIDTH_EXPANDED
}

function renderSidebarRail(
  deps: RenderWorkspaceAppDeps,
  height: number
): ReactTypes.ReactElement {
  const { React, ink, state, theme } = deps
  const { Box, Text } = ink
  const focused = state.focus === 'sidebar' // never true while railed, but defensive
  const tabs = buildWorkspaceSidebar(state, theme.ascii)
  const rows = tabs.map((row) => {
    const tone = row.disabled
      ? { dimColor: true }
      : row.active
        ? { bold: true, color: theme.noColor ? undefined : theme.colors.accent }
        : { dimColor: true }
    // Single-glyph rail row. The active tab's glyph keeps its accent
    // even when the sidebar isn't focused so the user can still see
    // "which filter is on" at a glance.
    return React.createElement(
      Text,
      { key: row.tab, ...tone },
      ` ${row.glyph}`
    )
  })
  return React.createElement(
    Box,
    {
      borderColor: focusBorderColor(theme, focused),
      borderStyle: theme.borderStyle,
      flexDirection: 'column',
      flexShrink: 0,
      height,
      paddingX: 0,
      width: SIDEBAR_WIDTH_RAILED,
    },
    React.createElement(Text, { dimColor: true }, ' »'),
    ...rows
  )
}

function renderSidebar(
  deps: RenderWorkspaceAppDeps,
  height: number
): ReactTypes.ReactElement {
  const { React, ink, state, theme } = deps
  const { Box, Text } = ink
  const focused = state.focus === 'sidebar'

  if (shouldRailWorkspaceSidebar(deps.columns, focused)) {
    return renderSidebarRail(deps, height)
  }

  const tabs = buildWorkspaceSidebar(state, theme.ascii)
  const widest = tabs.reduce((acc, row) => Math.max(acc, row.label.length), SIDEBAR_LABEL_WIDTH)
  const rows = tabs.map((row) => {
    // The `key` is on each call site (caret/glyph/label/count) so we
    // don't recycle the same key string across siblings — that tripped
    // React's dup-key warning when both the caret cell and the label
    // cell shared `{ key: 'label' }` via the same props object.
    //
    // Props are built as plain literals (rather than mutated) because
    // Ink's TextProps fields are `readonly`. The tone choices follow
    // a small decision matrix:
    //   active + focused: bold + accent on both label and glyph
    //   active + unfocused: bold + glyph keeps accent so the user
    //     can still see "which filter is on" without the focus cue
    //   inactive + disabled: dim everything
    //   inactive + enabled: glyph in muted color (it's a visual key,
    //     never relying on color alone since the glyph itself is the
    //     primary signal)
    const useColor = !theme.noColor
    const labelProps: TextProps = row.active
      ? { bold: true, color: focused && useColor ? theme.colors.accent : undefined }
      : row.disabled
        ? { dimColor: true }
        : {}
    const glyphProps: TextProps = row.active
      ? { bold: true, color: useColor ? theme.colors.accent : undefined }
      : row.disabled
        ? { dimColor: true }
        : { color: useColor ? theme.colors.muted : undefined }
    const cursor = row.active ? '›' : ' '
    const paddedLabel = row.label.padEnd(widest)
    const countText = row.count > 0 ? String(row.count) : '·'
    return React.createElement(
      Box,
      { key: row.tab, flexDirection: 'row' },
      React.createElement(Text, { ...labelProps, key: 'caret' }, `${cursor} `),
      React.createElement(Text, { ...glyphProps, key: 'glyph' }, `${row.glyph} `),
      React.createElement(Text, { ...labelProps, key: 'label' }, paddedLabel),
      React.createElement(
        Text,
        {
          key: 'count',
          dimColor: !row.active,
          color: row.active && !theme.noColor ? theme.colors.accent : undefined,
        },
        ` ${countText}`
      )
    )
  })
  return React.createElement(
    Box,
    {
      borderColor: focusBorderColor(theme, focused),
      borderStyle: theme.borderStyle,
      flexDirection: 'column',
      flexShrink: 0,
      height,
      paddingX: 1,
      width: SIDEBAR_WIDTH_EXPANDED,
    },
    React.createElement(Text, { bold: true }, panelTitle('Tabs', focused)),
    ...rows
  )
}

const COLUMN_GAP = 1
// Cursor prefix is 2 cells: caret + trailing space. The caret swaps
// between `↵` (cursored + list focus, since Enter drills in) and
// `›` (cursored + non-list focus, where Enter is repurposed). Other
// rows render two blanks so the table stays aligned regardless of
// which row is selected.
const CURSOR_PREFIX_WIDTH = 2

function renderListRow(
  deps: RenderWorkspaceAppDeps,
  row: WorkspaceListRow,
  key: string
): ReactTypes.ReactElement {
  const { React, ink, theme, state } = deps
  const { Text } = ink
  // Single-glyph cursor that doubles as the drill-in hint when
  // appropriate. `↵` reads as "Enter to open this row" inline; `›`
  // is the fallback when Enter is repurposed (filter / add-repo /
  // confirm-delete focus). Replaces the earlier `›↵` pair which
  // landed on the screen as visual noise.
  const cursorGlyph = row.cursor
    ? state.focus === 'list'
      ? pickWorkstationGlyph('enter', theme.ascii)
      : pickWorkstationGlyph('chevron', theme.ascii)
    : ' '
  // One line of text, like every other list surface, so the cursor row can
  // carry the shared selection treatment (#2162): the selection background
  // with its contrast-checked foreground, reverse video under NO_COLOR, and an
  // underline while the list is not the focused input. Columns are padded to
  // their width so the bar runs through the gaps.
  const focused = state.focus === 'list'
  const onBar = row.cursor && focused && !theme.noColor
  const lastIndex = row.columns.length - 1
  const cells = row.columns.map((column, index) => {
    const tonedColor = !theme.noColor ? toneColor(column.tone, theme) : undefined
    // On the selection bar a cell yields its own colour to the row's
    // contrast-checked foreground; elsewhere it keeps its semantic tone.
    const textProps: TextProps = onBar
      ? {}
      : row.cursor
        ? {
          bold: column.primary,
          color: !theme.noColor && column.primary ? theme.colors.accent : tonedColor,
        }
        : {
          dimColor: column.tone === 'dim',
          color: tonedColor,
        }
    const cellWidth = column.width + (index < lastIndex ? COLUMN_GAP : 0)
    return React.createElement(
      Text,
      { key: column.key, ...textProps },
      padCells(truncateCells(column.text, column.width), cellWidth)
    )
  })
  return React.createElement(
    Text,
    { key, wrap: 'truncate', ...selectionRowProps(theme, row.cursor, focused) },
    React.createElement(
      Text,
      onBar
        ? {}
        : {
          bold: row.cursor,
          color: row.cursor && !theme.noColor ? theme.colors.accent : undefined,
        },
      padCells(`${cursorGlyph} `, CURSOR_PREFIX_WIDTH)
    ),
    ...cells
  )
}

/**
 * Centered empty-state rendered when there's nothing to show in the
 * list (loading, no repos discovered, or filtered to zero). Uses
 * Box marginLeft to center horizontally — cheaper than computing a
 * perfect width and skipping cells, and visually equivalent.
 */
function renderEmptyState(
  deps: RenderWorkspaceAppDeps,
  width: number
): ReactTypes.ReactElement {
  const { React, ink, state, theme } = deps
  const { Box, Text } = ink
  const variant: 'loading' | 'no-repos' | 'no-matches' = state.loading
    ? 'loading'
    : state.overview.repos.length === 0
      ? 'no-repos'
      : 'no-matches'
  const glyph = variant === 'loading'
    ? pickWorkstationGlyph('half', theme.ascii)
    : variant === 'no-repos'
      ? pickWorkstationGlyph('empty', theme.ascii)
      : pickWorkstationGlyph('hollow', theme.ascii)
  const headline =
    variant === 'loading'
      ? 'Scanning configured roots…'
      : variant === 'no-repos'
        ? 'No repositories discovered'
        : 'No repos match the current filter'
  const detail =
    variant === 'no-repos'
      ? 'Press `a` to add a repo by path, or configure `workspace.roots`.'
      : variant === 'no-matches'
        ? 'Press `esc` to clear the filter, or `tab` to change the sidebar tab.'
        : ''
  return React.createElement(
    Box,
    {
      key: 'empty',
      flexDirection: 'column',
      alignItems: 'center',
      width,
      marginTop: 2,
    },
    React.createElement(
      Text,
      {
        bold: true,
        color: variant === 'no-repos' && !theme.noColor ? theme.colors.muted : undefined,
      },
      `${glyph}  ${headline}`
    ),
    detail
      ? React.createElement(Text, { dimColor: true, key: 'detail' }, detail)
      : null
  )
}

function renderColumnHeader(
  deps: RenderWorkspaceAppDeps,
  width: number
): ReactTypes.ReactElement {
  const { React, ink, theme } = deps
  const { Box, Text } = ink
  const headers = buildWorkspaceColumnHeaders(width)
  const cells = headers.map((header, index) =>
    React.createElement(
      Box,
      {
        key: header.key,
        width: header.width + (index < headers.length - 1 ? COLUMN_GAP : 0),
        flexShrink: 0,
      },
      React.createElement(
        Text,
        // One reduction, not two: muted when there is color, dim when there
        // isn't. Muted + dim together fell below readable contrast.
        theme.noColor ? { dimColor: true } : { color: theme.colors.muted },
        header.label
      )
    )
  )
  return React.createElement(
    Box,
    { flexDirection: 'row' },
    React.createElement(Box, { width: CURSOR_PREFIX_WIDTH, flexShrink: 0 }),
    ...cells
  )
}

function renderListBody(
  deps: RenderWorkspaceAppDeps,
  width: number,
  height: number
): ReactTypes.ReactElement {
  const { React, ink, state, theme } = deps
  const { Box, Text } = ink
  const focused = state.focus !== 'sidebar'

  // Reserve: 1 row each for panel title, column header, top chevron,
  // bottom chevron, plus 2 for the border — 6 rows total (#1347: at 5,
  // the inner content overflowed the fixed-height Box by one row and
  // Ink clipped the bottom chevron / last repo row). Floor at 1 so we
  // always render at least one row of content.
  const reservedChrome = 6
  const listRows = Math.max(1, height - reservedChrome)
  const windowed = buildWorkspaceListWindow(state, {
    width,
    rows: listRows,
    spinnerTick: deps.spinnerTick,
    now: deps.now,
    ascii: theme.ascii,
  })
  const visibleRepos = selectVisibleRepos(state)

  // The live draft wins while the prompt is open — checking the
  // committed filter first meant re-editing an applied filter (`/` with
  // one active) showed the stale committed text with no cursor, and
  // typing gave zero feedback until Enter.
  const filterChip = state.focus === 'filter'
    ? `  ·  filter: ${deps.filterDraft}_`
    : state.filter
      ? `  ·  filter: ${state.filter}`
      : ''
  // Half-circle ◐ reads as "in progress" without animation; pairs
  // nicely with the text so the column doesn't depend on color alone.
  const headerRight = state.loading
    ? '◐ loading repos…'
    : `${visibleRepos.length} visible${filterChip}`

  const lines: ReactTypes.ReactNode[] = windowed.rows.length === 0
    ? [renderEmptyState(deps, width)]
    : windowed.rows.map((row, index) =>
      renderListRow(deps, row, `row-${windowed.hiddenAbove + index}`)
    )

  // Scroll chevrons render as fixed-height single-cell rows. Always
  // present (blank when nothing hidden) so the panel layout doesn't
  // shift as the user scrolls — keeps the visual frame steady.
  const topChevron = React.createElement(
    Text,
    { key: 'chevron-top', dimColor: true },
    windowed.hiddenAbove > 0 ? `↑ ${windowed.hiddenAbove} more` : ' '
  )
  const bottomChevron = React.createElement(
    Text,
    { key: 'chevron-bottom', dimColor: true },
    windowed.hiddenBelow > 0 ? `↓ ${windowed.hiddenBelow} more` : ' '
  )

  return React.createElement(
    Box,
    {
      borderColor: focusBorderColor(theme, focused),
      borderStyle: theme.borderStyle,
      flexDirection: 'column',
      flexGrow: 1,
      height,
      paddingX: 1,
    },
    // Panel title — kept on its own row, never crowded by the
    // scroll indicator (which used to overlap when content reflowed).
    React.createElement(
      Box,
      { justifyContent: 'space-between' },
      React.createElement(Text, { bold: true }, panelTitle('Workspace', focused)),
      React.createElement(Text, { dimColor: true }, headerRight)
    ),
    renderColumnHeader(deps, width),
    topChevron,
    ...lines,
    bottomChevron
  )
}

function renderHelpRow(
  deps: RenderWorkspaceAppDeps,
  row: WorkspaceHelpRow,
  glyphWidth: number,
  keysWidth: number,
  key: string
): ReactTypes.ReactElement {
  const { React, ink, theme } = deps
  const { Box, Text } = ink
  return React.createElement(
    Box,
    { key, flexShrink: 0, flexDirection: 'row' },
    React.createElement(
      Box,
      { width: glyphWidth, flexShrink: 0 },
      React.createElement(
        Text,
        { color: theme.noColor ? undefined : theme.colors.accent, bold: true },
        ` ${row.glyph ?? ' '} `
      )
    ),
    React.createElement(
      Box,
      { width: keysWidth, flexShrink: 0 },
      React.createElement(
        Text,
        { color: theme.noColor ? undefined : theme.colors.success, bold: true },
        row.keys
      )
    ),
    React.createElement(Text, null, row.description)
  )
}

/**
 * Total scrollable body rows in the help overlay — one title per
 * section, optional subtitle, its rows, and an inter-section spacer.
 * MUST mirror the body construction in `renderHelpOverlay` below.
 */
function workspaceHelpBodyRowCount(): number {
  const sections = buildWorkspaceHelpSections()
  return sections.reduce(
    (count, section, index) =>
      count +
      1 +
      (section.subtitle ? 1 : 0) +
      section.rows.length +
      (index < sections.length - 1 ? 1 : 0),
    0
  )
}

/**
 * Rows left for content once the "above" indicator (if any) has taken
 * its row — shared by `resolveWorkspaceHelpScrollWindow` and
 * `workspaceHelpMaxOffset` (#1594) so the two can't drift apart: the
 * true bottom of the scroll (`offset > 0`, nothing left below) always
 * shows the "above" indicator and never the "below" one, so exactly
 * one row — not two — is reserved there.
 */
function workspaceHelpRowsAfterAboveIndicator(visibleRows: number): number {
  return Math.max(0, visibleRows - 1)
}

/**
 * Resolves the scroll window for the help overlay's "more above" /
 * "more below" pagination (#1594). Two-pass, to avoid a circular
 * "does an indicator show" <-> "how many rows are visible" dependency:
 * only reserve a row for `hasMoreBelow` after confirming the remaining
 * content doesn't already fit in the window left over once `hasMoreAbove`
 * (if any) has taken its row. Reserving for both unconditionally — the
 * previous behavior — shrinks the window by 2 at the true bottom (where
 * `hasMoreAbove` is true because `offset > 0`), permanently hiding the
 * last `windowSize`-worth of rows and leaving `hasMoreBelow` stuck true.
 */
function resolveWorkspaceHelpScrollWindow(
  visibleRows: number,
  offset: number,
  contentLength: number
): { windowSize: number; hasMoreAbove: boolean; hasMoreBelow: boolean } {
  const hasMoreAbove = offset > 0
  const afterAbove = hasMoreAbove ? workspaceHelpRowsAfterAboveIndicator(visibleRows) : visibleRows
  const remaining = contentLength - offset
  if (remaining <= afterAbove) {
    return { windowSize: afterAbove, hasMoreAbove, hasMoreBelow: false }
  }
  return { windowSize: Math.max(0, afterAbove - 1), hasMoreAbove, hasMoreBelow: true }
}

/**
 * Ceiling for `helpScrollOffset` at the given terminal height. The
 * reducer clamps against this (passed with the scroll action) so the
 * offset can't grow past the end invisibly — holding `j` at the bottom
 * used to keep incrementing state, and `k` then spent N presses
 * unwinding the excess before the view moved.
 *
 * At the true bottom only the "above" indicator shows (#1594) — the
 * ceiling reserves a single row for it via
 * `workspaceHelpRowsAfterAboveIndicator`, not two, so the last body
 * rows stay reachable.
 */
export function workspaceHelpMaxOffset(rows: number): number {
  const HEADER_ROWS = 3
  const overlayChromeRows = 4
  const visibleRows = Math.max(4, rows - HEADER_ROWS - FOOTER_HEIGHT - overlayChromeRows)
  const bodyRowCount = workspaceHelpBodyRowCount()
  if (bodyRowCount <= visibleRows) return 0
  return Math.max(0, bodyRowCount - workspaceHelpRowsAfterAboveIndicator(visibleRows))
}

function renderHelpOverlay(deps: RenderWorkspaceAppDeps): ReactTypes.ReactElement | null {
  if (!deps.state.showHelp) {
    return null
  }
  const { React, ink, theme } = deps
  const { Box, Text } = ink
  const sections = buildWorkspaceHelpSections()
  const allRows = sections.flatMap((section) => section.rows)
  // Columns: glyph cell (4 cells) · keys (padded to longest) · description.
  const glyphWidth = 4
  const keysWidth = Math.max(
    14,
    allRows.reduce((acc, row) => Math.max(acc, row.keys.length), 0) + 4
  )

  // Body lines — every scrollable row below the pinned title. Built as
  // a flat list (section title → optional subtitle → rows → inter-section
  // spacer) so we can window it against the available height. Each entry
  // is `flexShrink: 0` so Ink never crushes rows on top of each other
  // when the keymap is taller than the panel (which used to collapse the
  // title and the first category onto the same line).
  const body: ReactTypes.ReactNode[] = []
  sections.forEach((section, sIndex) => {
    body.push(
      React.createElement(
        Text,
        {
          key: `section-${sIndex}-title`,
          bold: true,
          color: theme.noColor ? undefined : theme.colors.muted,
        },
        section.title.toUpperCase()
      )
    )
    if (section.subtitle) {
      body.push(
        React.createElement(
          Text,
          { key: `section-${sIndex}-subtitle`, dimColor: true },
          ` ${section.subtitle}`
        )
      )
    }
    section.rows.forEach((row, rIndex) => {
      body.push(
        renderHelpRow(deps, row, glyphWidth, keysWidth, `row-${sIndex}-${rIndex}`)
      )
    })
    if (sIndex < sections.length - 1) {
      body.push(React.createElement(Text, { key: `section-${sIndex}-spacer` }, ''))
    }
  })

  // Vertical budget: the overlay shares the column with the header
  // (3 rows) and footer (FOOTER_HEIGHT). Its own chrome eats the border
  // (2), the pinned title (1) and the title/body separator (1). Whatever
  // is left is the window we slide the body through.
  const HEADER_ROWS = 3
  const overlayChromeRows = 4
  const visibleRows = Math.max(
    4,
    deps.rows - HEADER_ROWS - FOOTER_HEIGHT - overlayChromeRows
  )
  // Ceiling-clamp the offset here (the reducer only floors at 0) so
  // scrolling past the end sticks at the last row instead of revealing
  // blank space. Calls the exported `workspaceHelpMaxOffset` directly
  // (#1594) rather than re-deriving the same formula inline, so the
  // reducer's clamp and this render-time clamp can't drift apart.
  const maxOffset = workspaceHelpMaxOffset(deps.rows)
  const offset = Math.min(deps.state.helpScrollOffset, maxOffset)

  const children: ReactTypes.ReactNode[] = []

  // Title bar — accent-tinged, matches the chip-style header on the
  // main surface so the help reads as the same app, just a different
  // panel. Pinned above the scrolling body.
  children.push(
    React.createElement(
      Box,
      { key: 'title', flexShrink: 0, flexDirection: 'row', justifyContent: 'space-between' },
      React.createElement(
        Box,
        { key: 'title-left', flexDirection: 'row' },
        React.createElement(
          Text,
          { bold: true, color: theme.noColor ? undefined : theme.colors.accent },
          ' ?  coco workspace'
        ),
        React.createElement(Text, { dimColor: true }, '  keymap · '),
        React.createElement(Text, { dimColor: true }, `${allRows.length} bindings`)
      ),
      React.createElement(
        Text,
        { dimColor: true },
        'esc / ? to close '
      )
    )
  )
  children.push(React.createElement(Text, { key: 'title-sep', dimColor: true }, ''))

  // "more above" / "more below" hints each consume a window row so they
  // don't push body content off-screen. Mirrors the `coco ui` overlay.
  // #1594 — resolved via the shared two-pass helper (see its doc
  // comment) so the true bottom doesn't reserve a row for BOTH
  // indicators (which permanently hid the last two body rows).
  const { windowSize, hasMoreAbove, hasMoreBelow } =
    resolveWorkspaceHelpScrollWindow(visibleRows, offset, body.length)
  if (hasMoreAbove) {
    children.push(
      React.createElement(
        Text,
        { key: 'more-above', dimColor: true },
        ' ↑ more above (j/k or ↑/↓ to scroll)'
      )
    )
  }

  children.push(...body.slice(offset, offset + windowSize))

  if (hasMoreBelow) {
    children.push(
      React.createElement(
        Text,
        { key: 'more-below', dimColor: true },
        ' ↓ more below (j/k or ↑/↓ to scroll)'
      )
    )
  }

  return React.createElement(
    Box,
    {
      borderColor: focusBorderColor(theme, true),
      borderStyle: theme.borderStyle,
      flexDirection: 'column',
      flexShrink: 0,
      paddingX: 1,
    },
    ...children
  )
}

function renderOnboardingBanner(deps: RenderWorkspaceAppDeps): ReactTypes.ReactElement | null {
  const model = buildWorkspaceOnboarding(deps.state)
  if (!model.show) {
    return null
  }
  const { React, ink, theme } = deps
  const { Box, Text } = ink
  const lines = [model.emptyHint, model.populatedHint].filter(Boolean) as string[]
  return React.createElement(
    Box,
    {
      borderColor: focusBorderColor(theme, true),
      borderStyle: theme.borderStyle,
      flexDirection: 'column',
      paddingX: 1,
    },
    React.createElement(Text, { bold: true }, 'Welcome to `coco workspace`'),
    ...lines.map((line, idx) => React.createElement(Text, { key: idx }, line)),
    React.createElement(Text, { dimColor: true }, 'Any keypress dismisses this banner.')
  )
}

function renderConfirmDelete(deps: RenderWorkspaceAppDeps): ReactTypes.ReactElement | null {
  if (deps.state.focus !== 'confirm-delete' || !deps.state.pendingDeletePath) {
    return null
  }
  const { React, ink, theme } = deps
  const { Box, Text } = ink
  return React.createElement(
    Box,
    {
      borderColor: focusBorderColor(theme, true),
      borderStyle: theme.borderStyle,
      flexDirection: 'column',
      paddingX: 1,
    },
    React.createElement(Text, { bold: true }, `Remove ${deps.state.pendingDeletePath}?`),
    React.createElement(
      Text,
      { dimColor: true },
      'Only removes the entry from the known-repos store · the repo on disk is untouched.'
    ),
    React.createElement(Text, { color: toneColor('warn', theme) }, 'press y to confirm · any other key to cancel')
  )
}

function renderAddRepoPrompt(deps: RenderWorkspaceAppDeps): ReactTypes.ReactElement | null {
  if (deps.state.focus !== 'add-repo') {
    return null
  }
  const { React, ink, theme, addRepoDraft, addRepoCompletion } = deps
  const { Box, Text } = ink
  const completionLine = addRepoCompletion.completions.slice(0, 8).join('  ')
  const hint =
    addRepoCompletion.completions.length === 0
      ? 'no matches'
      : `${addRepoCompletion.completions.length} match${
        addRepoCompletion.completions.length === 1 ? '' : 'es'
      } · tab to extend · * = git repo`
  return React.createElement(
    Box,
    {
      borderColor: focusBorderColor(theme, true),
      borderStyle: theme.borderStyle,
      flexDirection: 'column',
      paddingX: 1,
    },
    React.createElement(Text, { bold: true }, `Add repo: ${addRepoDraft}_`),
    React.createElement(Text, { dimColor: true }, hint),
    completionLine
      ? React.createElement(Text, { color: toneColor('dim', theme) }, completionLine)
      : null
  )
}

function renderCloneRepoPrompt(deps: RenderWorkspaceAppDeps): ReactTypes.ReactElement | null {
  if (deps.state.focus !== 'clone-repo') {
    return null
  }
  const { React, ink, theme, cloneUrl, cloneTarget, cloneField, cloneCompletion, cloning } = deps
  const { Box, Text } = ink
  const urlActive = cloneField === 'url' && !cloning
  const targetActive = cloneField === 'target' && !cloning
  // Truncate to the panel interior — a directory with many matches
  // would otherwise wrap the line and push the modal past its
  // reserved height.
  const completionLine = truncateCells(
    cloneCompletion.completions.slice(0, 8).join('  '),
    Math.max(20, deps.columns - 8)
  )
  const hint = cloning
    ? 'Cloning… this can take a moment for large repos.'
    : cloneField === 'url'
      ? 'Paste a remote URL (https or git@…), then enter for the destination.'
      : 'Edit the destination · tab to complete · enter to clone · esc to cancel'
  return React.createElement(
    Box,
    {
      borderColor: focusBorderColor(theme, true),
      borderStyle: theme.borderStyle,
      flexDirection: 'column',
      paddingX: 1,
    },
    React.createElement(Text, { bold: true }, 'Clone a repository'),
    React.createElement(
      Text,
      { color: urlActive ? undefined : toneColor('dim', theme) },
      `  URL:  ${cloneUrl}${urlActive ? '_' : ''}`
    ),
    React.createElement(
      Text,
      { color: targetActive ? undefined : toneColor('dim', theme) },
      `  Into: ${cloneTarget}${targetActive ? '_' : ''}`
    ),
    React.createElement(Text, { dimColor: true }, hint),
    completionLine && targetActive
      ? React.createElement(Text, { color: toneColor('dim', theme) }, completionLine)
      : null
  )
}

const FOOTER_HEIGHT = 4 // 2 borders + hint row + status row

/**
 * One line, whatever the message: newlines and runs of whitespace become single
 * spaces. The footer is a fixed 4 rows (2 borders, hints, status), so a status
 * that wrapped squeezed the hints row out of the box (#2166).
 */
export function flattenStatusText(status: string): string {
  return status.replace(/\s*[\r\n]+\s*/g, ' ').replace(/[ \t]{2,}/g, ' ').trim()
}

function renderFooter(deps: RenderWorkspaceAppDeps): ReactTypes.ReactElement {
  const { React, ink, state, theme } = deps
  const { Box, Text } = ink
  const model = buildWorkspaceFooter(state)
  // Always render the status row (placeholder when empty) so the
  // footer height never changes with state. Without this, the body
  // height shifted by a row every time a status banner came and went,
  // forcing the panel chrome to reflow.
  const statusContent = flattenStatusText(model.status ?? '')
  const contextualText = model.contextual.join('   ')
  const globalText = model.global.join(' · ')
  return React.createElement(
    Box,
    {
      borderColor: focusBorderColor(theme, false),
      borderStyle: theme.borderStyle,
      paddingX: 1,
      flexDirection: 'column',
      height: FOOTER_HEIGHT,
    },
    // Row 1: contextual ↔ global hints. justifyContent pushes them
    // to opposite edges so the eye scans each cluster as one block —
    // same shape as `coco ui`'s footer post-0.54.2 redesign.
    React.createElement(
      Box,
      { flexDirection: 'row', justifyContent: 'space-between' },
      React.createElement(Text, { dimColor: true }, contextualText),
      React.createElement(Text, { dimColor: true }, globalText)
    ),
    React.createElement(
      Text,
      {
        color: model.status ? toneColor('warn', theme) : undefined,
        dimColor: !model.status,
        // Always one row. Middle truncation keeps both ends: the cause at the
        // start and, for failures, "Press r to retry." at the end (#2166).
        wrap: 'truncate-middle',
      },
      statusContent || ' '
    )
  )
}

/**
 * Lay out vertical space for the workspace. Reserves rows for the
 * header (3 cells: top border + content + bottom border), the footer
 * (3 cells minimum, +1 when a status is set), and any overlay panels
 * currently showing. Body height is what's left, floored at 8 so the
 * list panel always renders something even on a tiny terminal.
 */
function computeBodyHeight(deps: RenderWorkspaceAppDeps): number {
  const HEADER_ROWS = 3
  // Footer height is now fixed (#1063 polish) so the body height
  // doesn't shift as status banners appear / disappear.
  const FOOTER_ROWS = FOOTER_HEIGHT
  const onboardingRows = buildWorkspaceOnboarding(deps.state).show ? 5 : 0
  const addRepoRows = deps.state.focus === 'add-repo' ? 5 : 0
  // Clone modal: border (2) + title + URL + Into + hint = 6, plus the
  // completion line exactly when the renderer shows it (target field
  // active with matches) — reserving 6 flat overflowed the screen by
  // one row mid-tab-completion, clipping the footer where clone errors
  // are surfaced.
  const cloneCompletionRow =
    deps.cloneField === 'target' && !deps.cloning && deps.cloneCompletion.completions.length > 0
      ? 1
      : 0
  const cloneRows = deps.state.focus === 'clone-repo' ? 6 + cloneCompletionRow : 0
  const confirmRows = deps.state.focus === 'confirm-delete' ? 5 : 0
  const reserved = HEADER_ROWS + FOOTER_ROWS + onboardingRows + addRepoRows + cloneRows + confirmRows
  return Math.max(8, deps.rows - reserved)
}

export function renderWorkspaceApp(deps: RenderWorkspaceAppDeps): ReactTypes.ReactElement {
  const { React, ink } = deps
  const { Box } = ink
  const bodyWidth = Math.max(40, deps.columns - 4)
  // Lock the root box to the terminal height so Ink never paints past
  // the screen. Same shape as `coco ui`'s root.
  const rootHeight = Math.max(10, deps.rows)
  // Help is modal — when it's up, replace the main list/sidebar pair
  // with the help panel so the user isn't distracted by background
  // updates while reading.
  if (deps.state.showHelp) {
    return React.createElement(
      Box,
      { flexDirection: 'column', height: rootHeight },
      renderHeader(deps),
      renderHelpOverlay(deps),
      renderFooter(deps)
    )
  }
  // Theme picker is modal too — the chrome live-previews underneath via
  // the reactive `deps.theme`, while the overlay replaces the body.
  if (deps.state.showThemePicker) {
    return React.createElement(
      Box,
      { flexDirection: 'column', height: rootHeight },
      renderHeader(deps),
      renderThemePickerOverlay(
        React.createElement,
        { Box: ink.Box, Text: ink.Text },
        deps.state.themePickerFilter,
        deps.state.themePickerIndex,
        bodyWidth,
        deps.theme,
        true,
        computeBodyHeight(deps)
      ),
      renderFooter(deps)
    )
  }
  const bodyHeight = computeBodyHeight(deps)
  return React.createElement(
    Box,
    { flexDirection: 'column', height: rootHeight },
    renderHeader(deps),
    React.createElement(
      Box,
      { flexDirection: 'row', height: bodyHeight },
      renderSidebar(deps, bodyHeight),
      renderListBody(deps, bodyWidth - sidebarWidthFor(deps) - 2, bodyHeight)
    ),
    renderOnboardingBanner(deps),
    renderAddRepoPrompt(deps),
    renderCloneRepoPrompt(deps),
    renderConfirmDelete(deps),
    renderFooter(deps)
  )
}

export type { RenderWorkspaceAppDeps }

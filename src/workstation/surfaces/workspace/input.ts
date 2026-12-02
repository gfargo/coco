import type { Key as InkKey } from 'ink'

import { filterThemePresets, getThemePickerSelectionFor } from '../../../workstation/runtime/inkViewModel'
import type { WorkspaceAction, WorkspaceState } from './state'

/**
 * Key descriptor for the workspace surface. A wrapped `Partial<Key>`
 * — Ink's real `Key` has every flag as required `boolean`, but tests
 * (and the resolver's branch-by-branch reads) want the cleaner
 * "either it's true or it's missing" shape. The runtime passes Ink's
 * fully-populated `Key` instance straight through; the structural
 * widening is purely a test ergonomics win.
 *
 * Type-only import: the `import type` is erased at compile time so
 * the pure input layer still doesn't pull Ink into its bundle.
 */
export type WorkspaceInputKey = Partial<InkKey>

export type WorkspaceInputIntent =
  | { kind: 'action'; action: WorkspaceAction }
  | { kind: 'quit' }
  | { kind: 'drill-in' }
  | { kind: 'refresh' }
  | { kind: 'refresh-row' }
  | { kind: 'sync'; mode: 'fetch' | 'pull'; scope: 'row' | 'all' }
  | { kind: 'add-repo' }
  | { kind: 'clone-repo' }
  | { kind: 'request-delete' }
  | { kind: 'confirm-delete' }
  | { kind: 'apply-theme'; preset: string }
  | { kind: 'noop' }

/**
 * Pure key → intent mapping. The runtime decides what to do with the
 * intent (dispatch an action, exit Ink, kick off a refresh
 * workflow). Keeps testability tight: the reducer takes actions,
 * the runtime takes intents, neither one ever needs to mock keypress
 * machinery.
 *
 * Keymap:
 *   j / ↓             move cursor down
 *   k / ↑             move cursor up
 *   g                 jump to top
 *   G                 jump to bottom
 *   tab / shift-tab   cycle sidebar tab forward / backward
 *   s                 cycle sort mode
 *   /                 enter filter prompt
 *   esc               clear filter / quit when no filter
 *   q                 quit
 *   r                 refresh (rescan roots)
 *   f / F             fetch cursored repo / all visible repos
 *   p / P             fast-forward pull cursored repo / all visible (clean, behind)
 *   a                 add-repo prompt (PR4 wires this up)
 *   enter             drill into the cursored repo (PR3 wires this up)
 *
 * The filter-input mode is owned by the runtime (Ink's TextInput-style
 * shim is hard to model in a pure unit) — when state.focus === 'filter'
 * this handler returns `noop` for non-escape keys so the runtime can
 * route them into the prompt. Escape always returns to list focus.
 */
export function resolveWorkspaceInput(
  input: string,
  key: WorkspaceInputKey,
  state: WorkspaceState
): WorkspaceInputIntent {
  // Help overlay is modal — Esc / `?` close it, every other key is
  // dropped so the underlying state doesn't move while the user is
  // reading the keymap.
  if (state.showHelp) {
    if (key.escape || input === '?' || input === 'q') {
      return { kind: 'action', action: { type: 'close-help' } }
    }
    // The keymap is taller than the panel on short terminals — let
    // j/k/↑/↓ and ctrl+d/u scroll the windowed body. Mirrors the
    // `coco ui` help overlay.
    if (key.downArrow || input === 'j') {
      return { kind: 'action', action: { type: 'scroll-help', delta: 1 } }
    }
    if (key.upArrow || input === 'k') {
      return { kind: 'action', action: { type: 'scroll-help', delta: -1 } }
    }
    if (key.ctrl && input === 'd') {
      return { kind: 'action', action: { type: 'scroll-help', delta: 10 } }
    }
    if (key.ctrl && input === 'u') {
      return { kind: 'action', action: { type: 'scroll-help', delta: -10 } }
    }
    return { kind: 'noop' }
  }

  // Theme picker is modal (like `coco ui`'s gC): type to filter, ↑/↓ to
  // move, Enter applies + persists, Esc clears the filter then closes.
  if (state.showThemePicker) {
    const filtered = filterThemePresets(state.themePickerFilter)
    if (key.escape) {
      if (state.themePickerFilter.length > 0) {
        return { kind: 'action', action: { type: 'clear-theme-picker-filter' } }
      }
      return { kind: 'action', action: { type: 'toggle-theme-picker' } }
    }
    if (key.return) {
      const selected = getThemePickerSelectionFor(state.themePickerFilter, state.themePickerIndex)
      if (!selected) {
        return { kind: 'action', action: { type: 'toggle-theme-picker' } }
      }
      return { kind: 'apply-theme', preset: selected }
    }
    if (key.upArrow || (key.ctrl && input === 'p')) {
      return { kind: 'action', action: { type: 'move-theme-picker', delta: -1, presetCount: filtered.length } }
    }
    if (key.downArrow || (key.ctrl && input === 'n')) {
      return { kind: 'action', action: { type: 'move-theme-picker', delta: 1, presetCount: filtered.length } }
    }
    if (key.backspace || key.delete) {
      return { kind: 'action', action: { type: 'backspace-theme-picker-filter' } }
    }
    if (input && !key.ctrl && !key.meta) {
      return { kind: 'action', action: { type: 'append-theme-picker-filter', value: input } }
    }
    return { kind: 'noop' }
  }

  // Past the help overlay and theme picker (their Ctrl+D/U and Ctrl+P/N),
  // a Ctrl+<letter> is not a binding. Raw mode reports it as the plain
  // letter with `ctrl` set, so without this Ctrl+P pulled the cursored
  // repo and Ctrl+D ran `d`.
  if (key.ctrl && /^[a-z]$/.test(input)) {
    return { kind: 'noop' }
  }

  if (state.focus === 'filter') {
    if (key.escape) {
      return { kind: 'action', action: { type: 'clear-filter' } }
    }
    if (key.return) {
      return { kind: 'action', action: { type: 'set-focus', focus: 'list' } }
    }
    return { kind: 'noop' }
  }

  if (state.focus === 'add-repo') {
    if (key.escape) {
      return { kind: 'action', action: { type: 'set-focus', focus: 'list' } }
    }
    // Enter, Tab, and printable keys are owned by the runtime so it
    // can drive the path-completion prompt.
    return { kind: 'noop' }
  }

  if (state.focus === 'clone-repo') {
    if (key.escape) {
      return { kind: 'action', action: { type: 'set-focus', focus: 'list' } }
    }
    // Enter/Tab/printable keys drive the URL + destination prompt in the
    // runtime (it owns the two-field state + path completion).
    return { kind: 'noop' }
  }

  // Confirm-delete is modal: only `y` confirms, anything else cancels.
  if (state.focus === 'confirm-delete') {
    if (input === 'y' || input === 'Y') {
      return { kind: 'confirm-delete' }
    }
    return { kind: 'action', action: { type: 'cancel-delete' } }
  }

  // Escape clears a filter or closes overlays only — it MUST NOT quit
  // the app. Some terminals deliver arrow keys as separate bytes
  // (ESC + [ + letter) and Ink may surface the bare ESC as its own
  // keypress before the rest arrives. Treating that as quit caused
  // "any navigation key restarts the app" because the loop would
  // exit cleanly and tsx watch would relaunch the process.
  if (key.escape) {
    if (state.filter) {
      return { kind: 'action', action: { type: 'clear-filter' } }
    }
    return { kind: 'noop' }
  }

  // Quit is bound to `q` (or Ctrl+C, which Ink handles at the render
  // layer). Same shape as the existing `coco ui` keymap.
  if (input === 'q' && !key.ctrl && !key.meta) {
    return { kind: 'quit' }
  }

  // Tab / Shift+Tab cycles between sidebar and list focus. Always
  // available (in both list and sidebar modes) so the user can always
  // pop back to the panel they need.
  if (key.tab) {
    return {
      kind: 'action',
      action: { type: 'cycle-panel-focus', direction: key.shift ? 'previous' : 'next' },
    }
  }

  // Sidebar focus: j/k changes the active tab; Enter / l / →
  // commits the selection and jumps focus to the list.
  if (state.focus === 'sidebar') {
    if (key.downArrow || input === 'j') {
      return { kind: 'action', action: { type: 'cycle-tab', direction: 'next' } }
    }
    if (key.upArrow || input === 'k') {
      return { kind: 'action', action: { type: 'cycle-tab', direction: 'previous' } }
    }
    if (key.return || key.rightArrow || input === 'l') {
      return { kind: 'action', action: { type: 'set-focus', focus: 'list' } }
    }
    // Global keys (sort, filter, refresh, etc.) still work while
    // the sidebar has focus — fall through to the shared handlers
    // below.
  }

  // List focus: j/k moves the cursor; Enter drills in; h / ←
  // jumps focus to the sidebar.
  if (state.focus === 'list') {
    if (key.return) {
      return { kind: 'drill-in' }
    }
    if (key.downArrow || input === 'j') {
      return { kind: 'action', action: { type: 'move-cursor', delta: 1 } }
    }
    if (key.upArrow || input === 'k') {
      return { kind: 'action', action: { type: 'move-cursor', delta: -1 } }
    }
    if (key.pageDown) {
      return { kind: 'action', action: { type: 'move-cursor', delta: 10 } }
    }
    if (key.pageUp) {
      return { kind: 'action', action: { type: 'move-cursor', delta: -10 } }
    }
    // Shells deliver Shift+g as the raw byte 'G' (no shift flag),
    // so a single literal match is enough — no need for `g + shift`.
    if (input === 'g') {
      return { kind: 'action', action: { type: 'set-cursor', index: 0 } }
    }
    if (input === 'G') {
      return { kind: 'action', action: { type: 'set-cursor', index: Number.MAX_SAFE_INTEGER } }
    }
    if (input === 'h' || key.leftArrow) {
      return { kind: 'action', action: { type: 'set-focus', focus: 'sidebar' } }
    }
  }

  if (input === 's') {
    return { kind: 'action', action: { type: 'cycle-sort' } }
  }
  if (input === '/') {
    return { kind: 'action', action: { type: 'set-focus', focus: 'filter' } }
  }
  if (input === 'r') {
    return { kind: 'refresh' }
  }
  if (input === 'R') {
    return { kind: 'refresh-row' }
  }
  // f/F fetch the cursored repo / every visible repo; p/P fast-forward pull
  // (clean repos that are behind only). "Visible" follows the active tab and
  // filter, so the Behind tab plus P pulls exactly the repos you are looking at.
  if (input === 'f') return { kind: 'sync', mode: 'fetch', scope: 'row' }
  if (input === 'F') return { kind: 'sync', mode: 'fetch', scope: 'all' }
  if (input === 'p') return { kind: 'sync', mode: 'pull', scope: 'row' }
  if (input === 'P') return { kind: 'sync', mode: 'pull', scope: 'all' }
  if (input === 'a') {
    return { kind: 'add-repo' }
  }
  if (input === 'c') {
    return { kind: 'clone-repo' }
  }
  if (input === 'd') {
    return { kind: 'request-delete' }
  }
  if (input === '?') {
    return { kind: 'action', action: { type: 'toggle-help' } }
  }

  // `T` opens the theme picker (browse + live-preview + apply a color
  // theme). Single key here rather than `coco ui`'s gC chord since the
  // workspace keymap is flat (no g-prefix continuations).
  if (input === 'T') {
    return { kind: 'action', action: { type: 'toggle-theme-picker' } }
  }

  return { kind: 'noop' }
}

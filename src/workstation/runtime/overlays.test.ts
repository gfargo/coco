/**
 * Render smoke test for the `g?` view-keys which-key strip (#1137).
 *
 * Structural, not visual: stub `Text` / `Box` collect props into a
 * synthetic React tree so we can flatten the rendered text without
 * pulling Ink (ESM) into ts-jest. Same trick as `singlePane.test.ts`.
 */
import { createElement } from 'react'
import * as React from 'react'
import { createLogInkContextStatus } from '../chrome/context'
import { createLogInkTheme, getLogInkThemePresets } from '../chrome/theme'
import { createLogInkState } from '../../workstation/runtime/inkViewModel'
import { LOG_INK_KEY_BINDINGS, getLogInkPaletteCommands } from './inkKeymap'
import { renderDetailPanel } from './detailPanel'
import { cellWidth } from '../chrome/text'
import {
  renderChoicePanel,
  renderCommandPalette,
  renderConfirmationPanel,
  renderHelpPanel,
  renderSplitPlanOverlay,
  renderThemePickerOverlay,
  renderViewKeysOverlay,
} from './overlays'
import type { LogInkComponents, LogInkContext } from './types'

type StubProps = Record<string, unknown>
const Text = ((props: StubProps) =>
  createElement('text', props, props.children as React.ReactNode)
) as unknown as React.ComponentType<StubProps>
const Box = ((props: StubProps) =>
  createElement('box', props, props.children as React.ReactNode)
) as unknown as React.ComponentType<StubProps>

const theme = createLogInkTheme({ noColor: true })
const context: LogInkContext = {}
const contextStatus = createLogInkContextStatus('ready')

// Walk the synthetic tree and concatenate every string child into one
// blob, so a test can assert on what the user would read on screen.
function flattenText(node: unknown): string {
  if (node == null || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(flattenText).join(' ')
  const element = node as { props?: { children?: unknown } }
  if (element.props && 'children' in element.props) {
    return flattenText(element.props.children)
  }
  return ''
}

function renderViewKeys(activeView: string) {
  const state = {
    ...createLogInkState([]),
    showViewKeys: true,
    activeView: activeView as never,
  }
  // The view-keys overlay returns before any per-view detail surface, so
  // the `React` arg is unused here — pass the real instance for shape.
  return renderDetailPanel(
    React,
    {
      h: createElement,
      components: { Box, Text },
      state,
      context,
      contextStatus,
      bodyRows: 24,
      width: 60,
      theme,
    },
    {
      detail: undefined,
      loading: false,
      filePreview: undefined,
      filePreviewLoading: false,
      tabbed: false,
    }
  )
}

describe('view-keys overlay (#1137)', () => {
  it('lists the current view’s single-key actions with labels', () => {
    const text = flattenText(renderViewKeys('history'))
    // The history overloads the issue calls out are present, by label.
    expect(text).toContain('cherry-pick')
    expect(text).toContain('revert')
    // Title names the view; footer documents the progressive-disclosure hint.
    expect(text).toContain('keys')
    expect(text).toContain('history')
    expect(text).toContain('? full help')
  })

  it('reflects a different view’s context', () => {
    const text = flattenText(renderViewKeys('branches'))
    // mark-compare (m) is available wherever commits/branches focus applies.
    expect(text).toContain('mark compare')
  })
})

describe('force-delete-branch confirmation panel', () => {
  const components: LogInkComponents = { Box, Text }

  it('explains the unmerged reason instead of the generic destructive warning', () => {
    const state = { ...createLogInkState([]), pendingConfirmationId: 'force-delete-branch' }
    const text = flattenText(renderConfirmationPanel(createElement, components, state, {}, 80, theme, false))
    expect(text).toContain('Force-delete branch')
    expect(text).toContain('fully merged')
    expect(text).toContain('git branch -D')
    expect(text).not.toContain('Destructive Git action requires confirmation')
  })

  it('keeps the generic warning for an ordinary destructive confirm', () => {
    const state = { ...createLogInkState([]), pendingConfirmationId: 'delete-branch' }
    const text = flattenText(renderConfirmationPanel(createElement, components, state, {}, 60, theme, false))
    expect(text).toContain('Destructive Git action requires confirmation')
  })
})

describe('confirmation target naming', () => {
  const components: LogInkComponents = { Box, Text }

  // Regression: destructive fallback keys (D / T / X / W) reach the
  // confirm from views where the target list isn't on screen, and the
  // panel showed only generic copy — the user confirmed blind.
  it('names the branch a delete-branch confirm will act on', () => {
    const state = { ...createLogInkState([]), pendingConfirmationId: 'delete-branch' }
    const context = {
      branches: {
        localBranches: [
          { shortName: 'main', current: true, ahead: 0, behind: 0 },
          { shortName: 'feature/login', current: false, ahead: 0, behind: 0 },
        ],
      },
    } as never
    const text = flattenText(renderConfirmationPanel(createElement, components, state, context, 80, theme, false))
    // Cursor at index 0 — the sorted list pins the current branch first.
    expect(text).toContain('branch: main')
  })

  it('names the cursored commit for cherry-pick confirms', () => {
    const rows = [{
      type: 'commit' as const, graph: '*', shortHash: 'abc1234', hash: 'abc1234'.padEnd(12, '0'),
      parents: [], date: '2026-05-01', author: 'Coco', refs: [], message: 'fix: the thing',
    }]
    const state = { ...createLogInkState(rows), pendingConfirmationId: 'cherry-pick-commit' }
    const text = flattenText(renderConfirmationPanel(createElement, components, state, {}, 80, theme, false))
    expect(text).toContain('commit abc1234: fix: the thing')
  })

  // #1361 — an active v-range describes the span (oldest..newest) instead
  // of the single cursored commit, so the confirm panel never shows one
  // commit while the range command acts on several.
  it('names the range for a cherry-pick confirm with an active v-range', () => {
    const rows = [
      { type: 'commit' as const, graph: '*', shortHash: 'c0', hash: 'c0', parents: [], date: '2026-05-03', author: 'Coco', refs: [], message: 'newest' },
      { type: 'commit' as const, graph: '*', shortHash: 'c1', hash: 'c1', parents: [], date: '2026-05-02', author: 'Coco', refs: [], message: 'middle' },
      { type: 'commit' as const, graph: '*', shortHash: 'c2', hash: 'c2', parents: [], date: '2026-05-01', author: 'Coco', refs: [], message: 'oldest' },
    ]
    const state = {
      ...createLogInkState(rows),
      pendingConfirmationId: 'cherry-pick-commit',
      selectedIndex: 2,
      selection: { view: 'history' as const, anchorId: 'c0', ids: new Set<string>() },
    }
    const text = flattenText(renderConfirmationPanel(createElement, components, state, {}, 80, theme, false))
    expect(text).toContain('3 commits: c2..c0')
  })

  // #1670 — under a text filter, `filteredCommits` is re-sorted by fuzzy
  // score rather than chronological order, so a v-range span can't be
  // trusted; the confirm must fall back to naming the single cursored
  // commit rather than a range that may not reflect real history.
  it('names the single cursored commit for a cherry-pick confirm when a filter is active', () => {
    const rows = [
      { type: 'commit' as const, graph: '*', shortHash: 'c0', hash: 'c0', parents: [], date: '2026-05-03', author: 'Coco', refs: [], message: 'fix: newest' },
      { type: 'commit' as const, graph: '*', shortHash: 'c1', hash: 'c1', parents: [], date: '2026-05-02', author: 'Coco', refs: [], message: 'fix: middle' },
      { type: 'commit' as const, graph: '*', shortHash: 'c2', hash: 'c2', parents: [], date: '2026-05-01', author: 'Coco', refs: [], message: 'fix: oldest' },
    ]
    const state = {
      ...createLogInkState(rows),
      pendingConfirmationId: 'cherry-pick-commit',
      selectedIndex: 2,
      selection: { view: 'history' as const, anchorId: 'c0', ids: new Set<string>() },
      filter: 'fix',
    }
    const text = flattenText(renderConfirmationPanel(createElement, components, state, {}, 80, theme, false))
    expect(text).toContain('commit c2: fix: oldest')
    expect(text).not.toContain('3 commits')
  })

  // #1361 — a batch confirm must name every marked target (or an exact
  // count with the first few names), or the user confirms one item and
  // acts on N — the exact failure mode the #1452 audit warned about.
  function branchContext(names: string[]) {
    return {
      branches: {
        localBranches: names.map((shortName) => ({ shortName, current: false, ahead: 0, behind: 0 })),
      },
    } as never
  }

  it('pluralizes the target line for a marked batch, naming each branch', () => {
    const state = {
      ...createLogInkState([]),
      pendingConfirmationId: 'delete-branch',
      selection: { view: 'branches' as const, anchorId: undefined, ids: new Set(['feat/a', 'feat/b', 'feat/c']) },
    }
    const text = flattenText(renderConfirmationPanel(
      createElement, components, state, branchContext(['feat/a', 'feat/b', 'feat/c', 'main']), 100, theme, false,
    ))
    expect(text).toContain('3 branches: feat/a, feat/b, feat/c')
  })

  it('caps the inline names and reports the exact overflow count', () => {
    const names = ['b1', 'b2', 'b3', 'b4', 'b5', 'b6']
    const state = {
      ...createLogInkState([]),
      pendingConfirmationId: 'delete-branch',
      selection: { view: 'branches' as const, anchorId: undefined, ids: new Set(names) },
    }
    const text = flattenText(renderConfirmationPanel(
      createElement, components, state, branchContext([...names, 'main']), 120, theme, false,
    ))
    expect(text).toContain('6 branches: b1, b2, b3, b4 +2 more')
  })

  it('pluralizes the target line for a marked batch of stashes (-es, not -ss)', () => {
    const state = {
      ...createLogInkState([]),
      pendingConfirmationId: 'drop-stash',
      selection: { view: 'stash' as const, anchorId: undefined, ids: new Set(['stash@{0}', 'stash@{1}']) },
    }
    const context = {
      stashes: {
        stashes: [
          { ref: 'stash@{0}', message: 'wip', hash: 'a', date: '2026-01-01' },
          { ref: 'stash@{1}', message: 'wip2', hash: 'b', date: '2026-01-01' },
        ],
      },
    } as never
    const text = flattenText(renderConfirmationPanel(createElement, components, state, context, 100, theme, false))
    expect(text).toContain('2 stashes: stash@{0}, stash@{1}')
  })

  // #OSS-674: `describeConfirmationTarget` gates the plural branch on the
  // registry's `targets` field, not just on resolver output length —
  // checkout-branch is `targets: 'single'`, so even with marks active on
  // the branches view it must keep the singular "branch: <one>" line and
  // never render a "N branches:" summary.
  it('keeps the singular target line for a targets: single workflow even with marks active', () => {
    const state = {
      ...createLogInkState([]),
      pendingConfirmationId: 'checkout-branch',
      selection: { view: 'branches' as const, anchorId: undefined, ids: new Set(['feat/a', 'feat/b', 'feat/c']) },
    }
    const text = flattenText(renderConfirmationPanel(
      createElement, components, state, branchContext(['feat/a', 'feat/b', 'feat/c', 'main']), 100, theme, false,
    ))
    // No branch is marked `current`, so the name-sorted list puts
    // `feat/a` at cursor index 0 — the point is that it's exactly one
    // name, not which one.
    expect(text).toContain('branch: feat/a')
    expect(text).not.toContain('branches:')
  })
})

describe('current-branch pull request confirmation names the PR (#2161 follow-up)', () => {
  const components: LogInkComponents = { Box, Text }
  const render = (id: string, context: LogInkContext) =>
    flattenText(renderConfirmationPanel(createElement, components, { ...createLogInkState([]), pendingConfirmationId: id }, context, 100, theme, false))

  it.each(['merge-pr', 'close-pr', 'approve-pr', 'reopen-pr'])('%s says which pull request it will act on', (id) => {
    const context = { provider: { currentPullRequest: { number: 42, title: 'Add retry logic', state: 'OPEN', isDraft: false } } } as unknown as LogInkContext
    expect(render(id, context)).toContain("current branch's pull request #42: Add retry logic")
  })

  it('says so when the current branch has no pull request', () => {
    expect(render('merge-pr', {} as LogInkContext)).toContain("current branch's pull request (none found)")
  })

  it('leaves the cursored-PR variants to the per-item resolver', () => {
    expect(render('triage-pr-close', {} as LogInkContext)).not.toContain("current branch's pull request")
  })
})

describe('rebase-onto-branch confirmation panel (#0.71)', () => {
  const components: LogInkComponents = { Box, Text }

  it('renders the per-invocation warning naming both branches', () => {
    const state = {
      ...createLogInkState([]),
      pendingConfirmationId: 'rebase-onto-branch',
      pendingConfirmationPayload: "Rebase feature onto main? This rewrites feature's history.",
    }
    const text = flattenText(renderConfirmationPanel(createElement, components, state, {}, 80, theme, false))
    expect(text).toContain('Rebase current onto selected ref')
    expect(text).toContain("Rebase feature onto main? This rewrites feature's history.")
    expect(text).not.toContain('Destructive Git action requires confirmation')
  })

  it('falls back to a static warning when the payload is absent', () => {
    const state = { ...createLogInkState([]), pendingConfirmationId: 'rebase-onto-branch' }
    const text = flattenText(renderConfirmationPanel(createElement, components, state, {}, 80, theme, false))
    expect(text).toContain('Rebase rewrites the current branch')
  })
})

describe('reset-to-commit confirmation panel (OSS-2796)', () => {
  const components: LogInkComponents = { Box, Text }

  it('names the hard-reset payload explicitly, distinct from soft/mixed', () => {
    const state = {
      ...createLogInkState([]),
      pendingConfirmationId: 'reset-to-commit',
      pendingConfirmationPayload: 'hard',
    }
    const text = flattenText(renderConfirmationPanel(createElement, components, state, {}, 80, theme, false))
    expect(text).toContain('ALL uncommitted working-tree changes are discarded')
    expect(text).not.toContain('Destructive Git action requires confirmation')
  })

  it('renders different copy for the non-destructive modes', () => {
    for (const mode of ['soft', 'mixed'] as const) {
      const state = {
        ...createLogInkState([]),
        pendingConfirmationId: 'reset-to-commit',
        pendingConfirmationPayload: mode,
      }
      const text = flattenText(renderConfirmationPanel(createElement, components, state, {}, 80, theme, false))
      expect(text).toContain(`git reset --${mode}`)
      expect(text).not.toContain('ALL uncommitted working-tree changes are discarded')
    }
  })
})

describe('checkout-created-branch confirmation panel (#1326)', () => {
  const components: LogInkComponents = { Box, Text }

  it('renders the branch name from payload and the switch-now prompt', () => {
    const state = {
      ...createLogInkState([]),
      pendingConfirmationId: 'checkout-created-branch',
      pendingConfirmationPayload: 'feature/foo',
    }
    const text = flattenText(renderConfirmationPanel(createElement, components, state, {}, 80, theme, false))
    expect(text).toContain('Check out created branch')
    expect(text).toContain("feature/foo")
    expect(text).toContain('switch to it now')
    expect(text).not.toContain('Destructive Git action requires confirmation')
  })

  it('falls back to a generic message when the payload is absent', () => {
    const state = { ...createLogInkState([]), pendingConfirmationId: 'checkout-created-branch' }
    const text = flattenText(renderConfirmationPanel(createElement, components, state, {}, 80, theme, false))
    expect(text).toContain('Branch created')
    expect(text).toContain('switch to it now')
    expect(text).not.toContain('Destructive Git action requires confirmation')
  })
})

describe('global-undo confirmation panel (#1361)', () => {
  const components: LogInkComponents = { Box, Text }

  it('renders the runtime-resolved undo description from payload', () => {
    const state = {
      ...createLogInkState([]),
      pendingConfirmationId: 'global-undo',
      pendingConfirmationPayload: "Undo checkout: switch back to 'main' (currently on 'feature').",
    }
    const text = flattenText(renderConfirmationPanel(createElement, components, state, {}, 80, theme, false))
    expect(text).toContain('Undo last operation')
    expect(text).toContain("Undo checkout: switch back to 'main' (currently on 'feature').")
    expect(text).not.toContain('Destructive Git action requires confirmation')
  })

  it('falls back to a generic message when the payload is absent', () => {
    const state = { ...createLogInkState([]), pendingConfirmationId: 'global-undo' }
    const text = flattenText(renderConfirmationPanel(createElement, components, state, {}, 80, theme, false))
    expect(text).toContain('Undo the last git operation using the reflog.')
    expect(text).not.toContain('Destructive Git action requires confirmation')
  })
})

describe('split-plan overlay — unclaimed group (#1180)', () => {
  const components: LogInkComponents = { Box, Text }

  function stateWithPlan() {
    return {
      ...createLogInkState([]),
      splitPlan: {
        status: 'ready' as const,
        scrollOffset: 0,
        plan: {
          groups: [
            { title: 'feat: real work', files: ['src/a.ts'], hunks: [] },
            { title: 'Left for you — not committed', files: ['scratch.md'], hunks: [], unclaimed: true },
          ],
        },
      },
    }
  }

  it('renders the unclaimed group as a "stays in your worktree" note, not a numbered commit', () => {
    const text = flattenText(renderSplitPlanOverlay(createElement, components, stateWithPlan(), 100, 40, theme, false))
    // The confident group is commit #1…
    expect(text).toContain('1. feat: real work')
    // …and the unclaimed group is NOT numbered as commit #2.
    expect(text).not.toContain('2. Left for you')
    expect(text).toContain('stays in your worktree — not committed')
  })

  it('counts only committed groups in the header', () => {
    const text = flattenText(renderSplitPlanOverlay(createElement, components, stateWithPlan(), 100, 40, theme, false))
    expect(text).toContain('1 commit(s)')
    expect(text).toContain('1 set stays staged')
  })
})

describe('split-plan overlay — dedupe rescue warning (#1462)', () => {
  const components: LogInkComponents = { Box, Text }

  function stateWithDedupeWarning() {
    return {
      ...createLogInkState([]),
      splitPlan: {
        status: 'ready' as const,
        scrollOffset: 0,
        plan: {
          groups: [
            { title: 'feat: docs', files: ['docs/page.tsx'], hunks: [] },
            { title: 'chore: misc', files: ['package.json'], hunks: [] },
          ],
        },
        dedupeWarnings: [
          {
            kind: 'file' as const,
            id: 'docs/page.tsx',
            keptGroupIndex: 0,
            keptGroupTitle: 'feat: docs',
            droppedGroupIndices: [1],
            droppedGroupTitles: ['chore: misc'],
          },
        ],
      },
    }
  }

  it('renders a warning banner naming the file and the kept/dropped commits', () => {
    const text = flattenText(
      renderSplitPlanOverlay(createElement, components, stateWithDedupeWarning(), 100, 40, theme, false)
    )
    expect(text).toContain('auto-resolved')
    expect(text).toContain('docs/page.tsx')
    expect(text).toContain('kept in "feat: docs"')
    expect(text).toContain('dropped from "chore: misc"')
  })

  it('renders no warning banner when there are no dedupe warnings', () => {
    const state = stateWithDedupeWarning()
    state.splitPlan.dedupeWarnings = []
    const text = flattenText(renderSplitPlanOverlay(createElement, components, state, 100, 40, theme, false))
    expect(text).not.toContain('auto-resolved')
  })
})

describe('split-plan overlay — error coloring (OSS-2784 / #2165)', () => {
  const components: LogInkComponents = { Box, Text }

  function stateWithError() {
    return {
      ...createLogInkState([]),
      splitPlan: {
        status: 'ready' as const,
        scrollOffset: 0,
        error: 'unknown hunks: src/widgets/button.ts::hunk-1',
        plan: {
          groups: [
            { title: 'feat: real work', files: ['src/a.ts'], hunks: [] },
          ],
        },
      },
    }
  }

  /** Collect the `color` prop on every `split-plan-error-*` keyed node. */
  function errorColors(node: unknown): Array<string | undefined> {
    if (node == null || node === false || typeof node === 'string' || typeof node === 'number') {
      return []
    }
    if (Array.isArray(node)) {
      return node.flatMap(errorColors)
    }
    const el = node as { key?: string; props?: { color?: string; children?: unknown } }
    const own = typeof el.key === 'string' && el.key.startsWith('split-plan-error-') && el.key !== 'split-plan-error-hint'
      ? [el.props?.color]
      : []
    const nested = el.props && 'children' in el.props ? errorColors(el.props.children) : []
    return [...own, ...nested]
  }

  it('renders no color under NO_COLOR / noColor theme', () => {
    const noColorTheme = createLogInkTheme({ noColor: true })
    const colors = errorColors(
      renderSplitPlanOverlay(createElement, components, stateWithError(), 100, 40, noColorTheme, false)
    )
    expect(colors.length).toBeGreaterThan(0)
    expect(colors.every((color) => color === undefined)).toBe(true)
  })

  it('uses the theme danger token for the default preset', () => {
    const defaultTheme = createLogInkTheme({ preset: 'default', noColor: false })
    const colors = errorColors(
      renderSplitPlanOverlay(createElement, components, stateWithError(), 100, 40, defaultTheme, false)
    )
    expect(colors).toContain('red')
    expect(colors).toContain(defaultTheme.colors.danger)
  })

  it('uses the theme danger token for hex presets (catppuccin)', () => {
    const catppuccinTheme = createLogInkTheme({
      env: { COLORTERM: 'truecolor' },
      preset: 'catppuccin',
    })
    const colors = errorColors(
      renderSplitPlanOverlay(createElement, components, stateWithError(), 100, 40, catppuccinTheme, false)
    )
    expect(colors).toContain('#f38ba8')
    expect(colors).toContain(catppuccinTheme.colors.danger)
  })
})

describe('choice panel — worktree-checkout conflict (#1175, #1181)', () => {
  const components: LogInkComponents = { Box, Text }

  const conflictPrompt = (dirty: boolean) => ({
    id: 'worktree-checkout-conflict',
    title: "'feat/x' is checked out in another worktree",
    warning: `Checked out at /repo/.wt/foo.${dirty ? ' That worktree has uncommitted changes — removal will be refused until it is clean or stashed.' : ''}`,
    options: [
      { key: 'y', label: 'Switch to that worktree', intent: 'switch-worktree' as const },
      { key: 'r', label: 'Remove worktree & check out here', workflowId: 'conflict-remove-worktree-checkout', destructive: true },
      { key: 'x', label: 'Remove worktree & delete branch', workflowId: 'conflict-remove-worktree-branch', destructive: true },
    ],
  })

  it('names the branch + worktree and lists every option with its key', () => {
    const text = flattenText(renderChoicePanel(createElement, components, conflictPrompt(false), 100, theme, false))
    expect(text).toContain('feat/x')
    expect(text).toContain('/repo/.wt/foo')
    expect(text).toContain('y  Switch to that worktree')
    expect(text).toContain('r  Remove worktree & check out here')
    expect(text).toContain('x  Remove worktree & delete branch')
    expect(text).toContain('n/Esc  cancel')
    // Generic confirmation copy must not leak into the choice panel.
    expect(text).not.toContain('Destructive Git action requires confirmation')
  })

  it('surfaces the dirty-worktree warning', () => {
    const text = flattenText(renderChoicePanel(createElement, components, conflictPrompt(true), 120, theme, false))
    expect(text).toContain('uncommitted changes')
  })
})

describe('help overlay filter line cell-truncation (#1431)', () => {
  const components: LogInkComponents = { Box, Text }
  const width = 40
  const longFilter = 'a'.repeat(200)

  it('truncates the in-progress filter input line instead of wrapping', () => {
    const state = {
      ...createLogInkState([]),
      showHelp: true,
      helpFilterMode: true,
      helpFilter: longFilter,
    }
    const text = flattenText(renderHelpPanel(createElement, components, state, width, theme, false))
    expect(text).toContain('filter:')
    expect(text).not.toContain(longFilter)
    // The longest run of the filter's repeated character left in the
    // output must respect the panel's row budget (width - 4), not wrap.
    const longestRun = Math.max(...(text.match(/a+/g) ?? ['']).map((run) => run.length))
    expect(longestRun).toBeLessThanOrEqual(width - 4)
  })

  it('truncates the no-match line instead of wrapping', () => {
    const state = {
      ...createLogInkState([]),
      showHelp: true,
      helpFilterMode: false,
      helpFilter: longFilter,
    }
    const text = flattenText(renderHelpPanel(createElement, components, state, width, theme, false))
    expect(text).toContain('No bindings match')
    expect(text).not.toContain(longFilter)
  })
})

describe('command palette / theme picker row budget (#1861)', () => {
  const components: LogInkComponents = { Box, Text }
  // Documented 80x24 floor: bodyRows = Math.max(8, 24 - 5).
  const bodyRows = 19

  // Every top-level child of the returned Box is one rendered row; the
  // overlay's own border adds 2 more that aren't part of this array.
  function countRows(element: React.ReactElement): number {
    const children = (element.props as { children?: unknown }).children
    return Array.isArray(children) ? children.length : children == null ? 0 : 1
  }

  it('keeps the command palette within bodyRows with both scroll hints showing', () => {
    const all = getLogInkPaletteCommands()
    // A cursor in the middle of the full (unfiltered) list shows both the
    // "more above" and "more below" hints at once — the exact repro the
    // ticket describes (arrow-scrolling a long filtered list).
    const state = {
      ...createLogInkState([]),
      paletteFilter: '',
      paletteRecent: [],
      paletteSelectedIndex: Math.floor(all.length / 2),
    }
    const element = renderCommandPalette(createElement, components, state, 80, theme, false, bodyRows)
    const text = flattenText(element)
    expect(text).toContain('more above')
    expect(text).toContain('more below')
    expect(countRows(element) + 2).toBeLessThanOrEqual(bodyRows)
  })

  it('keeps the theme picker within bodyRows with both scroll hints showing', () => {
    const presetCount = getLogInkThemePresets().length
    const element = renderThemePickerOverlay(
      createElement, components, '', Math.floor(presetCount / 2), 80, theme, false, bodyRows
    )
    const text = flattenText(element)
    expect(text).toContain('more above')
    expect(text).toContain('more below')
    expect(countRows(element) + 2).toBeLessThanOrEqual(bodyRows)
  })
})

// #2161 — the palette leads with actions, not movement.
describe('command palette ordering and layout (#2161)', () => {
  const paletteComponents = { Box, Text } as unknown as LogInkComponents
  const paletteLines = (activeView: string, filter = '') => {
    const state = {
      ...createLogInkState([]),
      activeView: activeView as never,
      paletteFilter: filter,
      paletteRecent: [],
      paletteSelectedIndex: 0,
    }
    const element = renderCommandPalette(createElement, paletteComponents, state, 120, theme, true, 30)
    const children = (element.props as { children: unknown[] }).children.flat() as Array<{ key?: string; props: { children: unknown } }>
    return children.filter((child) => typeof child?.key === 'string' && child.key.startsWith('palette-') && !child.key.includes('more') && !child.key.includes('recent') && !child.key.includes('empty'))
      .map((child) => String(child.props.children))
  }

  it('shows history actions on the first screen, with no movement keys', () => {
    const first = paletteLines('history').slice(0, 10).join('\n')
    expect(first).toMatch(/cherry-pick/i)
    expect(first).not.toMatch(/move down|page down|move up/)
  })

  it('still finds movement keys by search', () => {
    expect(paletteLines('history', 'page down').join('\n')).toMatch(/page down/)
  })

  it('aligns the label column even when a key is long', () => {
    const lines = paletteLines('history', 'page')
    const labelStarts = lines.map((line) => line.indexOf('page', 4))
    expect(new Set(labelStarts.filter((index) => index > 0)).size).toBeLessThanOrEqual(2)
  })

  it('says where each entry applies when entries share a key', () => {
    const text = paletteLines('history', 'previous').join('\n')
    expect(text).toMatch(/previous tab \(sidebar\)/)
  })

  it('renders and selects from the same order', () => {
    const fromRender = paletteLines('history')[0]
    const [first] = getLogInkPaletteCommands('history')
    expect(fromRender).toContain(first.label)
  })
})

// OSS-2221 — the view-keys label column used to pad to a fixed English-
// tuned width (`.padEnd(14)`); a longer-than-English label would overflow
// that column and visibly misalign every other row's description. Mutates
// one real binding's label to simulate a longer-than-English locale —
// `LOG_INK_KEY_BINDINGS` is the same mutable array `getLogInkViewKeyBindings`
// reads from, so the fixture flows through the real lookup/filter path.
describe('view-keys overlay label column survives a longer-than-English label (OSS-2221)', () => {
  const components: LogInkComponents = { Box, Text }
  const mutatedId = 'viewCherryPick'
  const longLabel = 'ワークツリーを同期する'
  let originalLabel: string

  beforeEach(() => {
    const binding = LOG_INK_KEY_BINDINGS.find((candidate) => candidate.id === mutatedId)
    if (!binding) throw new Error(`fixture binding "${mutatedId}" not found`)
    originalLabel = binding.label
    binding.label = longLabel
  })

  afterEach(() => {
    const binding = LOG_INK_KEY_BINDINGS.find((candidate) => candidate.id === mutatedId)
    if (binding) binding.label = originalLabel
  })

  type ViewKeysRow = { key?: string | null; props: { children: [unknown, { props: { children: string } }] } }

  function viewKeysRows(element: { props: { children: unknown } }): ViewKeysRow[] {
    const children = element.props.children
    const array = Array.isArray(children) ? children : [children]
    return array.filter(
      (child): child is ViewKeysRow =>
        typeof (child as { key?: string } | null)?.key === 'string' &&
        (child as { key: string }).key.startsWith('view-keys-')
    )
  }

  it('widens the label column to fit the CJK label, keeping every row aligned', () => {
    const state = {
      ...createLogInkState([]),
      activeView: 'history' as never,
      focus: 'commits' as never,
    }
    // Wide enough that `truncateCells` never clips even the longest
    // history-view description (~193 cells) — isolates the column-width
    // math from the separate truncation budget.
    const element = renderViewKeysOverlay(createElement, components, state, 400, theme, false)
    const bindingRows = viewKeysRows(element as unknown as { props: { children: unknown } })
      .map((row) => ({ row, binding: LOG_INK_KEY_BINDINGS.find((candidate) => `view-keys-${candidate.id}` === row.key) }))
      .filter((entry): entry is { row: ViewKeysRow; binding: (typeof LOG_INK_KEY_BINDINGS)[number] } => entry.binding !== undefined)
      // Belt-and-suspenders: only rows whose description rendered in full
      // (not truncated) support the slice-off-the-known-suffix math below.
      .filter(({ row, binding }) => row.props.children[1].props.children.endsWith(binding.description))
    expect(bindingRows.length).toBeGreaterThan(1)

    const labelBlockWidths = bindingRows.map(({ row, binding }) => {
      const restText = row.props.children[1].props.children
      // The rest segment is `${paddedLabel} ${description}` — strip the
      // known description suffix to isolate the padded label block.
      const labelBlock = restText.slice(0, restText.length - binding.description.length - 1)
      return cellWidth(labelBlock)
    })

    // Every row's label block occupies the same number of cells. The CJK
    // label (now the widest) defines the column; every other row's
    // (narrower, ASCII) label pads out to match it.
    expect(new Set(labelBlockWidths).size).toBe(1)

    const mutatedEntry = bindingRows.find(({ row }) => row.key === `view-keys-${mutatedId}`)
    expect(mutatedEntry).toBeDefined()
    expect(mutatedEntry!.row.props.children[1].props.children).toContain(longLabel)
  })
})


describe('confirmation copy wraps instead of truncating', () => {
  const components: LogInkComponents = { Box, Text }

  // Pressing U in the conflicts view showed "Replaces src/widget.ts with
  // your branch's ver…" even at 185 columns: the sentence about losing
  // edits never appeared.
  it('shows the whole keep-yours warning in a narrow inspector', () => {
    const state = {
      ...createLogInkState([]),
      pendingConfirmationId: 'resolve-conflict-ours',
      pendingConfirmationPayload: 'src/widget.ts',
    }
    const text = flattenText(renderConfirmationPanel(createElement, components, state, {}, 28, theme, false))
    expect(text).not.toContain('\u2026')
    expect(text.replace(/\s+/g, ' ')).toContain('Edits you made to it are lost.')
  })

  it('wraps a long choice prompt warning', () => {
    const prompt = {
      id: 'test-choice',
      title: 'Pick one',
      warning: 'This warning is long enough that a narrow panel has to wrap it onto several rows.',
      options: [{ key: 'a', label: 'Apply' }],
    }
    const text = flattenText(renderChoicePanel(createElement, components, prompt as never, 24, theme, false))
    expect(text).not.toContain('\u2026')
    expect(text.replace(/\s+/g, ' ')).toContain('onto several rows.')
  })
})

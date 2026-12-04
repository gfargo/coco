/**
 * Pull-request action panel (#783) — renders the current branch's PR
 * with header, checks table, reviews summary, and a body preview.
 * Action keys (m / x / a / d / X / R / c / O) are wired in inkInput.ts and
 * surfaced via the footer; this renderer is read-only.
 *
 * Three loading / fallback states matter:
 * - Provider data still loading → "Loading pull request..."
 * - GitHub remote present but no PR for the current branch → empty
 *   state hint pointing the user at `C` to create one.
 * - GitHub CLI missing / unauthenticated → unavailable hint.
 *
 * Extracted from `src/workstation/runtime/inkRuntime.ts` as part of phase 5a.2
 * of #890. No behavior change.
 */

import type * as ReactTypes from 'react'
import { isLogInkContextKeyLoading } from '../../chrome/context'
import {
  buildPullRequestCheckRows,
  formatPullRequestChecksSummary,
  formatPullRequestReviewsSummary,
  formatPullRequestStateLine,
  summarizePullRequestChecks,
  summarizePullRequestReviews,
} from '../../chrome/pullRequestPanel'
import { forgeNouns } from '../../chrome/forgeNouns'
import { formatLogInkLoading } from '../../chrome/surfaceStates'
import { padCells, truncateCells } from '../../chrome/text'
import type { SurfaceRenderContext } from '../../runtime/types'
import { focusBorderColor, panelTitle } from '../../runtime/utils'

export function renderPullRequestSurface(ctx: SurfaceRenderContext): ReactTypes.ReactElement {
  const { h, components, state, context, contextStatus, bodyRows, width, theme } = ctx
  const { Box, Text } = components
  const focused = state.focus === 'commits'
  const loading = isLogInkContextKeyLoading(contextStatus, 'pullRequest')
  const nouns = forgeNouns(context.provider?.repository.provider)
  const pullRequestOverview = context.pullRequest
  // Use the dedicated `pullRequest` overview only — the `provider`
  // shape carries a slimmer ProviderPullRequestStatus that lacks
  // url / headRefName / body / mergeable / reviews. The dedicated
  // overview hits `gh pr view --json` with the full enriched field
  // list (PULL_REQUEST_VIEW_JSON_FIELDS) so the panel has everything.
  const pr = pullRequestOverview?.currentPullRequest
  const muted = theme.noColor ? undefined : theme.colors.muted
  const accent = theme.noColor ? undefined : theme.colors.accent

  const containerProps = {
    borderColor: focusBorderColor(theme, focused),
    borderStyle: theme.borderStyle,
    flexDirection: 'column' as const,
    flexShrink: 0,
    paddingX: 1,
    width,
  }

  if (loading && !pr) {
    return h(Box, containerProps,
      h(Box, { justifyContent: 'space-between' },
        h(Text, { bold: true }, panelTitle(nouns.singular, focused)),
        h(Text, { dimColor: true }, 'loading')
      ),
      h(Text, { dimColor: true }, formatLogInkLoading({ resource: nouns.singularLower })))
  }

  if (!pr) {
    const hint = pullRequestOverview?.message
      || `No ${nouns.singularLower} detected for this branch. Press \`C\` (or \`:create-pr\`) to create one.`
    return h(Box, containerProps,
      h(Box, { justifyContent: 'space-between' },
        h(Text, { bold: true }, panelTitle(nouns.singular, focused)),
        h(Text, { dimColor: true }, `no ${nouns.abbrev}`)
      ),
      h(Text, { dimColor: true }, truncateCells(hint, width - 4)))
  }

  // OSS-1615 — prefer the lazily-hydrated per-check breakdown
  // (`forge.getPullRequestChecks`) over the overview's `statusCheckRollup`.
  // For GitHub the two are equivalent; for GitLab the hydrated list is a
  // real per-job breakdown instead of one synthetic pipeline row.
  const hydratedChecks = context.pullRequestChecks
  const checksLoading = isLogInkContextKeyLoading(contextStatus, 'pullRequestChecks')
  const checksUnsupported = hydratedChecks?.ok === false ? hydratedChecks.message : undefined
  const checksList = hydratedChecks?.ok ? hydratedChecks.checks : pr.statusCheckRollup
  const checks = summarizePullRequestChecks(checksList)
  const reviews = summarizePullRequestReviews(pr.reviews, pr.reviewDecision)
  const checkRows = buildPullRequestCheckRows(checksList, { ascii: theme.ascii })
  const checkColor = (s: 'success' | 'failure' | 'pending' | 'neutral' | 'skipped'): string | undefined => {
    if (theme.noColor) return undefined
    if (s === 'success') return theme.colors.success
    if (s === 'failure') return theme.colors.danger
    if (s === 'pending') return theme.colors.warning
    return theme.colors.muted
  }

  // Budget rows from the panel height down (#1394, design review
  // 2026-12): the old checks budget took half of bodyRows before the
  // fixed rows were counted, so 5+ checks pushed the footer off an
  // 80x24 screen. Fixed rows: border (2) + header, title, state, blank
  // (4) + Checks label, summary, blank (3) + Reviews label, summary,
  // blank (3) = 12, plus the optional loading / unsupported line.
  const checksNoteRows = (checksLoading && !hydratedChecks ? 1 : 0) + (checksUnsupported ? 1 : 0)
  const slots = Math.max(0, bodyRows - 12 - checksNoteRows)
  const bodyLines = (pr.body || '').split(/\r?\n/).filter((line) => line.trim().length > 0)
  // Checks get at least half the free rows, more when the body is short.
  const checkSlots = bodyLines.length === 0
    ? slots
    : Math.min(slots, Math.max(Math.ceil(slots / 2), slots - (bodyLines.length + 1)))
  const checksFit = checkRows.length <= checkSlots
  const visibleChecks = checksFit ? checkRows : checkRows.slice(0, Math.max(0, checkSlots - 1))
  const truncatedChecks = checkRows.length - visibleChecks.length
  // Description needs its label plus at least one line; with a cut it
  // also needs the "… N more lines" row.
  const bodySlots = slots - visibleChecks.length - (truncatedChecks > 0 ? 1 : 0)
  const bodyFits = bodyLines.length + 1 <= bodySlots
  const visibleBodyLines = bodyFits
    ? bodyLines
    : bodySlots >= 3 ? bodyLines.slice(0, bodySlots - 2) : []
  const truncatedBodyLines = visibleBodyLines.length > 0 ? bodyLines.length - visibleBodyLines.length : 0

  const headerRight = `#${pr.number} · ${pr.headRefName} → ${pr.baseRefName}`
  const stateLine = formatPullRequestStateLine(pr)
  const author = pr.author ? `by @${pr.author}` : ''

  return h(Box, containerProps,
    h(Box, { justifyContent: 'space-between' },
      h(Text, { bold: true }, panelTitle(nouns.singular, focused)),
      h(Text, { dimColor: true }, headerRight)
    ),
    h(Text, undefined, truncateCells(pr.title, width - 4)),
    h(Text, { dimColor: true }, truncateCells(`${stateLine}${author ? ` · ${author}` : ''}`, width - 4)),
    h(Text, undefined, ''),

    // Checks section
    h(Text, { bold: true, color: accent }, 'Checks'),
    h(Text, { dimColor: true }, truncateCells(`  ${formatPullRequestChecksSummary(checks, { ascii: theme.ascii })}`, width - 4)),
    ...(checksLoading && !hydratedChecks
      ? [h(Text, { key: 'pr-checks-loading', dimColor: true }, '  loading checks…')]
      : []),
    ...(checksUnsupported
      ? [h(Text, { key: 'pr-checks-unsupported', dimColor: true }, truncateCells(`  ${checksUnsupported}`, width - 4))]
      : []),
    ...visibleChecks.map((row, index) => h(Text, {
      key: `pr-check-${index}`,
      color: checkColor(row.status),
    }, truncateCells(`  ${row.glyph} ${padCells(truncateCells(row.name, 28), 28)} ${row.detail}`, width - 4))),
    ...(truncatedChecks > 0
      ? [h(Text, { key: 'pr-checks-trunc', dimColor: true }, truncateCells(`  … ${truncatedChecks} more`, width - 4))]
      : []),
    h(Text, undefined, ''),

    // Reviews section
    h(Text, { bold: true, color: accent }, 'Reviews'),
    h(Text, { dimColor: true }, truncateCells(`  ${formatPullRequestReviewsSummary(reviews)}`, width - 4)),
    h(Text, undefined, ''),

    // Body preview
    ...(visibleBodyLines.length > 0
      ? [
        h(Text, { key: 'pr-body-label', bold: true, color: accent }, 'Description'),
        ...visibleBodyLines.map((line, index) => h(Text, {
          key: `pr-body-${index}`,
          color: muted,
        }, truncateCells(`  ${line}`, width - 4))),
        ...(truncatedBodyLines > 0
          ? [h(Text, { key: 'pr-body-trunc', dimColor: true }, truncateCells(`  … ${truncatedBodyLines} more lines`, width - 4))]
          : []),
      ]
      : []))
}

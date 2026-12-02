import {
  buildSyntheticArgv,
  COMMIT_FLAG_KEYS,
  decideDefaultRoute,
  defaultRouteHandler,
  hasCommitFlags,
  legacyCommitOptions,
  unknownCommandMessage,
  type DefaultRouteArgv,
} from './defaultRouter'
import { createLogArgvFromUiArgv } from './ui/handler'
import { UiArgv } from './ui/config'
import { buildLogArgs, getLogView } from '../git/logData'
import { handler as commitHandler } from './commit/handler'
import { Logger } from '../lib/utils/logger'

jest.mock('./commit/handler', () => ({
  handler: jest.fn(),
}))

function routeArgv(overrides: Partial<DefaultRouteArgv> = {}): DefaultRouteArgv {
  return {
    _: ['$0'],
    $0: 'coco',
    ...overrides,
  } as DefaultRouteArgv
}

describe('decideDefaultRoute', () => {
  it('routes fresh installs (no config sources) to init', () => {
    expect(
      decideDefaultRoute({
        hasConfigSource: false,
        isGitRepo: true,
        explicitCommit: false,
      })
    ).toEqual({ kind: 'init', reason: 'no-config' })
  })

  it('routes fresh installs to init even when not in a repo', () => {
    expect(
      decideDefaultRoute({
        hasConfigSource: false,
        isGitRepo: false,
        explicitCommit: false,
      })
    ).toEqual({ kind: 'init', reason: 'no-config' })
  })

  it('routes configured users in a git repo to the workstation TUI', () => {
    expect(
      decideDefaultRoute({
        hasConfigSource: true,
        isGitRepo: true,
        explicitCommit: false,
      })
    ).toEqual({ kind: 'ui', reason: 'config-and-repo' })
  })

  it('routes configured users outside a repo to the multi-repo workspace', () => {
    expect(
      decideDefaultRoute({
        hasConfigSource: true,
        isGitRepo: false,
        explicitCommit: false,
      })
    ).toEqual({ kind: 'workspace', reason: 'config-no-repo' })
  })

  it('honors `--commit` regardless of environment state', () => {
    // Explicit `--commit` means the user (or a script) is asking
    // for legacy behavior — wins over every other signal so
    // automation doesn't get yanked into a TUI it wasn't expecting.
    expect(
      decideDefaultRoute({
        hasConfigSource: true,
        isGitRepo: true,
        explicitCommit: true,
      })
    ).toEqual({ kind: 'commit', reason: 'explicit-flag' })
  })

  it('honors COCO_DEFAULT=commit env var', () => {
    expect(
      decideDefaultRoute({
        hasConfigSource: true,
        isGitRepo: true,
        explicitCommit: false,
        envOverride: 'commit',
      })
    ).toEqual({ kind: 'commit', reason: 'env-override' })
  })

  it('ignores unrecognized COCO_DEFAULT values', () => {
    // Defensive: anything other than `commit` falls through to the
    // normal routing. Future env values (e.g. `ui` / `ws`) can be
    // added later — no need to silently honor typos.
    expect(
      decideDefaultRoute({
        hasConfigSource: true,
        isGitRepo: false,
        explicitCommit: false,
        envOverride: 'something-else',
      })
    ).toEqual({ kind: 'workspace', reason: 'config-no-repo' })
  })
})

describe('bare `coco` → workstation history view (#1169 regression)', () => {
  // The bug: bare `coco` routes through buildSyntheticArgv, which
  // bypasses yargs, so the `all: true` default from ui/config.ts never
  // applied. The workstation booted in compact (`--first-parent
  // --no-merges`) mode — fewer commits, branches ahead of HEAD hidden,
  // and a graph that looped back to the initial commit when cursoring a
  // branch whose tip wasn't in the compact window. These tests lock the
  // full composed path: route argv → synthetic ui argv → log argv →
  // git log args.

  it('the synthetic ui argv leaves `all` unset (the gap being compensated for)', () => {
    // Documents the root cause: this projection does NOT carry the
    // ui command's yargs default. If a future refactor sets `all` here
    // directly, the `?? true` fallback downstream becomes belt-and-
    // suspenders rather than the sole guard — worth knowing.
    const synthetic = buildSyntheticArgv<UiArgv>(routeArgv())
    expect(synthetic.all).toBeUndefined()
  })

  it('resolves to the all-refs view end to end', () => {
    const synthetic = buildSyntheticArgv<UiArgv>(routeArgv())
    const logArgv = createLogArgvFromUiArgv(synthetic)

    expect(logArgv.all).toBe(true)
    // `getLogView` is what picks compact vs full; `all` must win so the
    // workstation walks every ref, not just HEAD's first-parent line.
    expect(getLogView(logArgv)).toBe('full')
  })

  it('emits `--all` and not the compact-mode flags', () => {
    const synthetic = buildSyntheticArgv<UiArgv>(routeArgv())
    const logArgv = createLogArgvFromUiArgv(synthetic)
    const args = buildLogArgs(logArgv)

    expect(args).toContain('--all')
    // Compact mode is exactly what produced the dropped count + looping
    // graph in #1169 — these must be absent on the bare-`coco` path.
    expect(args).not.toContain('--first-parent')
    expect(args).not.toContain('--no-merges')
  })
})

describe('buildSyntheticArgv forwards global json/quiet (#1877)', () => {
  it('carries --json through to the routed handler', () => {
    const synthetic = buildSyntheticArgv<UiArgv>(routeArgv({ json: true }))
    expect(synthetic.json).toBe(true)
  })

  it('carries --quiet through to the routed handler', () => {
    const synthetic = buildSyntheticArgv<UiArgv>(routeArgv({ quiet: true }))
    expect(synthetic.quiet).toBe(true)
  })

  it('leaves json/quiet unset when the caller did not pass them', () => {
    const synthetic = buildSyntheticArgv<UiArgv>(routeArgv())
    expect(synthetic.json).toBeUndefined()
    expect(synthetic.quiet).toBeUndefined()
  })
})

describe('buildSyntheticArgv interactive override', () => {
  it('defaults `interactive` to true when no override is given (ui/workspace/init regression guard)', () => {
    const synthetic = buildSyntheticArgv<UiArgv>(routeArgv())
    expect(synthetic.interactive).toBe(true)
  })

  it('honors an `interactive: false` override', () => {
    const synthetic = buildSyntheticArgv<UiArgv>(routeArgv(), { interactive: false })
    expect(synthetic.interactive).toBe(false)
  })
})

describe('legacy `--commit`/COCO_DEFAULT=commit route does not force interactive mode (#1442)', () => {
  const originalCocoDefault = process.env.COCO_DEFAULT

  afterEach(() => {
    if (originalCocoDefault === undefined) {
      delete process.env.COCO_DEFAULT
    } else {
      process.env.COCO_DEFAULT = originalCocoDefault
    }
    jest.clearAllMocks()
  })

  it('leaves interactive unset when routed via COCO_DEFAULT=commit, so the configured mode decides', async () => {
    process.env.COCO_DEFAULT = 'commit'
    const logger = new Logger({ silent: true })

    await defaultRouteHandler(routeArgv(), logger)

    expect(commitHandler).toHaveBeenCalledTimes(1)
    const mockCommitHandler = commitHandler as jest.Mock
    expect(mockCommitHandler.mock.calls[0][0].interactive).toBeUndefined()
  })

  it('leaves interactive unset when routed via explicit --commit flag', async () => {
    delete process.env.COCO_DEFAULT
    const logger = new Logger({ silent: true })

    await defaultRouteHandler(routeArgv({ commit: true }), logger)

    expect(commitHandler).toHaveBeenCalledTimes(1)
    const mockCommitHandler = commitHandler as jest.Mock
    expect(mockCommitHandler.mock.calls[0][0].interactive).toBeUndefined()
  })

  it('forwards --json to commitHandler instead of dropping it (#1877)', async () => {
    // The exploit: `COCO_DEFAULT=commit coco --json` is documented as a
    // preview-only escape hatch (commit/handler.ts treats argv.json as
    // "generate a draft, don't commit"). Losing the flag here silently
    // turned that preview into a real commit.
    process.env.COCO_DEFAULT = 'commit'
    const logger = new Logger({ silent: true })

    await defaultRouteHandler(routeArgv({ json: true }), logger)

    const mockCommitHandler = commitHandler as jest.Mock
    expect(mockCommitHandler.mock.calls[0][0].json).toBe(true)
  })

  it('forwards --quiet to commitHandler instead of dropping it (#1877)', async () => {
    process.env.COCO_DEFAULT = 'commit'
    const logger = new Logger({ silent: true })

    await defaultRouteHandler(routeArgv({ quiet: true }), logger)

    const mockCommitHandler = commitHandler as jest.Mock
    expect(mockCommitHandler.mock.calls[0][0].quiet).toBe(true)
  })
})

describe('legacy commit flags on bare `coco`', () => {
  const originalCocoDefault = process.env.COCO_DEFAULT
  afterEach(() => {
    if (originalCocoDefault === undefined) delete process.env.COCO_DEFAULT
    else process.env.COCO_DEFAULT = originalCocoDefault
    jest.clearAllMocks()
  })

  it('routes to commit when a commit-only flag is passed, even for a configured user in a repo', () => {
    expect(
      decideDefaultRoute({ hasConfigSource: true, isGitRepo: true, explicitCommit: false, commitFlags: true })
    ).toEqual({ kind: 'commit', reason: 'commit-flags' })
  })

  it('leaves normal routing alone when no commit flag is passed', () => {
    expect(
      decideDefaultRoute({ hasConfigSource: true, isGitRepo: true, explicitCommit: false, commitFlags: false })
    ).toEqual({ kind: 'ui', reason: 'config-and-repo' })
  })

  it('detects an explicitly passed flag, including an explicit false', () => {
    expect(hasCommitFlags({})).toBe(false)
    expect(hasCommitFlags({ noDiff: true })).toBe(true)
    expect(hasCommitFlags({ conventional: false })).toBe(true)
    expect(hasCommitFlags({ append: 'x' })).toBe(true)
    expect(hasCommitFlags({ verbose: true, json: true, interactive: true })).toBe(false)
  })

  it('re-registers every commit option without defaults, hidden, minus --interactive', () => {
    const options = legacyCommitOptions()
    expect(Object.keys(options)).toEqual(COMMIT_FLAG_KEYS)
    expect(options).not.toHaveProperty('i')
    expect(options.noDiff).toMatchObject({ type: 'boolean', hidden: true })
    for (const option of Object.values(options)) {
      expect(option).not.toHaveProperty('default')
    }
  })

  it.each([
    [{ apply: true }, /--apply requires --split/],
    [{ strictSplit: true }, /--strict-split requires/],
    [{ plan: true, apply: true }, /cannot be combined/],
    [{ withPreviousCommits: NaN }, /non-negative integer/],
  ])('applies the commit builder validation on the legacy route: %j', async (flags, message) => {
    delete process.env.COCO_DEFAULT
    await expect(
      defaultRouteHandler(routeArgv({ commit: true, ...flags } as never), new Logger({ silent: true }))
    ).rejects.toThrow(message)
    expect(commitHandler).not.toHaveBeenCalled()
  })

  it('forwards `coco --noDiff` to commitHandler (screenshot repro)', async () => {
    delete process.env.COCO_DEFAULT
    await defaultRouteHandler(routeArgv({ noDiff: true } as never), new Logger({ silent: true }))

    expect(commitHandler).toHaveBeenCalledTimes(1)
    expect((commitHandler as jest.Mock).mock.calls[0][0].noDiff).toBe(true)
  })
})

describe('unknownCommandMessage', () => {
  const known = ['commit', 'changelog', 'log', 'ui', 'review', 'recap']

  it('returns null for bare `coco`', () => {
    expect(unknownCommandMessage([], known)).toBeNull()
    expect(unknownCommandMessage(['$0'], known)).toBeNull()
  })

  it('suggests the closest command for `coco comit`', () => {
    expect(unknownCommandMessage(['comit'], known)).toBe('Unknown command: comit. Did you mean `coco commit`?')
  })

  it('points to --help when nothing is close', () => {
    expect(unknownCommandMessage(['frobnicate'], known)).toBe(
      'Unknown command: frobnicate. Run `coco --help` to see the commands.'
    )
  })
})

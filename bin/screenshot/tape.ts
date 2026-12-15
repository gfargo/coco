/**
 * Tape file generator — converts a `ScreenshotRecipe` into a VHS tape
 * file (the DSL VHS uses to drive a PTY: keystrokes, sleeps, capture
 * directives, etc.).
 *
 * Each recipe produces a single `.tape` file under `.screenshots/`
 * which we then hand to the `vhs` CLI. Keeping the tape generation
 * pure (no I/O) makes it easy to test and inspect.
 */

import type { ScreenshotRecipe, ScreenshotRecipeAction } from './recipes'
import { SNAPSHOT_NOW } from './recipes'
import { renderSetTheme, resolveVhsTheme } from './terminalThemes'

/**
 * Determine which coco theme preset a recipe renders. Prefers the
 * explicit `theme` field, falling back to parsing `--theme <preset>`
 * out of the command string (most theme recipes only set it there).
 */
function resolvePreset(recipe: ScreenshotRecipe): string | undefined {
  if (recipe.theme) return recipe.theme
  const match = recipe.command.match(/--theme[=\s]+(\S+)/)
  return match?.[1]
}

type TapeOptions = {
  /**
   * Absolute path to the temporary git scenario directory the recipe
   * spun up. The tape `cd`s here before launching coco.
   */
  cwd: string
  /**
   * Output PNG path (the recipe's name with `.png` appended).
   */
  outputPng: string
  /**
   * Optional output GIF path. Emitted when `recipe.emitGif` is true.
   */
  outputGif?: string
  /**
   * Path to the coco CLI entry point we should run. Typically
   * `<repo>/node_modules/.bin/tsx <repo>/src/index.ts`.
   */
  cocoCommand: string
  /**
   * Absolute path to the repo root. Used to prepend
   * `node_modules/.bin` to PATH so the VHS shell can find `tsx`,
   * `node`, etc. without relying on the user's global PATH.
   */
  repoRoot: string
  /**
   * Directory containing the `node` binary (dirname of
   * `process.execPath`). Prepended to PATH so tsx can find node
   * at runtime inside the VHS shell.
   */
  nodeBinDir: string
  /**
   * Optional directory holding a mock `gh`. Prepended to PATH (ahead of
   * everything) so the pull-request / triage / issues views render
   * canned data instead of the real GitHub CLI.
   */
  ghMockDir?: string
  /** Optional directory holding a mock `glab`. Prepended to PATH like `ghMockDir`. */
  glabMockDir?: string
  /**
   * Absolute path to the recording's throwaway global git config (see
   * `gitConfig.ts`), exported as `GIT_CONFIG_GLOBAL` inside the VHS shell.
   */
  gitConfigGlobal: string
}

const DEFAULT_DIMENSIONS = { cols: 140, rows: 40 } as const

/**
 * How long to wait after the command launches before capturing. With the
 * dist/ build (no tsx overhead), Node starts in <200ms. The workstation's
 * async git data load still needs ~1-2s. 2500ms gives comfortable headroom
 * without introducing visible dead air in GIF recordings.
 */
const POST_LAUNCH_SETTLE_MS = 2500

/**
 * Boot-recording timings (`recordFromBoot` GIFs only). Most demo GIFs
 * hide the entire launch and start recording on the already-painted UI
 * (POST_LAUNCH_SETTLE_MS above). A `recordFromBoot` recipe instead wants
 * to *show* the workstation coming to life: the goal frame-0 is coco's
 * full-screen chrome already mounted but still "Loading commits…", which
 * then fills in with real data on camera.
 *
 * The timing here is sensitive and was tuned empirically against
 * `demo-boot-workstation` (with dist/ build — no tsx overhead):
 *   - < ~500ms:  Node hasn't mounted coco yet, so Show reveals the raw
 *     shell line — looks broken.
 *   - ~700ms:    alt-screen mounted, but coco still shows its `<detached>`
 *     branch placeholder while it resolves HEAD — usable, but off-message.
 *   - ~900ms:    the sweet spot — sidebar + header resolved (`⎇ main ·
 *     loading commits`), only the commit graph still spinning. The clean
 *     "coming to life" frame we want.
 *   - > ~1400ms: data has already loaded; frame-0 is the finished UI and
 *     the boot reveal is lost (degrades to a normal demo GIF).
 * If a regenerated boot GIF opens on the shell command line, nudge
 * BOOT_HIDDEN_MS up until frame-0 is coco's loading screen again.
 */
const BOOT_HIDDEN_MS = 900
const BOOT_VISIBLE_SETTLE_MS = 1800

/**
 * The launch-to-capture settle lines, which differ by recipe mode:
 *  - recordFromBoot GIF: hide the cold-start, then Show + Output so the
 *    loading→loaded paint is recorded (the authentic boot-up).
 *  - normal GIF: stay hidden through the full settle, then Show + Output
 *    on the finished UI (no boot/loading frames).
 *  - screenshot: just settle (Show already happened before the launch).
 */
function buildLaunchSettle(recipe: ScreenshotRecipe, options: TapeOptions): string[] {
  if (recipe.emitGif && recipe.recordFromBoot) {
    return [
      `Sleep ${BOOT_HIDDEN_MS}ms`,
      `Show`,
      `Output "${options.outputGif}"`,
      `Sleep ${BOOT_VISIBLE_SETTLE_MS}ms`,
      ``,
    ]
  }
  if (recipe.emitGif) {
    return [
      `Sleep ${POST_LAUNCH_SETTLE_MS}ms`,
      `Show`,
      `Sleep 500ms`,
      `Output "${options.outputGif}"`,
      ``,
    ]
  }
  return [`Sleep ${POST_LAUNCH_SETTLE_MS}ms`]
}

/**
 * Quote a string for safe inclusion in a VHS `Type "..."` directive.
 * VHS uses double-quoted strings; backslashes and double-quotes need
 * escaping. Newlines aren't supported inside Type — callers should
 * use `Enter` for those.
 */
function quoteTapeString(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function renderAction(action: ScreenshotRecipeAction): string[] {
  switch (action.kind) {
    case 'sleep':
      return [`Sleep ${action.ms}ms`]
    case 'type':
      return [`Type "${quoteTapeString(action.text)}"`]
    case 'key': {
      const count = action.count && action.count > 1 ? ` ${action.count}` : ''
      return [`${action.key}${count}`]
    }
  }
}

/**
 * Keys to forward from the driver's process.env into the VHS shell.
 * These enable AI-powered commands (commit, changelog, review) to
 * make real LLM calls for demo GIFs. Only exported if present.
 */
const FORWARDED_ENV_KEYS = [
  // AI providers
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'OLLAMA_HOST',
  'OPENROUTER_API_KEY',
  'COCO_SERVICE_PROVIDER',
  'COCO_SERVICE_MODEL',
  'COCO_SERVICE_BASE_URL',
  'COCO_SERVICE_ENDPOINT',
  // GitHub CLI — needed for PR counts, issue triage, etc.
  'GH_TOKEN',
  'GITHUB_TOKEN',
]

/**
 * The credential subset of FORWARDED_ENV_KEYS — API keys and tokens
 * whose values must never reach the logs. Kept separate from the
 * non-secret config keys (provider / model / host / URL) so redaction
 * targets only real secrets and doesn't blank out, say, a model name or
 * an Ollama host.
 */
const SECRET_ENV_KEYS = [
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'OPENROUTER_API_KEY',
  'GH_TOKEN',
  'GITHUB_TOKEN',
]

function buildEnvExports(): string[] {
  const lines: string[] = []
  for (const key of FORWARDED_ENV_KEYS) {
    const value = process.env[key]
    if (value) {
      // Use unquoted export — values shouldn't contain spaces.
      // If they do, the user should set them in their shell directly.
      lines.push(`Type "export ${key}=${value}"`)
      lines.push(`Enter`)
      lines.push(`Sleep 100ms`)
    }
  }
  return lines
}

/**
 * Build exports for per-recipe env overrides. These take precedence over
 * forwarded host env (emitted after `buildEnvExports`) so a recipe can
 * pin a specific provider/model for deterministic capture.
 */
function buildRecipeEnvExports(env: Record<string, string> | undefined): string[] {
  if (!env) return []
  const lines: string[] = []
  for (const [key, value] of Object.entries(env)) {
    lines.push(`Type "export ${key}=${value}"`)
    lines.push(`Enter`)
    lines.push(`Sleep 100ms`)
  }
  return lines
}

// Minimum length for a forwarded value to be treated as a secret worth
// masking. Guards against blanking out short, non-sensitive settings
// (e.g. an `OLLAMA_HOST` of `localhost`) or empty strings — and against
// a 1-2 char value matching incidental substrings of the log stream.
const SECRET_MIN_LENGTH = 8

/**
 * True when any forwarded env var currently holds a secret-length value.
 * Lets callers warn (e.g. `--keep-tape`) only when a written tape would
 * actually contain credentials.
 */
export function hasForwardedSecrets(): boolean {
  return SECRET_ENV_KEYS.some((key) => (process.env[key]?.length ?? 0) >= SECRET_MIN_LENGTH)
}

/**
 * Build a function that masks forwarded secret values wherever they
 * appear in a string. VHS echoes every tape command it runs — including
 * the `Type "export OPENAI_API_KEY=…"` lines from `buildEnvExports()` —
 * to its stdout, so without redaction the raw keys/tokens stream into
 * the terminal and any captured logs.
 *
 * Snapshots `process.env` at call time, so call it after the driver has
 * populated the env (e.g. the `gh auth token` → `GH_TOKEN` fallback).
 * Returns an identity function when nothing sensitive is set, so callers
 * can apply it unconditionally.
 */
export function createSecretRedactor(): (text: string) => string {
  const secrets = SECRET_ENV_KEYS
    .map((key) => process.env[key])
    .filter((value): value is string => typeof value === 'string' && value.length >= SECRET_MIN_LENGTH)
    // Longest first so a value that contains a shorter one as a
    // substring is masked in full before the shorter pass runs.
    .sort((a, b) => b.length - a.length)
  if (secrets.length === 0) return (text) => text
  return (text: string) => {
    let masked = text
    for (const secret of secrets) {
      masked = masked.split(secret).join('[redacted]')
    }
    return masked
  }
}

/**
 * Build the VHS tape content for a recipe. The result is a string
 * ready to write to a `.tape` file.
 */
export function buildTape(recipe: ScreenshotRecipe, options: TapeOptions): string {
  const dims: { cols: number; rows: number; rowSlack?: number } = recipe.dimensions || DEFAULT_DIMENSIONS

  const header = [
    `# Auto-generated by bin/screenshot.ts — do not edit by hand.`,
    `# Recipe: ${recipe.name}`,
    `# ${recipe.description}`,
    ``,
    // For screenshots: no Output directive (we use Screenshot command).
    // For GIFs: Output is placed AFTER the settle time (below) so the
    // recording starts with the fully-loaded UI, not the boot phase.
    ``,
    `Set Shell "bash"`,
    `Set FontSize 14`,
    // Explicit padding + measured per-cell size (≈9.35w × 16.55h at
    // FontSize 14) so the terminal renders EXACTLY `dims.cols × dims.rows`.
    // vhs's default padding (~65px/side) otherwise ate ~14 cols / ~8 rows,
    // which silently shrank the 80×24 single-pane recipes below the
    // "terminal too small" floor (they captured the fallback message
    // instead of the UI). Calibrated empirically against Padding 0.
    `Set Padding 30`,
    `Set Width ${Math.round(dims.cols * 9.35 + 60)}`,
    `Set Height ${Math.round((dims.rows + (dims.rowSlack ?? 0)) * 16.55 + 60)}`,
    `Set TypingSpeed 50ms`,
    `Set CursorBlink false`,
    // Pin the *terminal's* palette to match coco's --theme. coco presets
    // only carry foreground accents, so without a matching terminal
    // background every theme would render on the same surface and look
    // near-identical. resolveVhsTheme pairs the preset with its canonical
    // background/foreground (named "Catppuccin Mocha" fallback for the
    // default + monochrome presets). See terminalThemes.ts.
    renderSetTheme(resolveVhsTheme(resolvePreset(recipe))),
    ``,
    // Hide the boot of the command (cd + the launch line) so the
    // captured frame is just the rendered view, not "$ coco ui …".
    `Hide`,
    // Type setup commands instantly (0ms) so the shell processes
    // them before the visible portion starts. The default TypingSpeed
    // only applies to the visible command for aesthetics.
    `Set TypingSpeed 0ms`,
    `Type "cd ${quoteTapeString(options.cwd)}"`,
    `Enter`,
    `Sleep 300ms`,
    // Use a throwaway global git config that marks every directory as safe,
    // so git doesn't refuse to operate on the temp scenario dir (macOS
    // safe.directory check). Never run `git config --global` without this:
    // it would write to the real ~/.gitconfig of whoever records.
    `Type "export GIT_CONFIG_GLOBAL='${quoteTapeString(options.gitConfigGlobal)}'"`,
    `Enter`,
    `Sleep 300ms`,
    // Ensure the VHS shell can find node + tsx + git + gh + system utils.
    // Include /usr/local/bin and /opt/homebrew/bin for tools like gh.
    // $PATH expands to the shell's existing PATH (includes /usr/bin etc).
    `Type "export PATH=${options.ghMockDir ? `${quoteTapeString(options.ghMockDir)}:` : ''}${options.glabMockDir ? `${quoteTapeString(options.glabMockDir)}:` : ''}${quoteTapeString(options.repoRoot)}/node_modules/.bin:${quoteTapeString(options.nodeBinDir)}:/usr/local/bin:/opt/homebrew/bin:$PATH"`,
    `Enter`,
    `Sleep 300ms`,
    // Snapshot mode pin — freezes wall-clock `now` for relative
    // date formatters in the workstation render path.
    `Type "export COCO_SNAPSHOT_NOW='${SNAPSHOT_NOW}'"`,
    `Enter`,
    `Sleep 300ms`,
    // Forward API keys from the driver's env (loaded from .env) into
    // the VHS shell so AI-powered commands (commit, changelog, review)
    // can make real LLM calls for demo GIFs.
    ...buildEnvExports(),
    // Per-recipe env overrides (e.g. pin a fast model for commit demos).
    // Emitted after forwarded env so recipe-level settings win.
    ...buildRecipeEnvExports(recipe.env),
    // NO_COLOR is set per-recipe via theme=monochrome; otherwise we
    // let coco's own theme machinery paint.
    recipe.theme === 'monochrome' ? `Type "export NO_COLOR=1"` : null,
    recipe.theme === 'monochrome' ? `Enter` : null,
    // For GIF recipes with visibleCommand: Show the terminal, start GIF
    // recording, type the pretty command visibly. The alias wraps the real
    // command (with hidden --repo/--dry-run flags) so the viewer watches
    // `coco commit` execute live — spinner, output, everything streams in
    // naturally. No hide/show dance.
    ...(recipe.emitGif && recipe.visibleCommand ? [
      // Build a bash function that wraps the real command behind the pretty
      // visible one. E.g. typing `coco commit` actually runs
      // `coco commit --dry-run --repo /tmp/...`
      `Type "function coco() { ${quoteTapeString(options.cocoCommand)} ${quoteTapeString(recipe.command)} --repo ${quoteTapeString(options.cwd)}; }"`,
      `Enter`,
      `Sleep 100ms`,
      `Type "clear"`,
      `Enter`,
      `Sleep 200ms`,
      `Show`,
      `Sleep 500ms`,
      `Output "${options.outputGif}"`,
      `Set TypingSpeed 80ms`,
      `Type "${quoteTapeString(recipe.visibleCommand)}"`,
      `Sleep 300ms`,
      `Enter`,
      `Set TypingSpeed 0ms`,
      ``,
    ] : [
      // Alias the raw tsx path so the visible command line shows `coco`
      // instead of the full /path/to/node_modules/.bin/tsx .../src/index.ts.
      `Type "alias coco='${quoteTapeString(options.cocoCommand)}'"`,
      `Enter`,
      `Sleep 100ms`,
      // Clear AFTER all setup (env, alias) so the terminal is pristine
      // when Show reveals it — no leftover export/alias lines visible.
      `Type "clear"`,
      `Enter`,
      `Sleep 200ms`,
      // For GIF recipes: keep hidden through boot so the recording
      // starts with the fully-loaded UI, not the typing/loading phase.
      // For screenshot-only recipes: Show before the command.
      ...(recipe.emitGif ? [] : [`Show`, ``]),
      // Launch coco with --repo pointing at the scenario dir. Keep
      // TypingSpeed at 0 so the command executes immediately.
      `Type "coco ${quoteTapeString(recipe.command)} --repo ${quoteTapeString(options.cwd)}"`,
      `Enter`,
      // Settle + (for GIFs) start recording. See buildLaunchSettle for the
      // three modes — normal GIFs start on the finished UI, recordFromBoot
      // GIFs start on the boot-up, screenshots just settle.
      ...buildLaunchSettle(recipe, options),
    ]),
  ]

  // For GIF recipes, strip any trailing quit (`q`) the recipe baked into
  // its actions — plus everything after it. Quitting coco mid-recording
  // drops to the shell, and that post-exit prompt gets captured as the
  // GIF's final frame. The recording should end on the last rendered UI
  // frame; VHS terminates the PTY cleanly when the tape ends, so coco
  // doesn't need an explicit quit. Screenshot-only recipes keep the quit
  // (it runs after the PNG is captured and promptly releases the PTY).
  let actions = recipe.actions || []
  if (recipe.emitGif) {
    const lastQuit = actions.reduce(
      (acc, action, i) =>
        action.kind === 'type' && action.text.trim() === 'q' ? i : acc,
      -1,
    )
    if (lastQuit !== -1) actions = actions.slice(0, lastQuit)
  }
  const actionLines = actions.flatMap((action) => renderAction(action))

  // Final settle before VHS captures the closing frame — gives any
  // late-arriving render (e.g. async scenario context loaders) time
  // to land before the screenshot is taken.
  const trailer = [
    ``,
    `Sleep 500ms`,
    // Take a single screenshot. VHS resolves the path relative to
    // its own cwd (which the driver sets to the scenario dir). Use
    // a bare filename; the driver moves it to the final location.
    `Screenshot screenshot.png`,
    `Sleep 200ms`,
    // GIF recipes end the recording HERE, on the last rendered UI frame —
    // their trailing quit is stripped from the actions above, and VHS
    // terminates the PTY cleanly at tape end. Screenshot-only recipes quit
    // now (the PNG is already captured, so this just releases the PTY).
    ...(recipe.emitGif ? [] : [`Type "q"`, `Sleep 200ms`]),
  ]

  return [
    ...header.filter((line): line is string => line !== null),
    ...actionLines,
    ...trailer,
  ].join('\n') + '\n'
}

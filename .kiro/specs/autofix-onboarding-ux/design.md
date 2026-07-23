# Design Document: Auto-Fix Onboarding UX

## Overview

This feature improves the auto-fix agent onboarding experience by adding three capabilities:

1. **Binary Detector** — a reusable async utility that checks whether a named executable is available on the system PATH, using platform-appropriate commands (`command -v` on POSIX, `where` on Windows) with a configurable timeout.
2. **TaskList Enhancement** — the review TaskList performs a one-time pre-flight binary check at construction and visually disables/dims the auto-fix menu item with explanatory text when the tool is unavailable.
3. **Init Wizard Step** — a new step in `coco init` that asks users whether to configure an auto-fix agent, presents a provider picker (codex, claude, gemini, kiro), runs a binary availability check, and reports the result.
4. **KiroAdapter** — a new adapter in the autofix registry following the same `BaseAdapter` pattern as Codex/Claude/Gemini.

## Architecture

```mermaid
graph TD
    subgraph "src/lib/autofix/"
        BD[binaryDetector.ts]
        IDX[index.ts — registry]
        TYPES[types.ts]
        subgraph "adapters/"
            CODEX[codex.ts]
            CLAUDE[claude.ts]
            GEMINI[gemini.ts]
            KIRO[kiro.ts — NEW]
        end
    end

    subgraph "src/lib/ui/"
        TL[TaskList.ts]
    end

    subgraph "src/commands/init/"
        HANDLER[handler.ts]
        QUESTIONS[questions.ts]
    end

    TL -->|"pre-flight check"| BD
    HANDLER -->|"post-selection check"| BD
    IDX -->|"registers"| KIRO
    TL -->|"uses"| IDX
```

### Data Flow

```mermaid
sequenceDiagram
    participant User
    participant InitWizard as coco init
    participant Questions as questions.ts
    participant BD as binaryDetector
    participant Config as Config File

    User->>InitWizard: runs `coco init`
    Note over InitWizard: ... LLM provider/model steps ...
    InitWizard->>Questions: setupAutoFix() — yes/no
    alt User declines
        InitWizard->>Config: omit autoFixTool
    else User accepts
        InitWizard->>Questions: selectAutoFixProvider()
        Questions-->>InitWizard: provider (e.g. "kiro")
        InitWizard->>BD: isBinaryAvailable("kiro")
        BD-->>InitWizard: true / false
        alt binary found
            InitWizard->>User: "✓ kiro is available"
        else binary not found
            InitWizard->>User: "⚠ kiro not found — install hint"
        end
        InitWizard->>Config: write autoFixTool = provider
    end
```

```mermaid
sequenceDiagram
    participant User
    participant TL as TaskList
    participant BD as binaryDetector
    participant AF as runAutoFix

    TL->>TL: constructor(items, config)
    alt config.autoFixTool is set
        TL->>BD: isBinaryAvailable(config.autoFixTool)
        BD-->>TL: boolean
        TL->>TL: store this.autoFixAvailable
    else no autoFixTool
        TL->>TL: this.autoFixAvailable = false
    end

    User->>TL: presses 'a'
    alt autoFixAvailable === true
        TL->>AF: runAutoFix(item, config)
    else not configured
        TL->>User: "No auto-fix tool configured. Run coco init."
    else binary not found
        TL->>User: "<tool> not found. Install it to use auto-fix."
    end
```

## Components and Interfaces

### 1. Binary Detector (`src/lib/autofix/binaryDetector.ts`)

A single exported async function. No class, no state — purely functional.

```typescript
/**
 * Check whether a binary is available on the system PATH.
 *
 * Uses `command -v <name>` on POSIX and `where <name>` on Windows.
 * Returns false (never throws) for empty/whitespace names, spawn errors,
 * non-zero exits, and timeouts.
 *
 * @param binaryName - The executable name to look up (e.g. "kiro")
 * @param timeoutMs  - Maximum wait time (default 5000ms)
 * @returns Promise<boolean> — true if resolvable on PATH, false otherwise
 */
export async function isBinaryAvailable(binaryName: string, timeoutMs?: number): Promise<boolean>
```

**Implementation details:**
- Trims input; if result is empty → return `false` immediately (no spawn).
- Determines platform: `process.platform === 'win32'` → `where`, else `command` with args `['-v', binaryName]`.
- Spawns via `child_process.spawn` (no shell required for `command -v`; on POSIX uses `/bin/sh -c "command -v <name>"` since `command` is a shell built-in).
- Sets up a `setTimeout` that kills the child and resolves `false` on timeout (default 5000ms).
- Resolves `true` on exit code 0, `false` on non-zero.
- Catches `error` event (ENOENT from spawn itself) → resolves `false`.
- Clears timeout on resolution.

```typescript
// Internal implementation sketch
import { spawn, ChildProcess } from 'child_process'

const DEFAULT_TIMEOUT_MS = 5000

export async function isBinaryAvailable(
  binaryName: string,
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): Promise<boolean> {
  const trimmed = binaryName.trim()
  if (!trimmed) return false

  const isWindows = process.platform === 'win32'
  const cmd = isWindows ? 'where' : '/bin/sh'
  const args = isWindows ? [trimmed] : ['-c', `command -v ${trimmed}`]

  return new Promise<boolean>((resolve) => {
    let resolved = false
    let child: ChildProcess

    const timer = setTimeout(() => {
      if (!resolved) {
        resolved = true
        child?.kill()
        resolve(false)
      }
    }, timeoutMs)

    try {
      child = spawn(cmd, args, { stdio: 'ignore' })
    } catch {
      clearTimeout(timer)
      return resolve(false)
    }

    child.on('error', () => {
      if (!resolved) {
        resolved = true
        clearTimeout(timer)
        resolve(false)
      }
    })

    child.on('close', (code) => {
      if (!resolved) {
        resolved = true
        clearTimeout(timer)
        resolve(code === 0)
      }
    })
  })
}
```

### 2. TaskList Modifications (`src/lib/ui/TaskList.ts`)

**New instance properties:**

```typescript
private autoFixAvailable: boolean = false
private autoFixDisabledReason: 'not-configured' | 'binary-not-found' | null = null
```

**Constructor changes:**

The constructor becomes aware of binary availability. Since `isBinaryAvailable` is async, the check runs during construction and the result is awaited before the first render in a new `initialize()` method (or the existing `start()` method awaits it before entering the loop).

```typescript
constructor(items: ReviewFeedbackItem[], config?: AutoFixConfig) {
  // ... existing initialization ...
  // Binary check is deferred to start() since constructor can't be async
}

public async start() {
  // Pre-flight binary check (once, at startup)
  await this.checkAutoFixAvailability()
  // ... existing event loop ...
}

private async checkAutoFixAvailability(): Promise<void> {
  if (!this.config?.autoFixTool) {
    this.autoFixAvailable = false
    this.autoFixDisabledReason = 'not-configured'
    return
  }

  const available = await isBinaryAvailable(this.config.autoFixTool, 3000)
  this.autoFixAvailable = available
  this.autoFixDisabledReason = available ? null : 'binary-not-found'
}
```

**Menu rendering changes in `getChoices()`:**

```typescript
private getChoices() {
  let autoFixLabel: string
  if (this.autoFixDisabledReason === 'not-configured') {
    autoFixLabel = chalk.dim(`🤖 Auto-fix ${hotKey('a')} (not configured)`)
  } else if (this.autoFixDisabledReason === 'binary-not-found') {
    autoFixLabel = chalk.dim(`🤖 Auto-fix ${hotKey('a')} (binary not found)`)
  } else {
    autoFixLabel = `🤖 Auto-fix ${hotKey('a')}`
  }

  return [
    { name: `✅ Mark as complete ${hotKey('d')}`, value: 'complete' },
    { name: `📂 Open file ${hotKey('o')}`, value: 'open' },
    { name: autoFixLabel, value: 'autofix' },
    // ... rest unchanged
  ]
}
```

**`autoFix()` method changes:**

```typescript
private async autoFix(): Promise<void> {
  if (this.autoFixDisabledReason === 'not-configured') {
    console.log(chalk.yellow('No auto-fix tool configured. Run `coco init` to set one up.'))
    return
  }
  if (this.autoFixDisabledReason === 'binary-not-found') {
    console.log(
      chalk.yellow(`${this.config!.autoFixTool} not found on PATH. Install it to use auto-fix.`)
    )
    return
  }
  // ... existing auto-fix logic unchanged ...
}
```

### 3. Init Wizard Auto-Fix Step (`src/commands/init/questions.ts` + `handler.ts`)

**New questions (in `questions.ts`):**

```typescript
// Provider-to-install-hint mapping
const AUTO_FIX_INSTALL_HINTS: Record<string, string> = {
  codex: 'npm i -g @openai/codex',
  claude: 'https://docs.anthropic.com/en/docs/claude-code',
  gemini: 'https://ai.google.dev/gemini-api/docs/quickstart',
  kiro: 'https://kiro.dev/docs/install',
}

export const questions = {
  // ... existing questions ...

  setupAutoFix: async (): Promise<boolean> =>
    await confirmPrompt({
      message: 'set up a review auto-fix agent?',
      default: false,
    }),

  selectAutoFixProvider: async (): Promise<string> =>
    await selectPrompt<string>({
      message: 'select auto-fix provider:',
      choices: [
        { name: 'Codex (OpenAI)', value: 'codex' },
        { name: 'Claude (Anthropic)', value: 'claude' },
        { name: 'Gemini (Google)', value: 'gemini' },
        { name: 'Kiro', value: 'kiro' },
      ],
    }),
}
```

**Handler integration (in `handler.ts`):**

The auto-fix setup step is inserted after the LLM provider/model configuration loop and before the `configureAdvancedOptions` prompt:

```typescript
// --- After the LLM provider/model selection loop ---

// Auto-fix agent setup step
const wantsAutoFix = await questions.setupAutoFix()
if (wantsAutoFix) {
  const autoFixProvider = await questions.selectAutoFixProvider()
  config.autoFixTool = autoFixProvider

  const binaryFound = await isBinaryAvailable(autoFixProvider)
  if (binaryFound) {
    logger.log(chalk.green(`  ✓ ${autoFixProvider} is available on PATH`))
  } else {
    const hint = AUTO_FIX_INSTALL_HINTS[autoFixProvider] || ''
    logger.log(
      chalk.yellow(`  ⚠ ${autoFixProvider} not found on PATH.`) +
      (hint ? chalk.dim(` Install: ${hint}`) : '')
    )
  }
}

// --- Then continues to advancedOptions as before ---
```

The `ConfigWithServiceObject` type (or the config shape built in the handler) already has an optional `autoFixTool` field via the existing `AutoFixConfig` type. The field is only set when the user accepts — otherwise it remains `undefined` and is omitted from the persisted config.

### 4. KiroAdapter (`src/lib/autofix/adapters/kiro.ts`)

Follows the identical pattern established by CodexAdapter, ClaudeAdapter, and GeminiAdapter:

```typescript
import { spawn } from 'child_process'
import { BaseAdapter } from '../types'

export class KiroAdapter implements BaseAdapter {
  async run(prompt: string, options?: Record<string, string>, apiKey?: string): Promise<void> {
    const args: string[] = []

    if (options) {
      for (const [key, value] of Object.entries(options)) {
        args.push(`--${key}`, value)
      }
    }

    args.push(prompt)

    const env = { ...process.env }
    if (apiKey) env['KIRO_API_KEY'] = apiKey

    return new Promise((resolve, reject) => {
      const child = spawn('kiro', args, { stdio: 'inherit', env })

      child.on('error', (err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') {
          reject(new Error('kiro binary not found. Please install Kiro: https://kiro.dev/docs/install'))
        } else {
          reject(err)
        }
      })

      child.on('close', (code: number | null) => {
        if (code === 0) {
          resolve()
        } else {
          reject(new Error(`kiro exited with code ${code}`))
        }
      })
    })
  }
}
```

**Registry update (`src/lib/autofix/index.ts`):**

```typescript
import { KiroAdapter } from './adapters/kiro'

const registry: Record<string, BaseAdapter> = {
  codex: new CodexAdapter(),
  claude: new ClaudeAdapter(),
  gemini: new GeminiAdapter(),
  kiro: new KiroAdapter(),
}
```

## Data Models

### AutoFixConfig (existing, unchanged)

```typescript
// src/lib/autofix/types.ts — no changes needed
export type AutoFixConfig = {
  autoFixTool?: string
  autoFixToolOptions?: Record<string, string>
  apiKey?: string
}
```

### TaskList internal state (new properties)

```typescript
// Added to TaskList class
private autoFixAvailable: boolean = false
private autoFixDisabledReason: 'not-configured' | 'binary-not-found' | null = null
```

### Provider-to-binary mapping (init wizard)

```typescript
// The mapping is identity (provider name = binary name) for all current providers:
// codex → codex, claude → claude, gemini → gemini, kiro → kiro
// No separate data structure needed — the provider string IS the binary name.
```

### Install hints (init wizard, static lookup)

```typescript
const AUTO_FIX_INSTALL_HINTS: Record<string, string> = {
  codex: 'npm i -g @openai/codex',
  claude: 'https://docs.anthropic.com/en/docs/claude-code',
  gemini: 'https://ai.google.dev/gemini-api/docs/quickstart',
  kiro: 'https://kiro.dev/docs/install',
}
```

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Binary detector never rejects

*For any* string input (including empty, whitespace-only, valid binaries, invalid binaries, and strings with special characters), and *for any* execution outcome of the underlying subprocess (success, failure, timeout, spawn error), `isBinaryAvailable` SHALL always resolve to a `boolean` value and never reject the returned Promise.

**Validates: Requirements 2.1, 2.5**

### Property 2: Whitespace-only inputs short-circuit to false

*For any* string composed entirely of whitespace characters (spaces, tabs, newlines, carriage returns) of any length (including the empty string), `isBinaryAvailable` SHALL return `false` without spawning any child process.

**Validates: Requirements 2.6**

### Property 3: KiroAdapter forwards all options as CLI flags

*For any* non-empty `Record<string, string>` options map passed to `KiroAdapter.run()`, the spawned `kiro` process argument list SHALL contain `--key value` pairs for every entry in the options map, preserving all keys and values exactly.

**Validates: Requirements 5.4**

## Error Handling

| Component | Error Condition | Behavior |
|-----------|----------------|----------|
| `isBinaryAvailable` | Empty/whitespace input | Returns `false` (no spawn) |
| `isBinaryAvailable` | Spawn ENOENT (lookup command missing) | Returns `false` |
| `isBinaryAvailable` | Non-zero exit code | Returns `false` |
| `isBinaryAvailable` | Timeout (5000ms default) | Kills child, returns `false` |
| `isBinaryAvailable` | Signal termination | Returns `false` |
| TaskList pre-flight | Binary check timeout (3000ms) | Sets `autoFixAvailable = false`, proceeds |
| TaskList pre-flight | Any spawn/lookup error | Sets `autoFixAvailable = false`, proceeds |
| TaskList `autoFix()` | Disabled (not configured) | Prints message, re-renders menu |
| TaskList `autoFix()` | Disabled (binary not found) | Prints message with binary name, re-renders menu |
| KiroAdapter | ENOENT from spawn | Rejects with install-hint error message |
| KiroAdapter | Non-zero exit code | Rejects with exit-code error message |
| Init wizard | Binary not found after selection | Shows warning + install hint, saves config anyway |

**Design rationale:** The binary detector is intentionally "swallow all errors" — it's a best-effort availability check. False negatives (reporting unavailable when it actually is) are preferable to crashes. The TaskList uses a shorter timeout (3000ms) than the detector's default (5000ms) because it's a blocking step before interactive UI appears — users shouldn't wait more than 3 seconds for a pre-flight check.

## Testing Strategy

### Property-Based Tests

**Library:** `fast-check` (already used in the project for `.www` property tests)

**Configuration:** Minimum 100 iterations per property test.

| Property | Test File | Strategy |
|----------|-----------|----------|
| Property 1: Never rejects | `src/lib/autofix/binaryDetector.test.ts` | Generate arbitrary strings + mock spawn to simulate various outcomes (ENOENT, signals, timeouts, exit codes). Verify every call resolves to a boolean. |
| Property 2: Whitespace short-circuit | `src/lib/autofix/binaryDetector.test.ts` | Generate whitespace-only strings (`fc.stringOf(fc.constantFrom(' ', '\t', '\n', '\r'))`). Spy on `child_process.spawn` and verify it's never called. Verify result is `false`. |
| Property 3: Options forwarding | `src/lib/autofix/adapters/kiro.test.ts` | Generate `Record<string, string>` maps. Mock spawn, capture args. Verify every key-value pair appears as `--key value` in the args array. |

**Tag format:**
```
// Feature: autofix-onboarding-ux, Property 1: Binary detector never rejects
// Feature: autofix-onboarding-ux, Property 2: Whitespace-only inputs short-circuit to false
// Feature: autofix-onboarding-ux, Property 3: KiroAdapter forwards all options as CLI flags
```

### Unit Tests (Example-Based)

| File | Coverage |
|------|----------|
| `src/lib/autofix/binaryDetector.test.ts` | Known-available binary (e.g. `node`) → true; nonsense name → false; timeout behavior with fake timers; Windows vs POSIX branch |
| `src/lib/autofix/adapters/kiro.test.ts` | ENOENT error message; non-zero exit code; env inheritance; API key injection |
| `src/lib/ui/TaskList.test.ts` | Menu rendering in all three states (not-configured, binary-not-found, available); keypress 'a' behavior in disabled states; pre-flight check called once |
| `src/commands/init/init.test.ts` | Auto-fix step skipped when declined; provider selection persists to config; binary-found message; binary-not-found warning with hint |

### Integration Tests

| Scenario | Verification |
|----------|-------------|
| `isBinaryAvailable('node')` on real system | Returns `true` (node is always available in test env) |
| `isBinaryAvailable('nonexistent_binary_xyz')` on real system | Returns `false` |
| KiroAdapter with missing binary | Rejects with correct error message |

### Edge Cases (covered by generators or explicit tests)

- Binary names containing spaces, special characters, path separators
- Very long binary names (>256 chars)
- `autoFixTool` set to empty string in config
- Timeout fires at exact boundary (race between close and timeout)
- `process.platform` mock for Windows code path

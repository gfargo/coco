# Implementation Plan: Auto-Fix Onboarding UX

## Overview

Implement a binary availability detector, a KiroAdapter for the auto-fix registry, TaskList pre-flight checks with disabled state rendering, and an init wizard auto-fix setup step. Each task builds incrementally — foundational utilities first, then consumers, then wiring and integration.

## Tasks

- [ ] 1. Implement binary detector utility
  - [ ] 1.1 Create `src/lib/autofix/binaryDetector.ts`
    - Export async function `isBinaryAvailable(binaryName: string, timeoutMs?: number): Promise<boolean>`
    - Trim input; return `false` immediately for empty/whitespace-only strings (no spawn)
    - Use `process.platform === 'win32'` to choose `where` vs `/bin/sh -c "command -v <name>"`
    - Spawn via `child_process.spawn` with `stdio: 'ignore'`
    - Implement timeout (default 5000ms) that kills child and resolves `false`
    - Resolve `true` on exit code 0, `false` on non-zero
    - Catch `error` event (ENOENT) and resolve `false`
    - Clear timeout on resolution
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7_

  - [ ]* 1.2 Write property test: Binary detector never rejects
    - **Property 1: Binary detector never rejects**
    - **Validates: Requirements 2.1, 2.5**
    - Create `src/lib/autofix/binaryDetector.test.ts`
    - Use `fast-check` to generate arbitrary strings (including empty, whitespace, special chars)
    - Mock `child_process.spawn` to simulate ENOENT, signals, timeouts, various exit codes
    - Assert every call resolves to a boolean and never rejects

  - [ ]* 1.3 Write property test: Whitespace-only inputs short-circuit
    - **Property 2: Whitespace-only inputs short-circuit to false**
    - **Validates: Requirements 2.6**
    - In `src/lib/autofix/binaryDetector.test.ts`
    - Use `fc.stringOf(fc.constantFrom(' ', '\t', '\n', '\r'))` to generate whitespace strings
    - Spy on `child_process.spawn` and assert it is never called
    - Assert result is `false`

  - [ ]* 1.4 Write unit tests for binary detector
    - In `src/lib/autofix/binaryDetector.test.ts`
    - Test known-available binary (`node`) returns `true`
    - Test nonsense name returns `false`
    - Test timeout behavior using fake timers
    - Test Windows vs POSIX branch via `process.platform` mock
    - Test empty string and whitespace-only inputs
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7_

- [ ] 2. Implement KiroAdapter and register in autofix registry
  - [ ] 2.1 Create `src/lib/autofix/adapters/kiro.ts`
    - Implement `KiroAdapter` class implementing `BaseAdapter`
    - `run(prompt, options?, apiKey?)` spawns `kiro` with `stdio: 'inherit'`
    - Iterate `options` entries and append `--key value` pairs to args
    - Append `prompt` as last arg
    - Spread `process.env` and inject `KIRO_API_KEY` if `apiKey` is provided
    - Handle ENOENT with install-hint error message
    - Reject on non-zero exit code
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5_

  - [ ] 2.2 Register KiroAdapter in `src/lib/autofix/index.ts`
    - Import `KiroAdapter` from `./adapters/kiro`
    - Add `kiro: new KiroAdapter()` to the registry object
    - _Requirements: 5.1_

  - [ ]* 2.3 Write property test: KiroAdapter forwards all options as CLI flags
    - **Property 3: KiroAdapter forwards all options as CLI flags**
    - **Validates: Requirements 5.4**
    - Create `src/lib/autofix/adapters/kiro.test.ts`
    - Use `fast-check` to generate `fc.dictionary(fc.string(), fc.string())` option maps
    - Mock `child_process.spawn`, capture the args array
    - Assert every key-value pair appears as `--key value` in order

  - [ ]* 2.4 Write unit tests for KiroAdapter
    - In `src/lib/autofix/adapters/kiro.test.ts`
    - Test ENOENT produces install-hint error message
    - Test non-zero exit code rejection
    - Test env inheritance and `KIRO_API_KEY` injection
    - Test prompt is last argument
    - _Requirements: 5.2, 5.3, 5.4, 5.5_

- [ ] 3. Checkpoint — Ensure binary detector and KiroAdapter tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 4. Implement TaskList pre-flight check and disabled menu state
  - [ ] 4.1 Modify `src/lib/ui/TaskList.ts` — add pre-flight binary check
    - Add private properties: `autoFixAvailable: boolean = false`, `autoFixDisabledReason: 'not-configured' | 'binary-not-found' | null = null`
    - Import `isBinaryAvailable` from `../autofix/binaryDetector`
    - Add private method `checkAutoFixAvailability()`: if no `autoFixTool` configured, set reason to `'not-configured'`; otherwise call `isBinaryAvailable(config.autoFixTool, 3000)` and set availability/reason accordingly
    - Call `await this.checkAutoFixAvailability()` at the top of `start()` before the loop
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5_

  - [ ] 4.2 Modify `src/lib/ui/TaskList.ts` — update menu rendering and action handler
    - Update `getChoices()` to render the auto-fix label with chalk.dim and suffix text when disabled (`"(not configured)"` or `"(binary not found)"`)
    - Update `autoFix()` to check `autoFixDisabledReason` before running: print message directing user to `coco init` if not configured, or naming missing binary if not found, then return without advancing
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6_

  - [ ]* 4.3 Write unit tests for TaskList auto-fix disabled states
    - In `src/lib/ui/TaskList.test.ts`
    - Test menu rendering in all three states: not-configured, binary-not-found, available
    - Test keypress `a` behavior when disabled (prints message, re-renders)
    - Test pre-flight check is called exactly once at `start()`
    - Mock `isBinaryAvailable` to return `true`/`false`
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 4.1, 4.2_

- [ ] 5. Implement init wizard auto-fix setup step
  - [ ] 5.1 Add auto-fix questions to `src/commands/init/questions.ts`
    - Add `setupAutoFix()` function: yes/no confirmation prompt defaulting to "no"
    - Add `selectAutoFixProvider()` function: select prompt with choices codex, claude, gemini, kiro
    - Add `AUTO_FIX_INSTALL_HINTS` record mapping provider names to install URLs/commands
    - _Requirements: 1.1, 1.3_

  - [ ] 5.2 Integrate auto-fix step in `src/commands/init/handler.ts`
    - Import `isBinaryAvailable` from `../../lib/autofix/binaryDetector`
    - After LLM provider/model configuration, before advanced options:
      - Call `questions.setupAutoFix()` — if declined, skip and omit `autoFixTool`
      - If accepted, call `questions.selectAutoFixProvider()`, set `config.autoFixTool`
      - Run `isBinaryAvailable(provider)` and display result (green check or yellow warning with install hint)
    - Persist `autoFixTool` to config only when user accepts
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8_

  - [ ]* 5.3 Write unit tests for init wizard auto-fix step
    - In `src/commands/init/init.test.ts`
    - Test auto-fix step is skipped when user declines
    - Test provider selection persists to config
    - Test binary-found displays green confirmation message
    - Test binary-not-found displays warning with install hint
    - Mock `isBinaryAvailable` and prompt responses
    - _Requirements: 1.1, 1.2, 1.4, 1.6, 1.7, 1.8_

- [ ] 6. Final checkpoint — Lint, typecheck, and full test suite
  - Run `npm run lint`, `npx tsc --noEmit`, and `npm run test:jest`
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for faster MVP
- Each task references specific requirements for traceability
- Checkpoints ensure incremental validation
- Property tests validate universal correctness properties from the design document
- Unit tests validate specific examples and edge cases
- The binary detector is the foundational piece — it must be created first since both TaskList and init wizard depend on it
- KiroAdapter follows the exact same pattern as CodexAdapter/ClaudeAdapter/GeminiAdapter

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "2.1"] },
    { "id": 1, "tasks": ["1.2", "1.3", "1.4", "2.2", "2.3", "2.4"] },
    { "id": 2, "tasks": ["4.1", "5.1"] },
    { "id": 3, "tasks": ["4.2", "5.2"] },
    { "id": 4, "tasks": ["4.3", "5.3"] }
  ]
}
```

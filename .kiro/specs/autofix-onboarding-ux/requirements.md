# Requirements Document

## Introduction

Improve the auto-fix agent onboarding experience in coco so that users can discover, configure, and use the review auto-fix feature without encountering cryptic runtime failures. The feature adds a guided setup step to `coco init`, proactively checks whether the configured tool's binary is available on PATH, and disables the auto-fix menu item in the review TaskList with a helpful message when the tool is unavailable.

## Glossary

- **Init_Wizard**: The interactive `coco init` setup flow that guides users through configuration choices.
- **Auto_Fix_Agent**: An external CLI binary (codex, claude, gemini, or kiro) that applies AI-generated fixes to review findings.
- **Binary_Detector**: A utility that checks whether a named executable exists on the system PATH.
- **TaskList**: The interactive review menu (`src/lib/ui/TaskList.ts`) that presents per-finding actions to the user.
- **Config**: The coco configuration object persisted via `coco init` (globally in `.gitconfig` or per-project in `.coco.json`).
- **Auto_Fix_Menu_Item**: The "🤖 Auto-fix (a)" choice rendered in the TaskList action menu.

## Requirements

### Requirement 1: Init Wizard Auto-Fix Setup Step

**User Story:** As a user running `coco init`, I want to be asked whether I want to set up a review auto-fix agent, so that I can configure it without manually editing config files.

#### Acceptance Criteria

1. WHEN the Init_Wizard reaches the auto-fix setup step (after LLM provider/model configuration and before the advanced options prompt), THE Init_Wizard SHALL ask the user whether they want to configure an Auto_Fix_Agent using a yes/no confirmation prompt defaulting to "no."
2. WHEN the user declines auto-fix setup, THE Init_Wizard SHALL proceed to the next wizard step without writing an `autoFixTool` value to the Config, leaving the field unset.
3. WHEN the user accepts auto-fix setup, THE Init_Wizard SHALL present a provider selection prompt with the choices: codex, claude, gemini, and kiro.
4. WHEN the user selects a provider, THE Init_Wizard SHALL write the selected provider name to the `autoFixTool` field in the Config.
5. WHEN the user selects a provider, THE Binary_Detector SHALL check whether the corresponding binary exists on PATH, where the provider-to-binary mapping is: codex → `codex`, claude → `claude`, gemini → `gemini`, kiro → `kiro`.
6. WHEN the selected binary is found on PATH, THE Init_Wizard SHALL display a single-line confirmation message indicating the binary name and that it is available.
7. WHEN the selected binary is not found on PATH, THE Init_Wizard SHALL display a warning naming the missing binary and a one-line install hint (URL or shell command) for the selected provider, then proceed with saving the provider choice to the Config unchanged.
8. IF the user has not accepted auto-fix setup, THEN THE Init_Wizard SHALL omit the `autoFixTool` field from the persisted Config so the auto-fix action remains disabled by default.

### Requirement 2: Binary Availability Detection Utility

**User Story:** As a developer, I want a reusable utility that checks whether a given binary exists on PATH, so that multiple features can detect tool availability consistently.

#### Acceptance Criteria

1. WHEN given a non-empty binary name string, THE Binary_Detector SHALL resolve whether the executable exists on the system PATH and return a boolean result (`true` if found, `false` if not).
2. WHEN the binary exists on PATH, THE Binary_Detector SHALL return `true`.
3. WHEN the binary does not exist on PATH, THE Binary_Detector SHALL return `false`.
4. THE Binary_Detector SHALL use platform-appropriate lookup commands (`command -v` on POSIX, `where` on Windows via `process.platform`) and SHALL return an asynchronous result (Promise).
5. IF the PATH lookup process encounters an unexpected error (spawn failure, signal termination, or non-zero exit code from the lookup command), THEN THE Binary_Detector SHALL return `false` rather than throwing.
6. IF the binary name argument is an empty string or contains only whitespace, THEN THE Binary_Detector SHALL return `false` without spawning a subprocess.
7. IF the PATH lookup subprocess does not complete within 5000 milliseconds, THEN THE Binary_Detector SHALL abort the subprocess and return `false`.

### Requirement 3: TaskList Disabled Auto-Fix Menu Item

**User Story:** As a user reviewing findings in the TaskList, I want the auto-fix menu item to appear visually disabled when auto-fix is not available, so that I understand why pressing `a` does not work.

#### Acceptance Criteria

1. WHEN no `autoFixTool` is configured in the AutoFixConfig, THE TaskList SHALL render the Auto-Fix menu item using chalk's `dim` style with the suffix text "(not configured)" appended after the hotkey indicator.
2. WHEN `autoFixTool` is configured but spawning the configured binary produces an `ENOENT` error during a pre-flight availability check at TaskList construction, THE TaskList SHALL render the Auto-Fix menu item using chalk's `dim` style with the suffix text "(binary not found)" appended after the hotkey indicator.
3. WHEN `autoFixTool` is configured and the pre-flight availability check confirms the binary is resolvable on PATH, THE TaskList SHALL render the Auto-Fix menu item in its normal undimmed style with no suffix text.
4. WHEN the user presses `a` while the Auto-Fix menu item is disabled due to no `autoFixTool` configuration, THE TaskList SHALL print a single-line message indicating that no auto-fix tool is configured and directing the user to run `coco init` to set one up, then re-render the current item's action menu without changing the item's status or advancing to a different item.
5. WHEN the user presses `a` while the Auto-Fix menu item is disabled due to the binary not being found on PATH, THE TaskList SHALL print a single-line message naming the missing binary (the value of `autoFixTool`) and suggesting the user install it, then re-render the current item's action menu without changing the item's status or advancing to a different item.
6. IF the pre-flight binary availability check fails with an error other than `ENOENT` (e.g. permission denied), THEN THE TaskList SHALL treat the binary as unavailable and render the menu item in the same dimmed style as criterion 2, with the suffix "(binary not found)".

### Requirement 4: Binary Check at TaskList Initialization

**User Story:** As a user, I want the binary availability check to happen once when the TaskList starts, so that the menu state is determined upfront without repeated shell lookups on every keypress.

#### Acceptance Criteria

1. WHEN the TaskList is constructed with an AutoFixConfig containing a non-empty `autoFixTool` value, THE TaskList SHALL invoke a PATH-lookup check (e.g. spawning `which <binary>` or equivalent non-interactive probe) for the configured `autoFixTool` binary exactly once, completing within 3 seconds.
2. THE TaskList SHALL store the binary availability result as a boolean instance property and use only that stored value when determining whether the auto-fix menu action is available, without invoking any additional shell lookups during the TaskList's lifetime.
3. WHEN no `autoFixTool` is configured (field is absent, empty string, or undefined), THE TaskList SHALL skip the binary detection step, store availability as `false`, and disable the auto-fix menu choice so that pressing the `a` shortcut displays a message indicating no auto-fix tool is configured and returns to the action menu.
4. IF the `autoFixTool` is configured but the PATH-lookup check fails to locate the binary (process exits non-zero or emits ENOENT), THEN THE TaskList SHALL store availability as `false` and disable the auto-fix menu choice, displaying a message indicating the configured binary was not found when the user presses `a`.
5. IF the PATH-lookup check fails due to a spawn error or times out beyond 3 seconds, THEN THE TaskList SHALL treat the binary as unavailable, store availability as `false`, and proceed with TaskList initialization without blocking or throwing.

### Requirement 5: Kiro Provider Adapter Registration

**User Story:** As a user, I want kiro to be available as an auto-fix provider option alongside codex, claude, and gemini, so that I can use my preferred tool.

#### Acceptance Criteria

1. THE AutoFix_Agent registry SHALL include a "kiro" key mapped to a `KiroAdapter` that implements the `BaseAdapter` interface.
2. WHEN "kiro" is configured as the `autoFixTool`, THE KiroAdapter SHALL spawn the `kiro` binary as a Child_Process with the `AutoFix_Prompt` passed as a command-line argument.
3. IF the `kiro` binary is not found on the system PATH when the KiroAdapter spawns the Child_Process, THEN THE KiroAdapter SHALL reject with an error message indicating that the "kiro" binary must be installed.
4. WHEN `autoFixToolOptions` contains key-value pairs, THE KiroAdapter SHALL append them as flags to the `kiro` invocation.
5. THE KiroAdapter SHALL inherit the current process environment variables when spawning the Child_Process, so that API keys and shell configuration are available to `kiro`.

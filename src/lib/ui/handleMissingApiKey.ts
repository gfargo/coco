import chalk from 'chalk'
import * as os from 'os'

import { getProviderKeySetup, getProviderLabel, PROVIDER_AUTH_DOCS_URL } from '../config/services/providerKeySetup'
import { getXdgConfigPath } from '../config/services/xdg'
import { Config } from '../config/types'
import { commandExit } from '../utils/commandExit'
import { Logger } from '../utils/logger'
import { FAIL, GLYPHS } from './glyphs'

function displayPath(file: string): string {
  const home = os.homedir()
  return file.startsWith(home) ? `~${file.slice(home.length)}` : file
}

/**
 * Print a structured "missing API key" message + exit non-zero.
 *
 * Replaces the old `No API Key found. 🗝️🚪` one-liner that used to live
 * inline in commit / changelog / recap / review handlers. Centralised
 * because:
 *
 *   1. The message names the env var the user actually needs to set
 *      (different per provider) — that was the single biggest gap in
 *      the prior message.
 *   2. It surfaces the configured provider + model so the user can tell
 *      which of their providers tripped the check (useful when running
 *      with dynamic model routing).
 *   3. It points at `coco init` and `coco doctor` as the recovery
 *      paths, mirroring the discoverability cue every other modern CLI
 *      uses for first-run config errors.
 *
 * Throws `CommandExitError(1)` via `commandExit` — callers do NOT need
 * to handle the return value.
 */
export function handleMissingApiKey(
  logger: Logger,
  config: Config,
  options: { command: string }
): never {
  const provider = config.service?.provider || 'unknown'
  const model = config.service?.model || 'unknown'
  const label = getProviderLabel(provider)
  const setup = getProviderKeySetup(provider)
  const bullet = (text: string) => `  ${chalk.dim(GLYPHS.bullet)} ${text}`

  const ways: string[] = [bullet(`Run ${chalk.cyan('coco init')} to pick a provider and save a key`)]
  if (setup.kind === 'env') {
    const names = setup.envVars.map((name) => chalk.cyan(name)).join(' or ')
    ways.push(bullet(`Export ${names} in your shell`))
  } else if (setup.kind === 'aws') {
    ways.push(bullet(`Bedrock uses the AWS credential chain: set ${chalk.cyan('AWS_PROFILE')} or ${chalk.cyan('AWS_ACCESS_KEY_ID')} / ${chalk.cyan('AWS_SECRET_ACCESS_KEY')}`))
  } else if (setup.kind === 'local') {
    ways.push(bullet(`${label} runs without a key: set ${chalk.cyan('service.authentication.type')} to ${chalk.cyan('"None"')} in your config`))
  }
  // Project files (`.coco.config.json`) deliberately ignore credentials, so
  // point at the user-level config sources that do accept a key.
  ways.push(bullet(`Add ${chalk.cyan('service.authentication')} to ${chalk.cyan(displayPath(getXdgConfigPath()))}, or ${chalk.cyan('serviceApiKey')} under ${chalk.cyan('[coco]')} in ${chalk.cyan('~/.gitconfig')}`))

  const lines = [
    `${FAIL()} ${chalk.bold('Missing API key')} for ${chalk.cyan(label)} (model: ${chalk.cyan(model)})`,
    '',
    'Fix it one of these ways:',
    ...ways,
    '',
    `${chalk.dim('Run')} ${chalk.cyan('coco doctor')} ${chalk.dim('to see which config sources are active.')}`,
    `${chalk.dim('Docs:')} ${PROVIDER_AUTH_DOCS_URL}`,
  ]

  for (const line of lines) {
    logger.error(line, {})
  }

  // Tag the exit message with the failing command so process supervisors
  // / CI logs can grep for it without parsing the full body.
  commandExit(1, `${options.command}: missing API key for ${label}`)
}

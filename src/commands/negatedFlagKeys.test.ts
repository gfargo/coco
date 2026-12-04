import { NEGATED_FLAG_KEYS } from '../lib/ui/negatedFlags'
import { options as agentOptions } from './agent/config'
import { options as amendOptions } from './amend/config'
import { options as blameOptions } from './blame/config'
import { options as changelogOptions } from './changelog/config'
import { options as commitOptions } from './commit/config'
import { options as doctorOptions } from './doctor/config'
import { options as hooksOptions } from './hooks/config'
import { options as initOptions } from './init/config'
import { options as issuesOptions } from './issues/config'
import { options as lintOptions } from './lint/config'
import { options as logOptions } from './log/config'
import { options as mcpOptions } from './mcp/config'
import { options as prCreateOptions } from './prCreate/config'
import { options as prsOptions } from './prs/config'
import { options as recapOptions } from './recap/config'
import { options as resolveOptions } from './resolve/config'
import { options as reviewOptions } from './review/config'
import { options as stackOptions } from './stack/config'
import { options as uiOptions } from './ui/config'
import { options as watchOptions } from './watch/config'
import { options as workspaceOptions } from './workspace/config'

/**
 * Every command option (or alias) named `noX` must be listed in
 * NEGATED_FLAG_KEYS, or its `--no-x` spelling fails as "Unknown argument: x".
 */
const ALL_OPTIONS: Record<string, Record<string, { alias?: string | readonly string[] }>> = {
  agent: agentOptions as unknown as Record<string, { alias?: string | readonly string[] }>,
  amend: amendOptions as unknown as Record<string, { alias?: string | readonly string[] }>,
  blame: blameOptions as unknown as Record<string, { alias?: string | readonly string[] }>,
  changelog: changelogOptions as unknown as Record<string, { alias?: string | readonly string[] }>,
  commit: commitOptions as unknown as Record<string, { alias?: string | readonly string[] }>,
  doctor: doctorOptions as unknown as Record<string, { alias?: string | readonly string[] }>,
  hooks: hooksOptions as unknown as Record<string, { alias?: string | readonly string[] }>,
  init: initOptions as unknown as Record<string, { alias?: string | readonly string[] }>,
  issues: issuesOptions as unknown as Record<string, { alias?: string | readonly string[] }>,
  lint: lintOptions as unknown as Record<string, { alias?: string | readonly string[] }>,
  log: logOptions as unknown as Record<string, { alias?: string | readonly string[] }>,
  mcp: mcpOptions as unknown as Record<string, { alias?: string | readonly string[] }>,
  prCreate: prCreateOptions as unknown as Record<string, { alias?: string | readonly string[] }>,
  prs: prsOptions as unknown as Record<string, { alias?: string | readonly string[] }>,
  recap: recapOptions as unknown as Record<string, { alias?: string | readonly string[] }>,
  resolve: resolveOptions as unknown as Record<string, { alias?: string | readonly string[] }>,
  review: reviewOptions as unknown as Record<string, { alias?: string | readonly string[] }>,
  stack: stackOptions as unknown as Record<string, { alias?: string | readonly string[] }>,
  ui: uiOptions as unknown as Record<string, { alias?: string | readonly string[] }>,
  watch: watchOptions as unknown as Record<string, { alias?: string | readonly string[] }>,
  workspace: workspaceOptions as unknown as Record<string, { alias?: string | readonly string[] }>,
}

describe('NEGATED_FLAG_KEYS', () => {
  it('covers every command option or alias that starts with "no"', () => {
    const found = new Set<string>()
    for (const options of Object.values(ALL_OPTIONS)) {
      for (const [key, option] of Object.entries(options)) {
        const aliases = option.alias === undefined ? [] : ([] as string[]).concat(option.alias)
        for (const name of [key, ...aliases]) {
          if (/^no[A-Z]/.test(name)) found.add(name)
        }
      }
    }
    expect([...found].sort()).toEqual([...NEGATED_FLAG_KEYS].sort())
  })
})

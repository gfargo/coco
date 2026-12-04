import { handleMissingApiKey } from './handleMissingApiKey'
import { Logger } from '../utils/logger'
import { Config } from '../config/types'

function run(provider: string): string {
  const lines: string[] = []
  const logger = { error: (line: string) => lines.push(line) } as unknown as Logger
  const config = { service: { provider, model: 'm' } } as unknown as Config
  expect(() => handleMissingApiKey(logger, config, { command: 'commit' })).toThrow()
  // eslint-disable-next-line no-control-regex
  return lines.join('\n').replace(/\u001b\[[0-9;]*m/g, '')
}

describe('handleMissingApiKey', () => {
  it('names the real env var for providers beyond the original four', () => {
    const text = run('groq')
    expect(text).toContain('GROQ_API_KEY')
    expect(text).not.toContain('PROVIDER_API_KEY')
  })

  it('does not point at the project file, which ignores credentials', () => {
    const text = run('openai')
    expect(text).not.toContain('.coco.config.json')
    expect(text).toContain('config.json')
    expect(text).toContain('serviceApiKey')
  })

  it('links the provider docs', () => {
    expect(run('anthropic')).toContain('wiki/Config-Overview#authentication')
  })

  it('tells local-provider users how to turn the key check off', () => {
    expect(run('ollama')).toContain('service.authentication.type to "None"')
  })

  it('tells bedrock users about the AWS credential chain', () => {
    expect(run('bedrock')).toContain('AWS credential chain')
  })
})

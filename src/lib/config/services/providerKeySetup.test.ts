import { getProviderKeySetup, getProviderLabel } from './providerKeySetup'

describe('getProviderKeySetup', () => {
  it.each([
    ['openai', ['OPENAI_API_KEY']],
    ['anthropic', ['ANTHROPIC_API_KEY']],
    ['gemini', ['GEMINI_API_KEY', 'GOOGLE_API_KEY']],
    ['groq', ['GROQ_API_KEY']],
    ['openrouter', ['OPENROUTER_API_KEY']],
    ['OpenAI', ['OPENAI_API_KEY']],
  ])('names the env vars the loader reads for %s', (provider, envVars) => {
    expect(getProviderKeySetup(provider)).toEqual({ kind: 'env', envVars })
  })

  it('never suggests the deprecated OPEN_AI_KEY alias', () => {
    const setup = getProviderKeySetup('openai')
    expect(setup.kind === 'env' && setup.envVars).not.toContain('OPEN_AI_KEY')
  })

  it.each(['ollama', 'lmstudio', 'vllm'])('treats %s as a local server', (provider) => {
    expect(getProviderKeySetup(provider)).toEqual({ kind: 'local' })
  })

  it('sends bedrock to the AWS credential chain', () => {
    expect(getProviderKeySetup('bedrock')).toEqual({ kind: 'aws' })
  })

  it('falls back to config for an unknown provider instead of inventing PROVIDER_API_KEY', () => {
    expect(getProviderKeySetup('mystery')).toEqual({ kind: 'config' })
  })
})

describe('getProviderLabel', () => {
  it('maps ids to display names and falls back to the id', () => {
    expect(getProviderLabel('xai')).toBe('xAI')
    expect(getProviderLabel('mystery')).toBe('mystery')
  })
})

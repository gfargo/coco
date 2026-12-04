import { LLMProvider } from '../../langchain/types'
import { PROVIDER_API_KEY_ENV_VARS } from './env'

/** Deprecated aliases still read for compatibility, but not suggested. */
const DEPRECATED_KEY_ENV_VARS = new Set(['OPEN_AI_KEY'])

/** Providers that normally run on a local server with no key. */
const LOCAL_PROVIDERS = new Set<string>(['ollama', 'lmstudio', 'vllm'])

/** Wiki section that lists every provider's key setup. */
export const PROVIDER_AUTH_DOCS_URL = 'https://github.com/gfargo/coco/wiki/Config-Overview#authentication'

/** Display names for the recovery copy; unlisted providers show their id. */
const PROVIDER_LABELS: Record<string, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  gemini: 'Gemini',
  mistral: 'Mistral',
  azure: 'Azure OpenAI',
  bedrock: 'Bedrock',
  deepseek: 'DeepSeek',
  groq: 'Groq',
  xai: 'xAI',
  together: 'Together',
  fireworks: 'Fireworks',
  openrouter: 'OpenRouter',
  ollama: 'Ollama',
  lmstudio: 'LM Studio',
  vllm: 'vLLM',
}

/** Display name for a provider id, falling back to the id itself. */
export function getProviderLabel(provider: string | undefined): string {
  return PROVIDER_LABELS[(provider || '').toLowerCase()] || provider || 'unknown'
}

export type ProviderKeySetup =
  /** Set one of these env vars (first is the preferred name). */
  | { kind: 'env'; envVars: string[] }
  /** Local server: usually no key; check the endpoint instead. */
  | { kind: 'local' }
  /** Bedrock: the AWS credential chain, not an API key. */
  | { kind: 'aws' }
  /** A provider coco has no env var for: config file only. */
  | { kind: 'config' }

/**
 * How a provider's credentials are supplied, derived from
 * `PROVIDER_API_KEY_ENV_VARS` so new providers stay in sync with what the
 * env loader actually reads.
 */
export function getProviderKeySetup(provider: LLMProvider | string | undefined): ProviderKeySetup {
  const name = (provider || '').toLowerCase()
  if (name === 'bedrock') return { kind: 'aws' }
  if (LOCAL_PROVIDERS.has(name)) return { kind: 'local' }
  const envVars = Object.entries(PROVIDER_API_KEY_ENV_VARS)
    .filter(([envVar, owner]) => owner === name && !DEPRECATED_KEY_ENV_VARS.has(envVar))
    .map(([envVar]) => envVar)
  return envVars.length > 0 ? { kind: 'env', envVars } : { kind: 'config' }
}

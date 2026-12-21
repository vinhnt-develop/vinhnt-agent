export interface ProviderDefinition {
  id: string;
  name: string;
  description: string;
  defaultBaseUrl: string;
  format: 'openai-chat' | 'custom';
  requiresApiKey: boolean;
  requiresBaseUrl: boolean;
  adapterType: string;
  modelsEndpoint: string;
  nativeModelsUrl?: string;
  nativeChatUrl?: string;
  authStyle?: 'bearer' | 'query' | 'header-x-goog' | 'header-x-api-key';
  /** OpenAI-specific request fields this provider rejects (causes HTTP 400). Stripped before POST. */
  stripParameters?: string[];
}

/** OpenAI-specific request fields that strict/local compatible upstreams
 *  (LM Studio, vLLM, Ollama-style, custom) commonly reject with HTTP 400.
 *  Stripped before POST so the provider only receives fields it understands. */
export const LOCAL_LLM_STRIP_PARAMETERS: string[] = [
  'parallel_tool_calls',
  'stream_options',
  'presence_penalty',
  'frequency_penalty',
  'logit_bias',
  'seed',
  'logprobs',
  'top_logprobs',
  'reasoning_effort',
  'prompt_cache_key',
  'prompt_cache_retention',
  'metadata',
  'store',
  'safety_identifier',
  'service_tier',
  'audio',
  'modalities',
  'prediction',
  'verbosity',
  'web_search_options',
  'n',
  'response_format',
];

export const PROVIDER_REGISTRY: ProviderDefinition[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    description: 'GPT-4o, GPT-4.1, o3, o4-mini',
    defaultBaseUrl: 'https://api.openai.com/v1',
    format: 'openai-chat',
    requiresApiKey: true,
    requiresBaseUrl: false,
    adapterType: 'openai',
    modelsEndpoint: '/models',
  },
  {
    id: 'google',
    name: 'Google',
    description: 'Gemini 2.5 Pro, Gemini 2.5 Flash',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    format: 'openai-chat',
    requiresApiKey: true,
    requiresBaseUrl: false,
    adapterType: 'openai',
    modelsEndpoint: '/v1beta/models',
    nativeModelsUrl: 'https://generativelanguage.googleapis.com/v1beta/models',
    nativeChatUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    authStyle: 'query',
    stripParameters: LOCAL_LLM_STRIP_PARAMETERS,
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    description: 'Claude 3.5 Sonnet, Claude 3 Haiku',
    defaultBaseUrl: 'https://api.anthropic.com',
    format: 'custom',
    requiresApiKey: true,
    requiresBaseUrl: false,
    adapterType: 'anthropic',
    modelsEndpoint: '/v1/models',
    nativeModelsUrl: 'https://api.anthropic.com/v1/models',
    nativeChatUrl: 'https://api.anthropic.com/v1/messages',
    authStyle: 'header-x-api-key',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    description: 'DeepSeek V3, R1',
    defaultBaseUrl: 'https://api.deepseek.com',
    format: 'openai-chat',
    requiresApiKey: true,
    requiresBaseUrl: false,
    adapterType: 'openai',
    modelsEndpoint: '/models',
    stripParameters: LOCAL_LLM_STRIP_PARAMETERS,
  },
  {
    id: 'groq',
    name: 'Groq',
    description: 'Ultra-fast inference',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    format: 'openai-chat',
    requiresApiKey: true,
    requiresBaseUrl: false,
    adapterType: 'openai',
    modelsEndpoint: '/models',
  },
  {
    id: 'together',
    name: 'Together AI',
    description: 'Open-source models at scale',
    defaultBaseUrl: 'https://api.together.xyz/v1',
    format: 'openai-chat',
    requiresApiKey: true,
    requiresBaseUrl: false,
    adapterType: 'openai',
    modelsEndpoint: '/models',
  },
  {
    id: 'fireworks',
    name: 'Fireworks AI',
    description: 'Fast inference on open models',
    defaultBaseUrl: 'https://api.fireworks.ai/inference/v1',
    format: 'openai-chat',
    requiresApiKey: true,
    requiresBaseUrl: false,
    adapterType: 'openai',
    modelsEndpoint: '/models',
  },
  {
    id: 'xai',
    name: 'xAI (Grok)',
    description: 'Grok models',
    defaultBaseUrl: 'https://api.x.ai/v1',
    format: 'openai-chat',
    requiresApiKey: true,
    requiresBaseUrl: false,
    adapterType: 'openai',
    modelsEndpoint: '/models',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    description: 'Access 200+ models',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    format: 'openai-chat',
    requiresApiKey: true,
    requiresBaseUrl: false,
    adapterType: 'openai',
    modelsEndpoint: '/models',
  },
  {
    id: 'lm-studio',
    name: 'LM Studio',
    description: 'Local model inference GUI',
    defaultBaseUrl: 'http://localhost:1234/v1',
    format: 'openai-chat',
    requiresApiKey: false,
    requiresBaseUrl: false,
    adapterType: 'openai',
    modelsEndpoint: '/models',
    stripParameters: LOCAL_LLM_STRIP_PARAMETERS,
  },
  {
    id: 'vllm',
    name: 'vLLM',
    description: 'High-throughput local inference',
    defaultBaseUrl: 'http://localhost:8000/v1',
    format: 'openai-chat',
    requiresApiKey: false,
    requiresBaseUrl: false,
    adapterType: 'openai',
    modelsEndpoint: '/models',
    stripParameters: LOCAL_LLM_STRIP_PARAMETERS,
  },
  {
    id: 'custom',
    name: 'Custom Provider',
    description: 'Any OpenAI-compatible endpoint',
    defaultBaseUrl: '',
    format: 'openai-chat',
    requiresApiKey: false,
    requiresBaseUrl: true,
    adapterType: 'openai',
    modelsEndpoint: '/models',
    stripParameters: LOCAL_LLM_STRIP_PARAMETERS,
  },
];

export function getProviderDefinition(id: string): ProviderDefinition | undefined {
  return PROVIDER_REGISTRY.find((p) => p.id === id);
}

import { Injectable, Logger, Inject } from '@nestjs/common';
import { DATABASE_CONNECTION, type DatabaseConnection } from '@/infrastructure/database';
import type {
  ModelProvider,
  ModelRequest,
  ModelResponse,
  ModelStreamEvent,
  ModelPricing,
  ModelCapabilities,
  ModelId,
} from '@vinhnt-sdk/schema';
import {
  OpenAICompatibleProvider,
  type OpenAICompatibleProviderOptions,
  type RetryOptions,
} from '@vinhnt-sdk/provider-openai-compatible';
import { GoogleModelProvider, type GoogleProviderOptions } from './google-provider';
import { getProviderDefinition } from '@/modules/provider-config/providers/provider-registry';
import { ProviderConfigService } from '@/modules/provider-config/services/provider-config.service';
import { SqliteRunEventStore } from '@/infrastructure/storage/sqlite-run-event-store';
import type { RunEvent, RunId, TraceId } from '@vinhnt-sdk/schema';

export interface ProviderConfig {
  provider: string;
  baseUrl: string;
  apiKey?: string;
  defaultModel?: string;
  defaultMaxTokens?: number;
  temperature?: number;
  contextLimit?: number;
  capabilities?: ModelCapabilities;
  headers?: Record<string, string>;
  timeoutMs?: number;
  retry?: RetryOptions;
  /** OpenAI-specific fields to strip before POST (provider-defined + config override). */
  stripParameters?: string[];
  authStyle?: 'bearer' | 'query' | 'header-x-goog' | 'header-x-api-key';
  nativeChatUrl?: string;
  pricing?: { input?: number; output?: number };
}

/** Full prompts/provider bodies are logged only when explicitly opted in. */
function captureRawWireBodies(): boolean {
  return process.env.LLM_LOG_WIRE_BODIES === '1' ||
    process.env.LLM_DEBUG_BODY === '1' || process.env.LLM_DEBUG_BODY === 'true';
}

function summarizeOpenAiWireBody(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object') return { bodyType: typeof body };
  const value = body as Record<string, unknown>;
  const messages = Array.isArray(value.messages) ? value.messages as Array<Record<string, unknown>> : [];
  const tools = Array.isArray(value.tools) ? value.tools : [];
  return {
    model: value.model,
    messageCount: messages.length,
    messageRoles: messages.map((message) => message.role),
    promptChars: messages.reduce((sum, message) => sum + (typeof message.content === 'string' ? message.content.length : 0), 0),
    toolCount: tools.length,
    maxTokens: value.max_tokens,
    maxCompletionTokens: value.max_completion_tokens,
    temperature: value.temperature,
    topP: value.top_p,
    toolChoice: value.tool_choice,
  };
}

function summarizeGoogleWireRequest(body: Record<string, unknown>): Record<string, unknown> {
  const contents = Array.isArray(body.contents) ? body.contents as Array<Record<string, unknown>> : [];
  const systemInstruction = body.systemInstruction as { parts?: Array<{ text?: unknown }> } | undefined;
  const tools = Array.isArray(body.tools) ? body.tools as Array<Record<string, unknown>> : [];
  const declarations = tools.flatMap((tool) => Array.isArray(tool.functionDeclarations)
    ? tool.functionDeclarations as Array<Record<string, unknown>>
    : []);
  const generationConfig = body.generationConfig as Record<string, unknown> | undefined;
  return {
    contentCount: contents.length,
    contentRoles: contents.map((content) => content.role),
    promptChars: contents.reduce((sum, content) => {
      const parts = Array.isArray(content.parts) ? content.parts as Array<Record<string, unknown>> : [];
      return sum + parts.reduce((partSum, part) => partSum + (typeof part.text === 'string' ? part.text.length : 0), 0);
    }, 0),
    systemInstructionChars: systemInstruction?.parts?.reduce(
      (sum, part) => sum + (typeof part.text === 'string' ? part.text.length : 0), 0,
    ),
    toolNames: declarations.map((tool) => tool.name),
    generationConfig,
    toolConfig: body.toolConfig,
  };
}

function summarizeGoogleWireResponse(response: unknown): Record<string, unknown> {
  if (!response || typeof response !== 'object') return { responseType: typeof response };
  const value = response as Record<string, unknown>;
  const candidates = Array.isArray(value.candidates) ? value.candidates as Array<Record<string, unknown>> : [];
  return {
    ...(typeof value.streaming === 'boolean' ? { streaming: value.streaming } : {}),
    ...(typeof value.chunkIndex === 'number' ? { chunkIndex: value.chunkIndex } : {}),
    candidateCount: candidates.length,
    finishReasons: candidates.map((candidate) => candidate.finishReason),
    finishMessageChars: candidates.map((candidate) => typeof candidate.finishMessage === 'string' ? candidate.finishMessage.length : 0),
    functionCallCount: candidates.reduce((sum, candidate) => {
      const content = candidate.content as { parts?: Array<Record<string, unknown>> } | undefined;
      return sum + (content?.parts ?? []).filter((part) => Boolean(part.functionCall)).length;
    }, 0),
    outputTextChars: candidates.reduce((sum, candidate) => {
      const content = candidate.content as { parts?: Array<Record<string, unknown>> } | undefined;
      return sum + (content?.parts ?? []).reduce((partSum, part) => partSum + (typeof part.text === 'string' ? part.text.length : 0), 0);
    }, 0),
    promptFeedback: value.promptFeedback,
    usageMetadata: value.usageMetadata,
  };
}

function summarizeOpenAiWireResponse(response: unknown): Record<string, unknown> {
  let value = response;
  if (response && typeof response === 'object' && typeof (response as { rawBody?: unknown }).rawBody === 'string') {
    try {
      value = JSON.parse((response as { rawBody: string }).rawBody) as unknown;
    } catch {
      return {
        contentType: (response as { contentType?: unknown }).contentType,
        responseChars: (response as { rawBody: string }).rawBody.length,
        parseableJson: false,
      };
    }
  }
  if (!value || typeof value !== 'object') return { responseType: typeof value };
  const body = value as Record<string, unknown>;
  const choices = Array.isArray(body.choices) ? body.choices as Array<Record<string, unknown>> : [];
  return {
    id: body.id,
    model: body.model,
    finishReasons: choices.map((choice) => choice.finish_reason ?? choice.finishReason),
    outputTextChars: choices.reduce((sum, choice) => {
      const message = (choice.message ?? choice.delta) as Record<string, unknown> | undefined;
      return sum + (typeof message?.content === 'string' ? message.content.length : 0);
    }, 0),
    toolCallCount: choices.reduce((sum, choice) => {
      const message = (choice.message ?? choice.delta) as Record<string, unknown> | undefined;
      return sum + (Array.isArray(message?.tool_calls) ? message.tool_calls.length : 0);
    }, 0),
    usage: body.usage,
    ...(body.error && typeof body.error === 'object'
      ? { error: { code: (body.error as Record<string, unknown>).code, type: (body.error as Record<string, unknown>).type } }
      : {}),
    ...(typeof body.rawBody === 'string' ? { contentType: (response as { contentType?: unknown }).contentType } : {}),
  };
}

function redactWireData(value: unknown, key = ''): unknown {
  if (/^(authorization|proxy-authorization|api[-_]?key|access[-_]?token|refresh[-_]?token|secret|password)$/i.test(key)) {
    return '[REDACTED]';
  }
  if (typeof value === 'string') {
    return value
      .replace(/\bBearer\s+[A-Za-z0-9._~-]+/gi, 'Bearer [REDACTED]')
      .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[REDACTED_API_KEY]')
      .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, '[REDACTED_API_KEY]');
  }
  if (Array.isArray(value)) return value.map((item) => redactWireData(item));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .map(([childKey, child]) => [childKey, redactWireData(child, childKey)]));
  }
  return value;
}

interface CacheEntry {
  provider: ModelProvider;
  configHash: string;
  expiresAt: number;
}

const CACHE_TTL_MS = 5 * 60 * 1000;

@Injectable()
export class ProviderFactory {
  private readonly logger = new Logger(ProviderFactory.name);
  private cache = new Map<string, CacheEntry>();
  private readonly modelCache = new Map<string, { models: readonly DiscoveredModel[]; expiresAt: number }>();
  private readonly MODEL_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
  private readonly wireStartedAt = new Map<string, number>();
  private readonly wireAttemptCounts = new Map<string, number>();

  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: DatabaseConnection,
    private readonly providerConfigService: ProviderConfigService,
    private readonly runEventStore: SqliteRunEventStore,
  ) {}

  private persistWireEvent(
    type: 'llm.wire.request' | 'llm.wire.response',
    provider: string,
    model: string,
    url: string,
    data: Record<string, unknown>,
    callMetadata?: { attemptId?: string; phase?: string; runId?: string },
  ): void {
    if (!callMetadata?.runId || !callMetadata.attemptId) return;
    const key = callMetadata.attemptId;
    const now = Date.now();
    const safeUrl = url.replace(/([?&](?:key|api_key|token|access_token)=)[^&]*/gi, '$1[REDACTED]');
    let wireAttempt = this.wireAttemptCounts.get(key) ?? 0;
    let durationMs: number | undefined;
    if (type === 'llm.wire.request') {
      wireAttempt += 1;
      this.wireAttemptCounts.set(key, wireAttempt);
      this.wireStartedAt.set(key, now);
      if (this.wireAttemptCounts.size > 512) {
        const oldestAttemptId = this.wireAttemptCounts.keys().next().value as string | undefined;
        if (oldestAttemptId) {
          this.wireAttemptCounts.delete(oldestAttemptId);
          this.wireStartedAt.delete(oldestAttemptId);
        }
      }
    } else {
      durationMs = this.wireStartedAt.has(key) ? now - this.wireStartedAt.get(key)! : undefined;
    }
    const event: RunEvent = {
      id: crypto.randomUUID(),
      runId: callMetadata.runId as RunId,
      type,
      sequence: 0,
      traceId: '' as TraceId,
      occurredAt: new Date(now).toISOString(),
      data: {
        attemptId: callMetadata.attemptId,
        phase: callMetadata.phase,
        provider,
        model,
        wireAttempt,
        url: safeUrl,
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(redactWireData(data) as Record<string, unknown>),
      },
    } as unknown as RunEvent;
    // Wire events participate in the same durable cursor as SDK run events.
    // appendWithSequence allocates the next per-run sequence rather than
    // persisting this event's placeholder sequence: 0.
    void this.runEventStore.appendWithSequence(event).catch((error: unknown) => {
      this.logger.warn(`Failed to persist provider wire diagnostic: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  /**
   * Get provider config from local SQLite database.
   * API keys are encrypted at rest, decrypted by ProviderConfigService.
   */
  async getProviderConfigFromDB(providerName?: string): Promise<ProviderConfig | null> {
    try {
      let config: any;
      if (providerName) {
        const configs = await this.providerConfigService.findByProvider(providerName);
        config = configs[0];
      } else {
        config = await this.providerConfigService.findDefault();
        if (!config) {
          const enabled = await this.providerConfigService.findEnabled();
          config = enabled[0];
        }
      }
      if (!config) return null;
      return {
        provider: config.provider,
        baseUrl: config.baseUrl || '',
        apiKey: config.apiKey || '',
        defaultModel: (config.defaultModel ?? (config.configs?.defaultModel as string | undefined)) || undefined,
        contextLimit: (config.contextLimit ?? (config.configs?.contextLimit as number | undefined)) || undefined,
        capabilities: config.capabilities ?? undefined,
        headers: config.headers ?? undefined,
        timeoutMs: config.timeoutMs ?? undefined,
        retry: config.retry ?? undefined,
        authStyle: config.authStyle ?? undefined,
        nativeChatUrl: config.nativeChatUrl ?? undefined,
        pricing: config.pricing || undefined,
      };
    } catch (error) {
      this.logger.warn('Failed to get provider config from DB', error);
      return null;
    }
  }

  /**
   * Get a ModelProvider for the given provider name.
   * Resolution: database config > fallback error
   */
  async getModelProvider(providerName?: string, modelId?: string): Promise<ModelProvider> {
    const config = await this.getProviderConfigFromDB(providerName);
    if (!config) {
      throw new Error(`No provider config found. Configure a provider first.`);
    }

    // The composer's model choice MUST win over the provider's saved default
    // (and over model discovery). Previously it was dropped here, so the run
    // recorded `gemini-2.5-flash-lite` while the wire request went to the
    // first discovered model (`gemini-2.5-flash-preview-tts`).
    const requestedConfig: ProviderConfig =
      modelId && modelId.length > 0 ? { ...config, defaultModel: modelId } : config;

    const cacheKey = this.buildCacheKey(requestedConfig);
    const cached = this.cache.get(cacheKey);

    if (cached && Date.now() < cached.expiresAt) {
      return cached.provider;
    }

    let resolvedConfig = requestedConfig;
    let discovered: readonly DiscoveredModel[] | undefined;
    if (!resolvedConfig.defaultModel) {
      const models = await this.discoverModels(resolvedConfig);
      discovered = models;
      if (models.length > 0) {
        resolvedConfig = { ...resolvedConfig, defaultModel: models[0].id };
        this.logger.debug(`Auto-selected default model: ${models[0].id}`);
      } else {
        // Do NOT fall back to the provider name as the model ID — most
        // upstreams reject an unknown model with HTTP 400. Fail fast with an
        // actionable message instead of surfacing a raw upstream 400.
        throw new Error(
          `No default model configured for provider "${config.provider}" (baseUrl=${config.baseUrl}) and model discovery returned no models. Set defaultModel in Settings → Providers.`,
        );
      }
    }

    // Fill the context window from the model catalog when the caller did not
    // set it: the SDK otherwise assumes 128k even for a 1M-context model.
    if (resolvedConfig.contextLimit === undefined) {
      try {
        const catalog = discovered ?? (await this.discoverModels(resolvedConfig));
        discovered = catalog;
        const match = catalog.find((m) => m.id === resolvedConfig.defaultModel);
        if (match?.contextWindow) {
          resolvedConfig = { ...resolvedConfig, contextLimit: match.contextWindow };
        }
      } catch {
        // Catalog unavailable: keep the SDK default.
      }
    }

    const provider = this.buildProvider(resolvedConfig);
    this.cache.set(cacheKey, {
      provider,
      configHash: cacheKey,
      expiresAt: Date.now() + CACHE_TTL_MS,
    });

    this.logger.debug(`Created provider: ${config.provider}/${config.baseUrl}`);
    return provider;
  }

  /**
   * Build a provider from explicit config (no caching).
   */
  buildProvider(config: ProviderConfig): ModelProvider {
    const definition = getProviderDefinition(config.provider);
    const resolvedAuthStyle = config.authStyle ?? definition?.authStyle ?? 'bearer';
    // P0.6: single retry owner. Every chat completion runs under the kernel
    // CircuitBreaker (Settings → Resilience, settings-driven) — provider-internal
    // fetchWithRetry nested inside breaker attempts multiplied HTTP calls
    // ((3+1)×(3+1) = 16 worst case for a dead model). Default 0 = breaker owns
    // retry; set LLM_PROVIDER_MAX_RETRIES > 0 to restore provider-level retries
    // (e.g. if the breaker is bypassed).
    const innerRetriesRaw = Number(process.env.LLM_PROVIDER_MAX_RETRIES ?? '0');
    const innerRetries =
      Number.isFinite(innerRetriesRaw) && innerRetriesRaw > 0 ? Math.floor(innerRetriesRaw) : 0;
    // Merge provider-definition stripParameters with any config-level
    // override so strict/local-compatible upstreams (LM Studio, vLLM,
    // custom, DeepSeek, Google, …) never receive OpenAI-only fields they
    // reject with HTTP 400.
    const stripParameters = new Set([
      ...(definition?.stripParameters ?? []),
      ...(config.stripParameters ?? []),
    ]);
    const opts: OpenAICompatibleProviderOptions = {
      baseUrl: config.baseUrl,
      apiKey: config.apiKey || '',
      defaultModel: config.defaultModel || config.provider,
      providerName: config.provider,
      timeoutMs: config.timeoutMs ?? 120_000,
      retry: config.retry ?? { maxRetries: innerRetries, baseBackoffMs: 1000, maxBackoffMs: 30_000 },
      ...(config.contextLimit ? { contextLimit: config.contextLimit } : {}),
      ...(config.capabilities ? { capabilities: config.capabilities } : {}),
      ...(config.headers ? { headers: config.headers } : {}),
      authStyle: resolvedAuthStyle,
      ...(config.nativeChatUrl ? { nativeChatUrl: config.nativeChatUrl } : {}),
      ...(stripParameters.size > 0 ? { stripParameters } : {}),
      // Request summaries omit prompt content by default. Full bodies may
      // contain user data and are available only with an explicit env opt-in.
      onWireRequest: (url: string, body: unknown, callMetadata) => {
        try {
          const captureBody = captureRawWireBodies();
          const summary = summarizeOpenAiWireBody(body);
          const detail = JSON.stringify(captureBody ? body : summary);
          this.logger.debug(
            `[llm.wire] provider=${config.provider} model=${config.defaultModel || config.provider} POST ${url} ${detail}`,
          );
          this.persistWireEvent(
            'llm.wire.request', config.provider, config.defaultModel || config.provider, url,
            { body: captureBody ? body : summary, bodyMode: captureBody ? 'full' : 'summary' }, callMetadata,
          );
        } catch {
          /* ignore */
        }
      },
      onWireResponse: (url, status, body, callMetadata) => {
        const captureBody = captureRawWireBodies();
        this.persistWireEvent(
          'llm.wire.response', config.provider, config.defaultModel || config.provider, url,
          { status, body: captureBody ? body : summarizeOpenAiWireResponse(body), bodyMode: captureBody ? 'full' : 'summary' },
          callMetadata,
        );
      },
    };

    const pricing: ModelPricing | undefined =
      config.pricing?.input !== undefined && config.pricing?.output !== undefined
        ? { input: config.pricing.input, output: config.pricing.output }
        : undefined;

    if (config.provider === 'google') {
      return new GoogleModelProvider({
        apiKey: config.apiKey || '',
        defaultModel: config.defaultModel || config.provider,
        baseUrl: config.baseUrl || 'https://generativelanguage.googleapis.com/v1beta',
        contextLimit: config.contextLimit,
        capabilities: config.capabilities,
        pricing,
        timeoutMs: config.timeoutMs ?? 120_000,
        retry: config.retry ?? { maxRetries: innerRetries, baseBackoffMs: 1000, maxBackoffMs: 30_000 },
        headers: config.headers,
        fetchImpl: undefined,
        onWireRequest: (url, body, callMetadata) => {
          try {
            const captureBody = captureRawWireBodies();
            const summary = summarizeGoogleWireRequest(body);
            const detail = JSON.stringify(captureBody ? body : summary);
            this.logger.debug(`[llm.wire] provider=google model=${config.defaultModel || config.provider} attempt=${callMetadata?.attemptId ?? 'untracked'} phase=${callMetadata?.phase ?? 'unknown'} POST ${url} ${detail}`);
            this.persistWireEvent(
              'llm.wire.request', 'google', config.defaultModel || config.provider, url,
              { body: captureBody ? body : summary, bodyMode: captureBody ? 'full' : 'summary' }, callMetadata,
            );
          } catch { /* diagnostics must not fail model calls */ }
        },
        onWireResponse: (url, status, response, callMetadata) => {
          try {
            const captureBody = captureRawWireBodies();
            const summary = summarizeGoogleWireResponse(response);
            const detail = JSON.stringify(captureBody ? response : summary);
            this.logger.debug(`[llm.wire.response] provider=google model=${config.defaultModel || config.provider} attempt=${callMetadata?.attemptId ?? 'untracked'} phase=${callMetadata?.phase ?? 'unknown'} status=${status} ${url} ${detail}`);
            this.persistWireEvent(
              'llm.wire.response', 'google', config.defaultModel || config.provider, url,
              { status, body: captureBody ? response : summary, bodyMode: captureBody ? 'full' : 'summary' },
              callMetadata,
            );
          } catch { /* diagnostics must not fail model calls */ }
        },
      });
    }

    const inner = new OpenAICompatibleProvider(opts);

    return new ProviderAdapter(inner, config.provider, pricing);
  }

  /**
   * Discover models from a provider's API.
   */
  async discoverModels(config: ProviderConfig): Promise<readonly DiscoveredModel[]> {
    const cacheKey = `${config.provider}|${config.baseUrl}`;
    const cached = this.modelCache.get(cacheKey);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.models;
    }

    try {
      const { models, error } = await this.providerConfigService.fetchModels(
        config.provider,
        config.baseUrl,
        config.apiKey,
        config.authStyle,
      );

      if (error) {
        this.logger.warn(`Model discovery failed for ${config.provider}: ${error}`);
        return [];
      }

      this.modelCache.set(cacheKey, {
        models,
        expiresAt: Date.now() + this.MODEL_CACHE_TTL_MS,
      });

      return models;
    } catch (error) {
      this.logger.warn(`Model discovery error: ${error}`);
      return [];
    }
  }

  private buildCacheKey(config: ProviderConfig): string {
    // defaultModel is part of the identity: without it the first provider built
    // for a provider name is reused for every model (stale model on the wire).
    return `${config.provider}|${config.baseUrl}|${config.defaultModel ?? ''}|${config.apiKey || ''}`;
  }
}

export interface DiscoveredModel {
  id: string;
  name?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
}

class ProviderAdapter implements ModelProvider {
  readonly provider: string;
  readonly model: ModelId;
  readonly contextLimit: number | undefined;
  readonly pricing: ModelPricing | undefined;
  readonly capabilities: ModelCapabilities;

  constructor(
    protected readonly inner: OpenAICompatibleProvider,
    providerName: string,
    pricing?: ModelPricing,
  ) {
    this.provider = providerName;
    this.model = inner.model as ModelId;
    this.contextLimit = inner.contextLimit;
    this.pricing = pricing || inner.pricing;
    this.capabilities = inner.capabilities;
  }

  async generate(
    request: ModelRequest,
    signal?: AbortSignal,
  ): Promise<ModelResponse> {
    const res = await this.inner.generate(request, signal);
    return { ...res, provider: this.provider };
  }

  async *stream(
    request: ModelRequest,
    signal?: AbortSignal,
  ): AsyncIterable<ModelStreamEvent> {
    yield* this.inner.stream(request, signal);
  }

  countTokens?(text: string): number;
}

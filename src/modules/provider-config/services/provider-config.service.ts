import { Injectable, NotFoundException } from '@nestjs/common';
import { ProviderConfigRepository } from '../repositories/provider-config.repository';
import { getProviderDefinition, type ProviderDefinition } from '../providers/provider-registry';
import type { PricingDto } from '../dto/provider-config.dto';
import type { ModelCapabilities } from '@vinhnt-sdk/schema';

export interface DiscoveredModel {
  id: string;
  name?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  capabilities?: {
    thinking?: boolean;
    streaming?: boolean;
  };
}

@Injectable()
export class ProviderConfigService {
  constructor(private readonly repository: ProviderConfigRepository) {}

  private extractUpstreamError(response: Response): Promise<string | null> {
    return (async () => {
      try {
        const body: unknown = await response.json();
        const err = (body as { error?: unknown })?.error;
        const detail =
          typeof err === 'string'
            ? err
            : typeof (err as { message?: unknown })?.message === 'string'
              ? (err as { message: string }).message
              : (body as { message?: unknown })?.message;
        return typeof detail === 'string' && detail.length > 0 ? detail.slice(0, 300) : null;
      } catch {
        return null;
      }
    })();
  }

  private parseModels(provider: string, data: any, definition?: ProviderDefinition): DiscoveredModel[] {
    const isGoogle = definition?.id === 'google';
    if (isGoogle) {
      const models = data.models || [];
      return models
        .filter((m: any) => m?.name)
        .map((m: any) => ({
          id: m.name.replace('models/', ''),
          name: m.displayName || m.name,
          contextWindow: m.inputTokenLimit,
          maxOutputTokens: m.outputTokenLimit,
          capabilities: {
            thinking: m.thinking ?? false,
            streaming: true,
          },
        }));
    }

    const models = data.data || data.models || [];
    return models.map((m: any) => ({
      id: m.id,
      name: m.name || m.id,
      contextWindow: m.context_window || m.context_length,
      maxOutputTokens: m.max_output_tokens || m.max_tokens,
    }));
  }

  async fetchModels(
    provider: string,
    baseUrl?: string,
    apiKey?: string,
    authStyle?: 'bearer' | 'query' | 'header-x-goog' | 'header-x-api-key',
  ): Promise<{ models: DiscoveredModel[]; error?: string }> {
    const definition = getProviderDefinition(provider);
    if (!definition) {
      return { models: [], error: 'Unknown provider.' };
    }

    const resolvedAuthStyle = authStyle ?? definition.authStyle ?? 'bearer';
    const url = baseUrl || definition.defaultBaseUrl;
    const modelsUrl = definition.nativeModelsUrl || `${url}${definition.modelsEndpoint}`;

    if (definition.requiresApiKey && !apiKey) {
      return {
        models: [],
        error: `Missing API key for provider ${definition.name}: add it in Settings -> Providers.`,
      };
    }

    const headers: Record<string, string> = {};
    if (apiKey) {
      if (resolvedAuthStyle === 'bearer') {
        headers['Authorization'] = `Bearer ${apiKey}`;
      } else if (resolvedAuthStyle === 'header-x-goog') {
        headers['x-goog-api-key'] = apiKey;
      } else if (resolvedAuthStyle === 'header-x-api-key') {
        headers['x-api-key'] = apiKey;
      }
      // 'query' sends the key in the URL, no header
    }

    const fetchUrl = resolvedAuthStyle === 'query' && apiKey ? `${modelsUrl}?key=${apiKey}` : modelsUrl;

    try {
      const response = await fetch(fetchUrl, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        const detail = await this.extractUpstreamError(response);
        return {
          models: [],
          error: `Failed to fetch models: ${response.status}${detail ? ` — ${detail}` : ''}`,
        };
      }

      const data = await response.json();
      const models = this.parseModels(provider, data, definition);
      return { models };
    } catch (error) {
      return { models: [], error: `Failed to fetch models: ${error}` };
    }
  }

  async findAll() {
    return this.repository.findAll();
  }

  async findEnabled() {
    return this.repository.findEnabled();
  }

  async findDefault() {
    return this.repository.findDefault();
  }

  async findByProvider(provider: string) {
    return this.repository.findByProvider(provider);
  }

  async findSingleByProvider(provider: string) {
    return this.repository.findSingleByProvider(provider);
  }

  async findById(id: string) {
    const config = await this.repository.findById(id);
    if (!config) {
      throw new NotFoundException('Provider config not found');
    }
    return config;
  }

  async create(data: {
    provider: string;
    name: string;
    apiKey?: string;
    baseUrl?: string;
    defaultModel?: string;
    contextLimit?: number;
    capabilities?: ModelCapabilities;
    headers?: Record<string, string>;
    timeout?: number;
    retry?: number;
    authStyle?: 'bearer' | 'query' | 'header-x-goog' | 'header-x-api-key';
    nativeChatUrl?: string;
    configs?: Record<string, unknown>;
    pricing?: PricingDto;
    isDefault?: boolean;
  }) {
    return this.repository.create({
      ...data,
      timeoutMs: data.timeout !== undefined ? data.timeout * 1000 : undefined,
      retry: data.retry,
      pricing: data.pricing ? { ...data.pricing } : undefined,
    });
  }

  async upsertByProvider(data: {
    provider: string;
    name: string;
    apiKey?: string;
    baseUrl?: string;
    defaultModel?: string;
    contextLimit?: number;
    capabilities?: ModelCapabilities;
    headers?: Record<string, string>;
    timeout?: number;
    retry?: number;
    authStyle?: 'bearer' | 'query' | 'header-x-goog' | 'header-x-api-key';
    nativeChatUrl?: string;
    configs?: Record<string, unknown>;
    pricing?: PricingDto;
    isActive?: boolean;
  }) {
    return this.repository.upsertByProvider({
      ...data,
      timeoutMs: data.timeout !== undefined ? data.timeout * 1000 : undefined,
      retry: data.retry,
      pricing: data.pricing ? { ...data.pricing } : undefined,
    });
  }

  async update(id: string, data: {
    name?: string;
    apiKey?: string;
    baseUrl?: string;
    defaultModel?: string;
    contextLimit?: number;
    capabilities?: ModelCapabilities;
    headers?: Record<string, string>;
    timeout?: number;
    retry?: number;
    authStyle?: 'bearer' | 'query' | 'header-x-goog' | 'header-x-api-key';
    nativeChatUrl?: string;
    configs?: Record<string, unknown>;
    pricing?: PricingDto;
    isActive?: boolean;
    isDefault?: boolean;
  }) {
    await this.findById(id);
    return this.repository.update(id, {
      ...data,
      timeoutMs: data.timeout !== undefined ? data.timeout * 1000 : undefined,
      retry: data.retry,
      pricing: data.pricing ? { ...data.pricing } : undefined,
    });
  }

  async softDelete(id: string) {
    await this.findById(id);
    await this.repository.softDelete(id);
  }
}

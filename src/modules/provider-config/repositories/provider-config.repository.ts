import { Inject, Injectable } from '@nestjs/common';
import { v4 as uuid } from 'uuid';
import {
  JsonConfigStore,
  resolveApiKeyRef,
  type ProviderJsonConfig,
} from '@/infrastructure/config/json-config-store';
import { PROVIDERS_CONFIG } from '@/infrastructure/config/config.module';
import type { ModelCapabilities } from '@vinhnt-sdk/schema';
import type { RetryOptions } from '@vinhnt-sdk/provider-openai-compatible';

export type ProviderConfigWithApiKey = ProviderJsonConfig & {
  hasApiKey: boolean;
  /** Raw stored value (e.g. `env:GOOGLE_API_KEY`) before resolution — for error messages only. */
  apiKeyRef: string | null;
};

function enrichHasApiKey(config: ProviderJsonConfig): ProviderConfigWithApiKey {
  const apiKey = resolveApiKeyRef(config.apiKey);
  return {
    ...config,
    apiKeyRef: config.apiKey ?? null,
    apiKey,
    hasApiKey: !!apiKey && apiKey.length > 0,
  };
}

@Injectable()
export class ProviderConfigRepository {
  constructor(
    @Inject(PROVIDERS_CONFIG) private readonly configStore: JsonConfigStore<ProviderJsonConfig>,
  ) {}

  async findById(id: string): Promise<ProviderConfigWithApiKey | null> {
    const config = this.configStore.findById(id);
    return config ? enrichHasApiKey(config) : null;
  }

  async findAll(): Promise<ProviderConfigWithApiKey[]> {
    return this.configStore.findAll().map(enrichHasApiKey);
  }

  async findEnabled(): Promise<ProviderConfigWithApiKey[]> {
    return this.configStore.findAll().filter((c) => c.isActive).map(enrichHasApiKey);
  }

  async findDefault(): Promise<ProviderConfigWithApiKey | null> {
    const config = this.configStore.findAll().find((c) => c.isDefault && c.isActive) || null;
    return config ? enrichHasApiKey(config) : null;
  }

  async findByProvider(provider: string): Promise<ProviderConfigWithApiKey[]> {
    return this.configStore.findAll().filter((c) => c.provider === provider).map(enrichHasApiKey);
  }

  async findSingleByProvider(provider: string): Promise<ProviderConfigWithApiKey | null> {
    const config = this.configStore.findAll().find((c) => c.provider === provider) || null;
    return config ? enrichHasApiKey(config) : null;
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
    timeoutMs?: number;
    retry?: number;
    authStyle?: 'bearer' | 'query' | 'header-x-goog' | 'header-x-api-key';
    nativeChatUrl?: string;
    configs?: Record<string, unknown>;
    pricing?: Record<string, unknown>;
    isDefault?: boolean;
  }) {
    const id = uuid();
    const now = new Date().toISOString();

    if (data.isDefault) {
      const all = this.configStore.findAll();
      for (const c of all) {
        if (c.isDefault) this.configStore.update(c.id, { isDefault: false });
      }
    }

    const retryOptions: RetryOptions | null =
      data.retry !== undefined ? { maxRetries: data.retry, baseBackoffMs: 1000, maxBackoffMs: 30000 } : null;

    const config: ProviderJsonConfig = {
      id,
      provider: data.provider,
      name: data.name,
      apiKey: data.apiKey ?? null,
      baseUrl: data.baseUrl ?? null,
      defaultModel: data.defaultModel ?? null,
      contextLimit: data.contextLimit ?? null,
      capabilities: data.capabilities ?? null,
      headers: data.headers ?? null,
      timeoutMs: data.timeoutMs ?? null,
      retry: retryOptions,
      authStyle: data.authStyle ?? null,
      nativeChatUrl: data.nativeChatUrl ?? null,
      configs: data.configs ?? {},
      pricing: data.pricing ?? {},
      isActive: true,
      isDefault: data.isDefault ?? false,
      createdAt: now,
      updatedAt: now,
    };

    this.configStore.create(config);
    return this.findById(id);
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
    timeoutMs?: number;
    retry?: number;
    authStyle?: 'bearer' | 'query' | 'header-x-goog' | 'header-x-api-key';
    nativeChatUrl?: string;
    configs?: Record<string, unknown>;
    pricing?: Record<string, unknown>;
    isActive?: boolean;
  }) {
    const existing = await this.findSingleByProvider(data.provider);
    if (existing) {
      return this.update(existing.id, {
        name: data.name,
        apiKey: data.apiKey,
        baseUrl: data.baseUrl,
        defaultModel: data.defaultModel,
        contextLimit: data.contextLimit,
        capabilities: data.capabilities,
        headers: data.headers,
        timeoutMs: data.timeoutMs,
        retry: data.retry,
        authStyle: data.authStyle,
        nativeChatUrl: data.nativeChatUrl,
        configs: data.configs,
        pricing: data.pricing,
        isActive: data.isActive,
      });
    }
    return this.create({
      provider: data.provider,
      name: data.name,
      apiKey: data.apiKey,
      baseUrl: data.baseUrl,
      defaultModel: data.defaultModel,
      contextLimit: data.contextLimit,
      capabilities: data.capabilities,
      headers: data.headers,
      timeoutMs: data.timeoutMs,
      retry: data.retry,
      authStyle: data.authStyle,
      nativeChatUrl: data.nativeChatUrl,
      configs: data.configs,
      pricing: data.pricing,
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
    timeoutMs?: number;
    retry?: number;
    authStyle?: 'bearer' | 'query' | 'header-x-goog' | 'header-x-api-key';
    nativeChatUrl?: string;
    configs?: Record<string, unknown>;
    pricing?: Record<string, unknown>;
    isActive?: boolean;
    isDefault?: boolean;
  }) {
    const now = new Date().toISOString();
    const updateData: Partial<ProviderJsonConfig> = { updatedAt: now };

    if (data.name !== undefined) updateData.name = data.name;
    if (data.apiKey !== undefined) updateData.apiKey = data.apiKey;
    if (data.baseUrl !== undefined) updateData.baseUrl = data.baseUrl;
    if (data.defaultModel !== undefined) updateData.defaultModel = data.defaultModel;
    if (data.contextLimit !== undefined) updateData.contextLimit = data.contextLimit;
    if (data.capabilities !== undefined) updateData.capabilities = data.capabilities;
    if (data.headers !== undefined) updateData.headers = data.headers;
    if (data.timeoutMs !== undefined) updateData.timeoutMs = data.timeoutMs;
    if (data.retry !== undefined) {
      updateData.retry = { maxRetries: data.retry, baseBackoffMs: 1000, maxBackoffMs: 30000 };
    }
    if (data.authStyle !== undefined) updateData.authStyle = data.authStyle;
    if (data.nativeChatUrl !== undefined) updateData.nativeChatUrl = data.nativeChatUrl;
    if (data.configs !== undefined) updateData.configs = data.configs;
    if (data.pricing !== undefined) updateData.pricing = data.pricing;
    if (data.isActive !== undefined) updateData.isActive = data.isActive;

    if (data.isDefault !== undefined) {
      updateData.isDefault = data.isDefault;
      if (data.isDefault) {
        const all = this.configStore.findAll();
        for (const c of all) {
          if (c.isDefault && c.id !== id) this.configStore.update(c.id, { isDefault: false });
        }
      }
    }

    this.configStore.update(id, updateData);
    return this.findById(id);
  }

  async softDelete(id: string) {
    this.configStore.delete(id);
  }
}

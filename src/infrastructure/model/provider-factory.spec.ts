import { Test, TestingModule } from '@nestjs/testing';
import { Logger } from '@nestjs/common';
import { ProviderFactory, type ProviderConfig } from './provider-factory';
import { SqliteRunEventStore } from '@/infrastructure/storage/sqlite-run-event-store';
import type { ModelRequest } from '@vinhnt-sdk/schema';
import { DATABASE_CONNECTION } from '@/infrastructure/database/database-connection';
import { ProviderConfigService } from '@/modules/provider-config/services/provider-config.service';

jest.mock('@vinhnt-sdk/provider-openai-compatible', () => ({
  OpenAICompatibleProvider: jest.fn().mockImplementation(() => ({
    provider: 'test',
    model: 'test-model',
    contextLimit: undefined,
    pricing: undefined,
    capabilities: { streaming: true, toolCalling: true },
    generate: jest.fn(),
    stream: jest.fn(),
  })),
}));

describe('ProviderFactory', () => {
  let factory: ProviderFactory;
  let appendWithSequence: jest.Mock;

  beforeEach(async () => {
    appendWithSequence = jest.fn().mockResolvedValue(0);
    const mockDb = {
      select: jest.fn().mockReturnThis(),
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      get: jest.fn().mockReturnValue(null),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProviderFactory,
        { provide: DATABASE_CONNECTION, useValue: mockDb },
        { provide: SqliteRunEventStore, useValue: { append: jest.fn().mockResolvedValue(undefined), appendWithSequence } },
        {
          provide: ProviderConfigService,
          useValue: {
            findByProvider: jest.fn().mockResolvedValue([]),
            findDefault: jest.fn().mockResolvedValue(null),
            findEnabled: jest.fn().mockResolvedValue([]),
          },
        },
      ],
    }).compile();

    factory = module.get<ProviderFactory>(ProviderFactory);
  });

  it('should be defined', () => {
    expect(factory).toBeDefined();
  });

  describe('buildProvider', () => {
    it('should create a provider from config', () => {
      const config: ProviderConfig = {
        provider: 'test-provider',
        baseUrl: 'https://api.test.com/v1',
        apiKey: 'sk-test',
        defaultModel: 'test-model',
      };

      const provider = factory.buildProvider(config);
      expect(provider).toBeDefined();
      expect(provider.provider).toBe('test-provider');
    });

    it('logs safe Google wire summaries by default and full bodies only with explicit opt-in', async () => {
      const oldFetch = global.fetch;
      const previousWireEnv = process.env.LLM_LOG_WIRE_BODIES;
      const previousDebugEnv = process.env.LLM_DEBUG_BODY;
      const debug = jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
      const responseBody = {
        candidates: [{
          content: { role: 'model', parts: [{ text: 'secret-response-text' }] },
          finishReason: 'MALFORMED_FUNCTION_CALL',
          finishMessage: 'raw provider diagnostic',
        }],
        usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 2, totalTokenCount: 9 },
      };
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => responseBody,
      } as unknown as Response);

      const config: ProviderConfig = {
        provider: 'google',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        apiKey: 'test-key',
        defaultModel: 'gemini-2.5-flash',
      };
      const request: ModelRequest = {
        provider: 'google',
        model: 'gemini-2.5-flash',
        messages: [{ role: 'user', content: 'secret-prompt-text' }],
        tools: [],
        maxTokens: 384,
        thinkingBudget: 512,
        callMetadata: { attemptId: 'wire-test-attempt', phase: 'main', runId: 'run_test' },
      };

      try {
        delete process.env.LLM_LOG_WIRE_BODIES;
        delete process.env.LLM_DEBUG_BODY;
        await factory.buildProvider(config).generate(request);
        const safeLogs = debug.mock.calls.map(([message]) => String(message)).join('\n');
        const defaultEvents = appendWithSequence.mock.calls.map(([event]) => event);
        expect(safeLogs).toContain('provider=google');
        expect(safeLogs).toContain('MALFORMED_FUNCTION_CALL');
        expect(safeLogs).toContain('maxOutputTokens');
        expect(safeLogs).not.toContain('secret-prompt-text');
        expect(safeLogs).not.toContain('secret-response-text');
        expect(safeLogs).not.toContain('raw provider diagnostic');
        expect(defaultEvents).toHaveLength(2);
        expect(JSON.stringify(defaultEvents)).not.toContain('secret-prompt-text');
        expect(JSON.stringify(defaultEvents)).not.toContain('secret-response-text');
        expect(defaultEvents).toEqual(expect.arrayContaining([
          expect.objectContaining({ type: 'llm.wire.request', data: expect.objectContaining({ bodyMode: 'summary' }) }),
          expect.objectContaining({ type: 'llm.wire.response', data: expect.objectContaining({ bodyMode: 'summary' }) }),
        ]));

        debug.mockClear();
        appendWithSequence.mockClear();
        process.env.LLM_LOG_WIRE_BODIES = '1';
        await factory.buildProvider(config).generate(request);
        const fullLogs = debug.mock.calls.map(([message]) => String(message)).join('\n');
        const fullEvents = appendWithSequence.mock.calls.map(([event]) => event);
        expect(fullLogs).toContain('secret-prompt-text');
        expect(fullLogs).toContain('secret-response-text');
        expect(fullLogs).toContain('raw provider diagnostic');
        expect(JSON.stringify(fullEvents)).toContain('secret-prompt-text');
        expect(JSON.stringify(fullEvents)).toContain('secret-response-text');
        expect(fullEvents).toEqual(expect.arrayContaining([
          expect.objectContaining({ type: 'llm.wire.request', data: expect.objectContaining({ bodyMode: 'full' }) }),
          expect.objectContaining({ type: 'llm.wire.response', data: expect.objectContaining({ bodyMode: 'full' }) }),
        ]));
      } finally {
        debug.mockRestore();
        global.fetch = oldFetch;
        if (previousWireEnv === undefined) delete process.env.LLM_LOG_WIRE_BODIES;
        else process.env.LLM_LOG_WIRE_BODIES = previousWireEnv;
        if (previousDebugEnv === undefined) delete process.env.LLM_DEBUG_BODY;
        else process.env.LLM_DEBUG_BODY = previousDebugEnv;
      }
    });
  });
});

import type { ModelRequest, ModelStreamEvent } from '@vinhnt-sdk/schema';
import { VntError } from '@vinhnt-sdk/schema';
import {
  GoogleModelProvider,
  type GoogleProviderOptions,
  normalizeGoogleSchema,
  toolToGoogleFunctionDeclaration,
  toolChoiceToGoogleMode,
  responseFormatToGoogle,
  buildGoogleRequest,
} from './google-provider';

type FetchImpl = typeof fetch;

function makeFetch(handler: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>): FetchImpl {
  return handler as unknown as FetchImpl;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function sseResponse(lines: string[]): Response {
  return new Response(lines.map((l) => `data: ${l}\n\n`).join(''), {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

const baseOptions: GoogleProviderOptions = {
  apiKey: 'test-key',
  defaultModel: 'gemini-2.5-flash',
};

function textResponse(text: string): unknown {
  return {
    candidates: [{ content: { role: 'model', parts: [{ type: 'text', text }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
  };
}

describe('GoogleModelProvider', () => {

  describe('generate', () => {
    it('returns text content', async () => {
      const fetchImpl = makeFetch(async () => jsonResponse(200, textResponse('Hello!')));
      const provider = new GoogleModelProvider({ ...baseOptions, fetchImpl });
      const res = await provider.generate({
        provider: 'google',
        model: 'gemini-2.5-flash',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Say hi' }] }],
        tools: [],
      });
      expect(res.content).toBe('Hello!');
      expect(res.provider).toBe('google');
      expect(res.usage?.totalTokens).toBe(15);
    });

    it('throws AuthenticationError on 401', async () => {
      const fetchImpl = makeFetch(async () =>
        jsonResponse(401, { error: { code: 401, message: 'invalid key', status: 'UNAUTHENTICATED' } }),
      );
      const provider = new GoogleModelProvider({ ...baseOptions, fetchImpl });
      await expect(provider.generate({
        provider: 'google',
        model: 'gemini-2.5-flash',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
        tools: [],
      })).rejects.toThrow('invalid key');
    });

    it('throws RateLimitError on 429', async () => {
      const fetchImpl = makeFetch(async () =>
        jsonResponse(429, { error: { code: 429, message: 'quota', status: 'RESOURCE_EXHAUSTED' } }),
      );
      const provider = new GoogleModelProvider({ ...baseOptions, fetchImpl });
      await expect(provider.generate({
        provider: 'google',
        model: 'gemini-2.5-flash',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
        tools: [],
      })).rejects.toThrow('quota');
    });

    it('marks daily quota exhaustion as non-retryable for the SDK circuit breaker', async () => {
      let calls = 0;
      const fetchImpl = makeFetch(async () => {
        calls++;
        return jsonResponse(429, {
          error: {
            code: 429,
            message: 'Generate content requests per day limit exceeded for free tier.',
            status: 'RESOURCE_EXHAUSTED',
          },
        });
      });
      const provider = new GoogleModelProvider({ ...baseOptions, fetchImpl });

      let thrown: unknown;
      try {
        await provider.generate({
          provider: 'google',
          model: 'gemini-2.5-flash',
          messages: [{ role: 'user', content: 'create index.html' }],
          tools: [],
        });
      } catch (error) {
        thrown = error;
      }

      expect(calls).toBe(1);
      expect(thrown).toBeInstanceOf(VntError);
      expect(thrown).toMatchObject({
        name: 'RateLimitError',
        code: 'GOOGLE_DAILY_QUOTA_EXCEEDED',
        retryable: false,
      });
    });

    it('maps per-request output and thinking budgets and reports raw provider finish reason to diagnostics', async () => {
      const rawResponse = {
        candidates: [{ content: { role: 'model', parts: [{ text: 'partial' }] }, finishReason: 'MALFORMED_FUNCTION_CALL' }],
        usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 4, totalTokenCount: 16 },
      };
      let requestBody: Record<string, unknown> | undefined;
      let responseBody: unknown;
      const callMetadata = { attemptId: 'attempt-1', phase: 'main' };
      const wireAttemptIds: string[] = [];
      const provider = new GoogleModelProvider({
        ...baseOptions,
        thinkingBudget: 1024,
        fetchImpl: makeFetch(async (_input, init) => {
          requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
          return jsonResponse(200, rawResponse);
        }),
        onWireRequest: (_url, body, metadata) => { requestBody = body; if (metadata) wireAttemptIds.push(metadata.attemptId); },
        onWireResponse: (_url, _status, body, metadata) => { responseBody = body; if (metadata) wireAttemptIds.push(metadata.attemptId); },
      });

      const result = await provider.generate({
        provider: 'google',
        model: 'gemini-2.5-flash',
        messages: [{ role: 'user', content: 'create a file' }],
        tools: [],
        maxTokens: 384,
        thinkingBudget: 512,
        callMetadata,
      } as ModelRequest);

      const generationConfig = requestBody?.generationConfig as Record<string, unknown>;
      const thinkingConfig = generationConfig.thinkingConfig as Record<string, unknown>;
      expect(requestBody).not.toHaveProperty('callMetadata');
      expect(generationConfig.maxOutputTokens).toBe(384);
      expect(thinkingConfig.thinkingBudget).toBe(512);
      expect(result.finishReason).toBe('error');
      expect(result.metadata).toEqual({ upstreamFinishReason: 'MALFORMED_FUNCTION_CALL' });
      expect((responseBody as typeof rawResponse).candidates[0]?.finishReason).toBe('MALFORMED_FUNCTION_CALL');
      expect(wireAttemptIds).toEqual(['attempt-1', 'attempt-1']);
    });
  });

  describe('stream', () => {
    it('yields text chunks and finish', async () => {
      const lines = [
        JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ type: 'text', text: 'Once' }] } }] }),
        JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ type: 'text', text: ' upon' }] } }] }),
        JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ type: 'text', text: ' a time' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 10, totalTokenCount: 15 } }),
      ];
      const fetchImpl = makeFetch(async () => sseResponse(lines));
      const wireResponses: Array<{ streaming?: boolean; chunkIndex?: number }> = [];
      const provider = new GoogleModelProvider({
        ...baseOptions,
        fetchImpl,
        onWireResponse: (_url, _status, body) => {
          wireResponses.push(body as { streaming?: boolean; chunkIndex?: number });
        },
      });

      const events: any[] = [];
      for await (const ev of provider.stream({
        provider: 'google',
        model: 'gemini-2.5-flash',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'story' }] }],
        tools: [],
      })) {
        events.push(ev);
      }

      const texts = events.filter((e) => e.type === 'text').map((e) => e.content).join('');
      expect(texts).toBe('Once upon a time');
      const finish = events.find((e) => e.type === 'finish');
      expect(finish?.reason).toBe('stop');
      const done = events.find((e) => e.type === 'done');
      expect(done).toBeDefined();
      expect(wireResponses).toEqual([
        expect.objectContaining({ streaming: true, chunkIndex: 0 }),
        expect.objectContaining({ streaming: true, chunkIndex: 1 }),
        expect.objectContaining({ streaming: true, chunkIndex: 2 }),
      ]);
    });

    it('preserves thought signatures across a streamed function call and result', async () => {
      const requestBodies: Record<string, unknown>[] = [];
      let callCount = 0;
      const provider = new GoogleModelProvider({
        ...baseOptions,
        fetchImpl: makeFetch(async (_input, init) => {
          requestBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
          callCount++;
          if (callCount === 1) {
            return sseResponse([JSON.stringify({
              candidates: [{
                content: {
                  role: 'model',
                  parts: [{
                    functionCall: { id: 'google-call-1', name: 'read_file', args: { filePath: 'index.html' } },
                    thoughtSignature: 'opaque-signature',
                  }],
                },
                finishReason: 'STOP',
              }],
            })]);
          }
          return sseResponse([JSON.stringify({
            candidates: [{ content: { role: 'model', parts: [{ text: 'Done' }] }, finishReason: 'STOP' }],
          })]);
        }),
      });

      const firstEvents: ModelStreamEvent[] = [];
      for await (const event of provider.stream({
        provider: 'google',
        model: 'gemini-2.5-flash',
        messages: [{ role: 'user', content: 'Read the file.' }],
        tools: [],
      })) firstEvents.push(event);

      const call = firstEvents.find((event) => event.type === 'tool_call');
      expect(call?.type).toBe('tool_call');
      if (!call || call.type !== 'tool_call') throw new Error('Expected a streamed tool call');

      for await (const _event of provider.stream({
        provider: 'google',
        model: 'gemini-2.5-flash',
        messages: [
          { role: 'assistant', content: '', toolCalls: [{ id: call.id, name: call.name, args: call.args }] },
          { role: 'tool', content: '{"content":"existing file"}', toolCallId: call.id },
        ],
        tools: [],
      })) { /* consume stream */ }

      const contents = requestBodies[1]?.contents as Array<{ parts: Array<Record<string, unknown>> }>;
      expect(contents[0]?.parts).toContainEqual({
        functionCall: { id: 'google-call-1', name: 'read_file', args: { filePath: 'index.html' } },
        thoughtSignature: 'opaque-signature',
      });
    });

    it('normalizes malformed function-call finish reasons to the SDK error contract', async () => {
      const lines = [
        JSON.stringify({
          candidates: [{
            content: { role: 'model', parts: [{ type: 'text', text: 'I will create the file.' }] },
            finishReason: 'MALFORMED_FUNCTION_CALL',
          }],
        }),
      ];
      const provider = new GoogleModelProvider({
        ...baseOptions,
        fetchImpl: makeFetch(async () => sseResponse(lines)),
      });

      const events: unknown[] = [];
      for await (const event of provider.stream({
        provider: 'google',
        model: 'gemini-2.5-flash',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'create a file' }] }],
        tools: [],
      })) {
        events.push(event);
      }

      expect(events).toContainEqual({
        type: 'finish',
        reason: 'error',
        metadata: { upstreamFinishReason: 'MALFORMED_FUNCTION_CALL' },
      });
    });
  });

  describe('countTokens', () => {
    it('approximates tokens by 4 chars', () => {
      const provider = new GoogleModelProvider(baseOptions);
      expect(provider.countTokens?.('abcd')).toBe(1);
      expect(provider.countTokens?.('abcde')).toBe(2);
    });
  });

  describe('normalizeGoogleSchema', () => {
    it('strips additionalProperties at top level (boolean)', () => {
      const result = normalizeGoogleSchema({
        type: 'object',
        additionalProperties: true,
        properties: { name: { type: 'string' } },
      });
      expect(result.additionalProperties).toBeUndefined();
      expect(result.type).toBe('object');
      expect(result.properties).toBeDefined();
    });

    it('strips additionalProperties at nested level (object schema)', () => {
      const result = normalizeGoogleSchema({
        type: 'object',
        properties: {
          meta: {
            type: 'object',
            additionalProperties: { type: 'string' },
            properties: { k: { type: 'string' } },
          },
        },
      });
      const meta = result.properties?.['meta'] as Record<string, unknown>;
      expect(meta.additionalProperties).toBeUndefined();
      expect(meta.properties).toBeDefined();
    });

    it('strips strict from parameters', () => {
      const result = normalizeGoogleSchema({
        type: 'object',
        strict: true,
        properties: { name: { type: 'string', strict: false } },
      });
      expect(result.strict).toBeUndefined();
      const name = result.properties?.['name'] as Record<string, unknown>;
      expect(name.strict).toBeUndefined();
    });

    it('converts oneOf to anyOf', () => {
      const result = normalizeGoogleSchema({
        type: 'object',
        oneOf: [{ type: 'string' }, { type: 'integer' }],
      });
      expect(result.oneOf).toBeUndefined();
      expect(result.anyOf).toEqual([{ type: 'string' }, { type: 'integer' }]);
    });

    it('merges allOf into anyOf', () => {
      const result = normalizeGoogleSchema({
        type: 'object',
        allOf: [{ type: 'string' }],
      });
      expect(result.allOf).toBeUndefined();
      expect(result.anyOf).toEqual([{ type: 'string' }]);
    });

    it('converts const to enum when const is string', () => {
      const result = normalizeGoogleSchema({
        type: 'string',
        const: 'hello',
      });
      expect(result.const).toBeUndefined();
      expect(result.enum).toEqual(['hello']);
    });

    it('filters enum to string[] only', () => {
      const result = normalizeGoogleSchema({
        type: 'string',
        enum: ['a', 1, true, 'b', null],
      });
      expect(result.enum).toEqual(['a', 'b']);
    });

    it('lowercases type values', () => {
      const result = normalizeGoogleSchema({ type: 'STRING' });
      expect(result.type).toBe('string');
    });

    it('infers type object from properties', () => {
      const result = normalizeGoogleSchema({
        properties: { name: { type: 'string' } },
      });
      expect(result.type).toBe('object');
    });

    it('infers type array from items', () => {
      const result = normalizeGoogleSchema({ items: { type: 'string' } });
      expect(result.type).toBe('array');
    });

    it('gives array node default items type object', () => {
      const result = normalizeGoogleSchema({ type: 'array' });
      expect(result.items).toEqual({ type: 'object' });
    });

    it('omits properties when object node has none', () => {
      const result = normalizeGoogleSchema({ type: 'object', properties: {} });
      expect(result.properties).toBeUndefined();
      expect(result.type).toBe('object');
    });

    it('strips $ref, $defs, definitions, $id', () => {
      const result = normalizeGoogleSchema({
        type: 'object',
        $ref: '#/defs/Foo',
        $defs: { Foo: { type: 'string' } },
        definitions: { Bar: { type: 'number' } },
        $id: 'urn:schema',
      });
      expect(result.$ref).toBeUndefined();
      expect(result.$defs).toBeUndefined();
      expect(result.definitions).toBeUndefined();
      expect(result.$id).toBeUndefined();
    });

    it('derives nullable from type array ["string", "null"]', () => {
      const result = normalizeGoogleSchema({ type: ['string', 'null'] });
      expect(result.type).toBe('string');
      expect(result.nullable).toBe(true);
    });

    it('preserves whitelist fields', () => {
      const result = normalizeGoogleSchema({
        type: 'string',
        format: 'date-time',
        title: 'Title',
        description: 'Desc',
        pattern: '^[a-z]+$',
        minLength: 1,
        maxLength: 10,
        minimum: 0,
        maximum: 100,
        minItems: 1,
        maxItems: 5,
        minProperties: 1,
        maxProperties: 3,
        example: 'foo',
        propertyOrdering: ['a', 'b'],
        default: 'bar',
        nullable: true,
      });
      expect(result.format).toBe('date-time');
      expect(result.title).toBe('Title');
      expect(result.description).toBe('Desc');
      expect(result.pattern).toBe('^[a-z]+$');
      expect(result.minLength).toBe(1);
      expect(result.maxLength).toBe(10);
      expect(result.minimum).toBe(0);
      expect(result.maximum).toBe(100);
      expect(result.minItems).toBe(1);
      expect(result.maxItems).toBe(5);
      expect(result.minProperties).toBe(1);
      expect(result.maxProperties).toBe(3);
      expect(result.example).toBe('foo');
      expect(result.propertyOrdering).toEqual(['a', 'b']);
      expect(result.default).toBe('bar');
      expect(result.nullable).toBe(true);
    });

    it('strips non-whitelist fields: examples, readOnly, writeOnly, deprecated, contentMediaType', () => {
      const result = normalizeGoogleSchema({
        type: 'string',
        examples: ['a', 'b'],
        readOnly: true,
        writeOnly: false,
        deprecated: true,
        contentMediaType: 'text/plain',
        contentEncoding: 'utf-8',
        contentSchema: { type: 'string' },
      });
      expect(result.examples).toBeUndefined();
      expect(result.readOnly).toBeUndefined();
      expect(result.writeOnly).toBeUndefined();
      expect(result.deprecated).toBeUndefined();
      expect(result.contentMediaType).toBeUndefined();
      expect(result.contentEncoding).toBeUndefined();
      expect(result.contentSchema).toBeUndefined();
    });
  });

  describe('toolToGoogleFunctionDeclaration', () => {
    it('normalizes tool function parameters', () => {
      const decl = toolToGoogleFunctionDeclaration({
        id: 'weather',
        name: 'get_weather',
        description: 'Get weather',
        risk: 'read',
        function: {
          name: 'get_weather',
          description: 'Get weather',
          parameters: {
            type: 'object',
            properties: { city: { type: 'string' } },
            required: ['city'],
            additionalProperties: true,
          },
        },
      });
      expect(decl.name).toBe('get_weather');
      expect(decl.description).toBe('Get weather');
      const params = decl.parameters as Record<string, unknown>;
      expect(params.additionalProperties).toBeUndefined();
      expect(params.required).toEqual(['city']);
    });

    it('falls back to tool.id when no function.name', () => {
      const decl = toolToGoogleFunctionDeclaration({
        id: 'my-tool',
        name: 'my-tool',
        description: 'desc',
        risk: 'read',
        inputSchema: { type: 'object', properties: {} },
      });
      expect(decl.name).toBe('my-tool');
    });
  });

  describe('toolChoiceToGoogleMode', () => {
    it('maps none → NONE', () => {
      expect(toolChoiceToGoogleMode('none')).toBe('NONE');
    });
    it('maps required → ANY', () => {
      expect(toolChoiceToGoogleMode('required')).toBe('ANY');
    });
    it('maps auto → AUTO', () => {
      expect(toolChoiceToGoogleMode('auto')).toBe('AUTO');
    });
    it('maps object → ANY', () => {
      expect(toolChoiceToGoogleMode({ type: 'required' } as any)).toBe('ANY');
    });
    it('maps undefined → undefined', () => {
      expect(toolChoiceToGoogleMode(undefined)).toBeUndefined();
    });
  });

  describe('responseFormatToGoogle', () => {
    it('json_object → application/json', () => {
      const rf = responseFormatToGoogle({ type: 'json_object' });
      expect(rf?.responseMimeType).toBe('application/json');
      expect(rf?.responseSchema).toBeUndefined();
    });

    it('json_schema → application/json + normalized schema', () => {
      const rf = responseFormatToGoogle({
        type: 'json_schema',
        jsonSchema: { name: 'schema', schema: { type: 'object', additionalProperties: true } },
      });
      expect(rf?.responseMimeType).toBe('application/json');
      const schema = rf?.responseSchema as Record<string, unknown>;
      expect(schema.additionalProperties).toBeUndefined();
    });

    it('undefined → undefined', () => {
      expect(responseFormatToGoogle(undefined)).toBeUndefined();
    });
  });

  describe('buildGoogleRequest', () => {
    it('maps request output cap and prefers per-request thinking budget over provider defaults', () => {
      const body = buildGoogleRequest({
        provider: 'google',
        model: 'gemini-2.5-flash',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [],
        maxTokens: 384,
        thinkingBudget: 512,
      }, { model: 'gemini-2.5-flash', thinkingBudget: 1024 });
      const generationConfig = body.generationConfig as Record<string, unknown>;
      const thinkingConfig = generationConfig.thinkingConfig as Record<string, unknown>;
      expect(generationConfig.maxOutputTokens).toBe(384);
      expect(thinkingConfig.thinkingBudget).toBe(512);
    });

    it('builds contents with system instruction separated', () => {
      const body = buildGoogleRequest(
        {
          provider: 'google',
          model: 'gemini-2.5-flash',
          messages: [
            { role: 'system', content: 'You are helpful' },
            { role: 'user', content: 'Say hi' },
          ],
          tools: [],
        },
        { model: 'gemini-2.5-flash' },
      );
      expect(body.systemInstruction).toEqual({ parts: [{ text: 'You are helpful' }] });
      const contents = body.contents as Record<string, unknown>[];
      expect(contents.length).toBe(1);
      expect((contents[0] as Record<string, unknown>).role).toBe('user');
    });

    it('uses the originating function name for tool results', () => {
      const body = buildGoogleRequest(
        {
          provider: 'google',
          model: 'gemini-2.5-flash',
          messages: [
            {
              role: 'assistant',
              content: '',
              toolCalls: [{ id: 'call_read', name: 'read_file', args: { filePath: 'index.html' } }],
            },
            {
              role: 'tool',
              content: '{"content":"existing file"}',
              toolCallId: 'call_read',
            },
          ],
          tools: [],
        },
        { model: 'gemini-2.5-flash' },
      );

      const contents = body.contents as Array<{ role: string; parts: Array<Record<string, unknown>> }>;
      expect(contents[0]?.role).toBe('model');
      expect(contents[0]?.parts).toContainEqual({
        functionCall: { id: 'call_read', name: 'read_file', args: { filePath: 'index.html' } },
      });
      expect(contents[1]?.role).toBe('user');
      expect(contents[1]?.parts).toContainEqual({
        functionResponse: { name: 'read_file', response: { result: '{"content":"existing file"}' } },
      });
      expect(contents[1]?.parts).toHaveLength(1);
    });

    it('converts unsigned historical tool pairs to text context', () => {
      const body = buildGoogleRequest(
        {
          provider: 'google',
          model: 'gemini-2.5-flash',
          messages: [
            {
              role: 'assistant',
              content: 'I will read the file.',
              toolCalls: [{ id: 'old_call', name: 'read_file', args: { filePath: 'index.html' } }],
            },
            { role: 'tool', content: '{"content":"old result"}', toolCallId: 'old_call' },
          ],
          tools: [],
        },
        { model: 'gemini-2.5-flash', toolCallThoughtSignatures: new Map() },
      );

      const contents = body.contents as Array<{ role: string; parts: Array<Record<string, unknown>> }>;
      expect(contents[0]?.parts).toEqual([{ text: 'I will read the file.' }]);
      expect(contents[1]?.parts).toEqual([
        { text: '[Previous read_file result; function signature unavailable] {"content":"old result"}' },
      ]);
    });

    it('does not send system role as content', () => {
      const body = buildGoogleRequest(
        {
          provider: 'google',
          model: 'gemini-2.5-flash',
          messages: [{ role: 'system', content: 'sys' }],
          tools: [],
        },
        { model: 'gemini-2.5-flash' },
      );
      const contents = body.contents as Record<string, unknown>[];
      expect(contents.length).toBe(0);
      expect(body.systemInstruction).toBeDefined();
    });
  });
});

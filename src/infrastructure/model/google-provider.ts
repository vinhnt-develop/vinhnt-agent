import type {
  ModelProvider,
  ModelRequest,
  ModelResponse,
  ModelStreamEvent,
  ModelPricing,
  ModelCapabilities,
  ModelId,
  ChatMessage,
  ContentPart,
  ToolDefinitionLike,
  ToolChoice,
  ResponseFormat,
} from '@vinhnt-sdk/schema';
import { VntError } from '@vinhnt-sdk/schema';

/**
 * Google Generative Language API provider adapter.
 *
 * Maps OpenAI-compatible {@link ModelRequest} → Google native
 * `generateContent` / `streamGenerateContent` and parses the SSE stream
 * + `usageMetadata` back into {@link ModelResponse} / {@link ModelStreamEvent}.
 *
 * All `function_declarations.parameters` schemas are normalized to the
 * Google 22-field OpenAPI 3.0 subset before sending (see
 * {@link normalizeGoogleSchema}).
 *
 * @example
 * ```ts
 * import { GoogleModelProvider } from './google-provider';
 *
 * const provider = new GoogleModelProvider({
 *   apiKey: process.env.GOOGLE_API_KEY!,
 *   defaultModel: 'gemini-2.5-flash',
 *   thinkingBudget: 1024,
 *   safetySettings: [{ category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_NONE' }],
 * });
 *
 * const res = await provider.generate({
 *   provider: 'google',
 *   model: 'gemini-2.5-flash',
 *   messages: [{ role: 'user', content: 'Say hi' }],
 *   tools: [],
 * });
 * console.log(res.content);
 * ```
 */

export interface GoogleProviderOptions {
  /** Google API key (sent via `x-goog-api-key` header). */
  apiKey: string;
  /** Default model id (e.g. `gemini-2.5-flash`, `gemini-1.5-pro`). */
  defaultModel: string;
  /** Base URL of the Generative Language API. Defaults to `v1beta`. */
  baseUrl?: string;
  /** Context window limit for the model. */
  contextLimit?: number;
  /** Capability flags advertised to the kernel. */
  capabilities?: ModelCapabilities;
  /** Per-1M-token pricing (input/output). */
  pricing?: ModelPricing;
  /** Request timeout in ms. Default 120_000. */
  timeoutMs?: number;
  /** Retry configuration for 5xx / 429 responses. */
  retry?: { maxRetries?: number; baseBackoffMs?: number; maxBackoffMs?: number };
  /** Thinking budget in tokens (0 = off). */
  thinkingBudget?: number;
  /** Thinking level: `MINIMAL` | `LOW` | `MEDIUM` | `HIGH`. */
  thinkingLevel?: 'MINIMAL' | 'LOW' | 'MEDIUM' | 'HIGH';
  /** Safety settings sent with every request. */
  safetySettings?: Array<{ category: string; threshold: string }>;
  /** Extra HTTP headers merged with defaults. */
  headers?: Record<string, string>;
  /** Observe the normalized request body on every upstream HTTP attempt. */
  onWireRequest?: (url: string, body: Record<string, unknown>, callMetadata?: CallDiagnosticMetadata) => void;
  /** Observe parsed upstream response bodies (one callback per SSE chunk when streaming). */
  onWireResponse?: (url: string, status: number, response: unknown, callMetadata?: CallDiagnosticMetadata) => void;
  /** Custom fetch implementation (for testing / environments without global fetch). */
  fetchImpl?: typeof fetch;
}

interface CallDiagnosticMetadata {
  attemptId: string;
  phase: string;
  runId?: string;
}

function getCallDiagnosticMetadata(request: ModelRequest): CallDiagnosticMetadata | undefined {
  const candidate = (request as ModelRequest & { callMetadata?: CallDiagnosticMetadata }).callMetadata;
  return candidate?.attemptId && candidate.phase ? candidate : undefined;
}

const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_BASE_BACKOFF_MS = 1_000;
const DEFAULT_MAX_BACKOFF_MS = 30_000;

/** Map Google `finishReason` → OpenAI-compatible finish reason strings. */
const FINISH_REASON_MAP: Record<string, string> = {
  STOP: 'stop',
  MAX_TOKENS: 'length',
  SAFETY: 'content_filter',
  RECITATION: 'content_filter',
  BLOCKLIST: 'content_filter',
  PROHIBITED_CONTENT: 'content_filter',
  SPII: 'content_filter',
  MALFORMED_FUNCTION_CALL: 'error',
  UNEXPECTED_TOOL_CALL: 'error',
  TOO_MANY_TOOL_CALLS: 'error',
  MISSING_THOUGHT_SIGNATURE: 'error',
  CONTINUATION: 'stop',
  UNKNOWN: 'error',
};

/** Extract plain text from a ChatMessage content value. */
function getTextContent(content: string | readonly ContentPart[]): string {
  if (typeof content === 'string') return content;
  return content
    .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
    .map((p) => p.text)
    .join('');
}

/**
 * Convert a ChatMessage into Google `parts`.
 *
 * - `assistant` tool calls → `functionCall` parts (role `model`).
 * - `tool` results → `functionResponse` parts (role `user`).
 * - `system` messages are handled separately by the caller (`systemInstruction`).
 */
function messageToGooglePart(
  msg: ChatMessage,
  toolName?: string,
  thoughtSignatures?: ReadonlyMap<string, string>,
): Record<string, unknown>[] {
  const parts: Record<string, unknown>[] = [];

  if (msg.role !== 'tool' || !msg.toolCallId) {
    if (typeof msg.content === 'string') {
      parts.push({ text: msg.content });
    } else {
      for (const p of msg.content) {
        if (p.type === 'text') {
          parts.push({ text: p.text });
        } else if (p.type === 'image_url') {
          parts.push({ inlineData: { mimeType: 'image/jpeg', data: p.image_url.url } });
        } else if (p.type === 'input_audio') {
          parts.push({ inlineData: { mimeType: p.input_audio.format, data: p.input_audio.data } });
        }
      }
    }
  }

  if (msg.toolCalls && msg.toolCalls.length > 0) {
    for (const tc of msg.toolCalls) {
      const thoughtSignature = thoughtSignatures?.get(tc.id);
      if (thoughtSignatures && !thoughtSignature) continue;
      parts.push({
        functionCall: { id: tc.id, name: tc.name, args: tc.args as Record<string, unknown> },
        ...(thoughtSignature ? { thoughtSignature } : {}),
      });
    }
  }

  if (msg.toolCallId) {
    const resultText = typeof msg.content === 'string' ? msg.content : getTextContent(msg.content);
    if (thoughtSignatures && !thoughtSignatures.has(msg.toolCallId)) {
      parts.push({ text: `[Previous ${toolName ?? 'tool'} result; function signature unavailable] ${resultText}` });
    } else {
      parts.push({ functionResponse: { name: toolName ?? 'tool', response: { result: resultText } } });
    }
  }

  return parts;
}

/**
 * Map OpenAI-compatible role → Google role.
 *
 * Google Generative Language API accepts only `user` and `model`.
 * `tool` messages are sent as `user` (with `functionResponse` parts).
 * `assistant` → `model`.
 * `system` is handled via `systemInstruction`, not contents.
 */
function messageToGoogleRole(role: string): 'user' | 'model' {
  if (role === 'assistant') return 'model';
  if (role === 'tool') return 'user';
  return 'user';
}

// ─────────────────────────────────────────────────────────────────────────────
// Google 22-field OpenAPI 3.0 subset schema normalization
//
// Google `function_declarations.parameters` accepts only these fields:
//   type, format, title, description, nullable, enum, items, maxItems,
//   minItems, properties, required, minProperties, maxProperties, minimum,
//   maximum, minLength, maxLength, pattern, example, anyOf,
//   propertyOrdering, default
//
// Everything else (additionalProperties at any depth, strict, $ref, $defs,
// oneOf, allOf, not, const, prefixItems, uniqueItems, multipleOf,
// exclusiveMinimum, exclusiveMaximum, propertyNames, unevaluatedProperties,
// unevaluatedItems, dependencies, if/then/else, examples, readOnly,
// writeOnly, deprecated, contentMediaType/contentEncoding/contentSchema)
// is rejected upstream and must be stripped before sending.
// ─────────────────────────────────────────────────────────────────────────────

function normalizeGoogleType(val: unknown): string | undefined {
  if (typeof val === 'string') return val.toLowerCase();
  if (Array.isArray(val)) {
    // nullable union: ["string", "null"] -> type: "string", nullable: true
    const nonNull = val.filter((x) => typeof x === 'string' && x.toLowerCase() !== 'null');
    if (nonNull.length > 0) return nonNull[0].toLowerCase();
  }
  return undefined;
}

/**
 * Normalize an arbitrary JSON Schema node into a Google-compatible schema
 * object containing only the 22-field OpenAPI 3.0 subset.
 *
 * - `additionalProperties` is removed at every depth (boolean or object).
 * - `strict` is removed from `parameters`.
 * - `oneOf` / `allOf` are merged into `anyOf`.
 * - `const` (string) → `enum: [const]`.
 * - `enum` is filtered to `string[]` only.
 * - `type` is lowercased (REST-safe; Google Schema message enum names are
 *   UPPERCASE but the REST endpoint accepts lowercase used by Vercel/LangChain).
 * - `nullable` is derived from type arrays like `["string", "null"]`.
 * - Every node carries a `type` (inferred from `properties`→object,
 *   `items`→array, default `string`).
 * - `items` is always present on array nodes.
 * - Object nodes carry non-empty `properties` only.
 */
export function normalizeGoogleSchema(schema: unknown): Record<string, unknown> {
  const s = schema as Record<string, unknown> | undefined;
  if (!s || typeof s !== 'object') {
    return { type: 'object' };
  }

  const out: Record<string, unknown> = {};

  // ── type (lowercased) ───────────────────────────────────────────────────
  let type = normalizeGoogleType(s.type);
  const hasProperties =
    s.properties && typeof s.properties === 'object' && Object.keys(s.properties as Record<string, unknown>).length > 0;
  const hasItems = s.items !== undefined;
  const hasCombo = (s.anyOf || s.oneOf || s.allOf) && Array.isArray(s.anyOf || s.oneOf || s.allOf);

  if (!type) {
    if (hasProperties) type = 'object';
    else if (hasItems) type = 'array';
    else if (hasCombo) type = 'object';
    else type = 'string';
  }
  out.type = type;

  // ── nullable ────────────────────────────────────────────────────────────
  if (Array.isArray(s.type)) {
    const hasNull = s.type.some((x) => typeof x === 'string' && x.toLowerCase() === 'null');
    if (hasNull) out.nullable = true;
  } else if (s.nullable !== undefined) {
    out.nullable = s.nullable === true;
  }

  // ── scalar / string whitelist fields ────────────────────────────────────
  for (const field of ['format', 'title', 'description', 'pattern', 'example', 'propertyOrdering']) {
    if (s[field] !== undefined) {
      out[field] = s[field];
    }
  }

  // ── enum (string[] only) ────────────────────────────────────────────────
  if (s.enum && Array.isArray(s.enum)) {
    const strEnum = (s.enum as unknown[]).filter((x) => typeof x === 'string');
    if (strEnum.length > 0) out.enum = strEnum;
  }

  // ── const → enum ────────────────────────────────────────────────────────
  if (s.const !== undefined && typeof s.const === 'string') {
    out.enum = [s.const];
  }

  // ── default (accepted but ignored by Google) ────────────────────────────
  if (s.default !== undefined) {
    out.default = s.default;
  }

  // ── numeric / length / item / property bounds ───────────────────────────
  for (const field of [
    'minimum',
    'maximum',
    'minLength',
    'maxLength',
    'minItems',
    'maxItems',
    'minProperties',
    'maxProperties',
  ]) {
    if (s[field] !== undefined && typeof s[field] === 'number') {
      out[field] = s[field];
    }
  }

  // ── required (string[] only) ────────────────────────────────────────────
  if (s.required && Array.isArray(s.required)) {
    out.required = (s.required as unknown[]).filter((x) => typeof x === 'string');
  }

  // ── properties (recursive; non-empty only) ──────────────────────────────
  if (hasProperties) {
    const props: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(s.properties as Record<string, unknown>)) {
      props[key] = normalizeGoogleSchema(val);
    }
    if (Object.keys(props).length > 0) {
      out.properties = props;
    }
  }

  // ── items (always on array nodes) ───────────────────────────────────────
  if (hasItems || type === 'array') {
    out.items = s.items ? normalizeGoogleSchema(s.items) : { type: 'object' };
    const items = out.items as Record<string, unknown>;
    if (!items.type) {
      items.type = 'object';
    }
  }

  // ── anyOf / oneOf / allOf (oneOf & allOf → anyOf) ───────────────────────
  const comboMembers: unknown[] = [];
  if (s.anyOf && Array.isArray(s.anyOf)) comboMembers.push(...(s.anyOf as unknown[]));
  if (s.oneOf && Array.isArray(s.oneOf)) comboMembers.push(...(s.oneOf as unknown[]));
  if (s.allOf && Array.isArray(s.allOf)) comboMembers.push(...(s.allOf as unknown[]));

  const normalizedCombo = comboMembers.map(normalizeGoogleSchema);
  if (normalizedCombo.length > 0) {
    out.anyOf = normalizedCombo;
  }

  return out;
}

/**
 * Convert a `ToolDefinitionLike` into a Google `functionDeclaration`.
 * Parameters are normalized via {@link normalizeGoogleSchema}.
 */
export function toolToGoogleFunctionDeclaration(tool: ToolDefinitionLike): Record<string, unknown> {
  const fn = (tool as { function?: { name?: string; description?: string; parameters?: Record<string, unknown> } }).function;
  if (fn) {
    return {
      name: fn.name,
      description: fn.description,
      parameters: normalizeGoogleSchema(fn.parameters ?? { type: 'object', properties: {} }),
    };
  }
  return {
    name: (tool as { name?: string }).name ?? tool.id,
    description: (tool as { description?: string }).description,
    parameters: normalizeGoogleSchema((tool as { inputSchema?: Record<string, unknown> }).inputSchema ?? { type: 'object', properties: {} }),
  };
}

/**
 * Map `ToolChoice` → Google `functionCallingConfig.mode`.
 *
 * - `none` → `NONE`
 * - `required` → `ANY`
 * - `auto` / object → `AUTO`
 * - `undefined` → `undefined`
 */
export function toolChoiceToGoogleMode(choice: ToolChoice | undefined): 'AUTO' | 'ANY' | 'NONE' | undefined {
  if (choice === undefined) return undefined;
  if (typeof choice === 'string') {
    if (choice === 'none') return 'NONE';
    if (choice === 'required') return 'ANY';
    return 'AUTO';
  }
  return 'ANY';
}

/**
 * Convert `ResponseFormat` → Google `responseMimeType` + `responseSchema`.
 *
 * - `json_object` → `application/json` (no schema).
 * - `json_schema` → `application/json` + normalized schema.
 */
export function responseFormatToGoogle(
  fmt: ResponseFormat | undefined,
): { responseMimeType?: string; responseSchema?: Record<string, unknown> } | undefined {
  if (fmt === undefined) return undefined;
  if (fmt.type === 'json_object') {
    return { responseMimeType: 'application/json' };
  }
  return {
    responseMimeType: 'application/json',
    responseSchema: normalizeGoogleSchema((fmt.jsonSchema as { schema?: Record<string, unknown> }).schema ?? { type: 'object', properties: {} }),
  };
}

/**
 * Build the Google `generateContent` / `streamGenerateContent` request body
 * from a `ModelRequest`.
 */
export function buildGoogleRequest(
  request: ModelRequest,
  opts: {
    model: string;
    thinkingBudget?: number;
    thinkingLevel?: string;
    safetySettings?: Array<{ category: string; threshold: string }>;
    toolCallThoughtSignatures?: ReadonlyMap<string, string>;
  },
): Record<string, unknown> {
  const contents: Record<string, unknown>[] = [];
  let systemInstruction: { parts: Array<{ text: string }> } | undefined;
  const toolNamesByCallId = new Map<string, string>();

  for (const msg of request.messages) {
    for (const toolCall of msg.toolCalls ?? []) {
      toolNamesByCallId.set(toolCall.id, toolCall.name);
    }
  }

  for (const msg of request.messages) {
    if (msg.role === 'system') {
      const text = getTextContent(msg.content);
      if (text) {
        systemInstruction ??= { parts: [] };
        systemInstruction.parts.push({ text });
      }
      continue;
    }
    contents.push({
      role: messageToGoogleRole(msg.role),
      parts: messageToGooglePart(
        msg,
        msg.toolCallId ? toolNamesByCallId.get(msg.toolCallId) : undefined,
        opts.toolCallThoughtSignatures,
      ),
    });
  }

  const tools =
    request.tools && request.tools.length > 0
      ? [{ functionDeclarations: request.tools.map(toolToGoogleFunctionDeclaration) }]
      : undefined;

  const mode = toolChoiceToGoogleMode(request.toolChoice);
  const toolConfig = mode ? { functionCallingConfig: { mode } } : undefined;

  const generationConfig: Record<string, unknown> = {};
  if (request.maxCompletionTokens !== undefined) generationConfig.maxOutputTokens = request.maxCompletionTokens;
  else if (request.maxTokens !== undefined) generationConfig.maxOutputTokens = request.maxTokens;
  if (request.temperature !== undefined) generationConfig.temperature = request.temperature;
  if (request.topP !== undefined) generationConfig.topP = request.topP;
  if (request.stopSequences?.length) generationConfig.stopSequences = request.stopSequences;
  if (request.presencePenalty !== undefined) generationConfig.presencePenalty = request.presencePenalty;
  if (request.frequencyPenalty !== undefined) generationConfig.frequencyPenalty = request.frequencyPenalty;
  if (request.seed !== undefined) generationConfig.seed = request.seed;
  const thinkingBudget = request.thinkingBudget ?? opts.thinkingBudget;
  if (thinkingBudget !== undefined) {
    generationConfig.thinkingConfig = { ...(generationConfig.thinkingConfig as Record<string, unknown>), thinkingBudget };
  }
  if (opts.thinkingLevel) {
    generationConfig.thinkingConfig = { ...(generationConfig.thinkingConfig as Record<string, unknown>), thinkingLevel: opts.thinkingLevel };
  }
  const rf = responseFormatToGoogle(request.responseFormat);
  if (rf?.responseMimeType) generationConfig.responseMimeType = rf.responseMimeType;
  if (rf?.responseSchema) generationConfig.responseSchema = rf.responseSchema;

  const body: Record<string, unknown> = { contents, generationConfig };
  if (systemInstruction) body.systemInstruction = systemInstruction;
  if (tools) body.tools = tools;
  if (toolConfig) body.toolConfig = toolConfig;
  if (opts.safetySettings?.length) body.safetySettings = opts.safetySettings;

  return body;
}

// ─────────────────────────────────────────────────────────────────────────────
// Error mapping
// ─────────────────────────────────────────────────────────────────────────────

function googleErrorToVntError(status: number, body: unknown): Error {
  const err = (body as { error?: unknown })?.error;
  const message =
    err && typeof err === 'object' && 'message' in err && typeof (err as { message?: unknown }).message === 'string'
      ? (err as { message: string }).message
      : `Upstream request failed with HTTP ${status}`;

  switch (status) {
    case 401:
      return new AuthenticationError(message);
    case 429:
      return new RateLimitError(message, isDailyGoogleQuotaError(err));
    case 400:
      return new ValidationError(message);
    case 403:
      return new PermissionDeniedError('google', message);
    case 404:
      return new NetworkError(message);
    case 500:
    case 502:
    case 503:
    case 504:
      return new NetworkError(message);
    default:
      return new NetworkError(message);
  }
}

/**
 * Google daily quota exhaustion cannot recover by retrying the same request.
 * Keep other 429 responses retryable (for example, short per-minute limits).
 */
function isDailyGoogleQuotaError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const details = (error as { details?: unknown }).details;
  let detailText = '';
  try {
    detailText = JSON.stringify(details ?? '');
  } catch {
    // Ignore non-serializable provider detail values and fall back to message.
  }
  const message = typeof (error as { message?: unknown }).message === 'string'
    ? (error as { message: string }).message
    : '';
  const text = `${message} ${detailText}`.toLowerCase();
  return /(?:per\s+day|daily)[^\n]{0,100}(?:quota|limit)|(?:quota|limit)[^\n]{0,100}(?:per\s+day|daily)|requests_per_day/.test(text);
}

/** Thrown when the Google API key is invalid or missing (HTTP 401). */
class AuthenticationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthenticationError';
  }
}

/** Thrown when the Google API quota is exhausted (HTTP 429). */
class RateLimitError extends VntError {
  constructor(message: string, dailyQuotaExceeded: boolean) {
    super(message, {
      code: dailyQuotaExceeded ? 'GOOGLE_DAILY_QUOTA_EXCEEDED' : 'GOOGLE_RATE_LIMIT',
      domain: 'llm',
      category: 'dependency',
      // The SDK circuit breaker only retries VntErrors explicitly marked as
      // retryable. A daily quota error should terminate the run immediately.
      retryable: !dailyQuotaExceeded,
    });
    this.name = 'RateLimitError';
  }
}

/** Thrown when the request is invalid (HTTP 400). */
class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

/** Thrown when the caller lacks permission (HTTP 403). */
class PermissionDeniedError extends Error {
  readonly provider: string;
  constructor(provider: string, message: string) {
    super(message);
    this.name = 'PermissionDeniedError';
    this.provider = provider;
  }
}

/** Thrown for network / upstream errors (HTTP 404, 5xx, etc.). */
class NetworkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NetworkError';
  }
}

/** Thrown when a request times out. */
class TimeoutError extends Error {
  constructor(message: string, _timeoutMs?: number) {
    super(message);
    this.name = 'TimeoutError';
  }
}

/**
 * Convert a Google `generateContent` response + `usageMetadata` into a
 * {@link ModelResponse}.
 */
function googleResponseToModelResponse(
  res: any,
  usageMetadata: any,
  provider: string,
  onToolCall?: (id: string, thoughtSignature?: string) => void,
): ModelResponse {
  const candidate = res.candidates?.[0];
  let content = '';
  const toolCalls: { id: string; name: string; args: Record<string, unknown> }[] = [];

  if (candidate?.content?.parts) {
    for (const part of candidate.content.parts) {
      if (typeof part.text === 'string') {
        content += part.text;
      } else if (part.functionCall) {
        const id = String((part.functionCall as { id?: unknown })?.id ?? `call_${crypto.randomUUID().slice(0, 8)}`);
        const thoughtSignature = typeof part.thoughtSignature === 'string'
          ? part.thoughtSignature
          : typeof part.thought_signature === 'string'
            ? part.thought_signature
            : undefined;
        toolCalls.push({
          id,
          name: String((part.functionCall as { name?: unknown })?.name ?? ''),
          args: ((part.functionCall as { args?: Record<string, unknown> })?.args) ?? {},
        });
        onToolCall?.(id, thoughtSignature);
      }
    }
  }

  const finishReason = candidate?.finishReason ? FINISH_REASON_MAP[candidate.finishReason] ?? candidate.finishReason : undefined;

  const usage = usageMetadata
    ? {
        promptTokens: usageMetadata.promptTokenCount ?? 0,
        completionTokens: usageMetadata.candidatesTokenCount ?? 0,
        totalTokens: usageMetadata.totalTokenCount,
        ...(usageMetadata.thoughtsTokenCount !== undefined ? { reasoningTokens: usageMetadata.thoughtsTokenCount } : {}),
      }
    : undefined;

  return {
    content,
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
    ...(finishReason ? { finishReason } : {}),
    ...(usage ? { usage } : {}),
    ...(typeof candidate?.finishReason === 'string'
      ? { metadata: { upstreamFinishReason: candidate.finishReason } }
      : {}),
    provider,
  };
}

/**
 * Google Generative Language API provider.
 *
 * Implements {@link ModelProvider} from `@vinhnt-sdk/schema`, calls Google
 * native `generateContent` / `streamGenerateContent` via `fetch`, maps
 * OpenAI `ModelRequest` → Google `contents/parts`/`functionDeclarations`/
 * `thinkingConfig`/`generationConfig`, parses SSE stream + `usageMetadata`,
 * and maps Google errors to `AuthenticationError`/`RateLimitError`/
 * `ValidationError`/`NetworkError`.
 */
export class GoogleModelProvider implements ModelProvider {
  readonly provider: string;
  readonly model: ModelId;
  readonly contextLimit: number | undefined;
  readonly capabilities: ModelCapabilities;
  readonly pricing?: ModelPricing | undefined;

  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly thinkingBudget: number | undefined;
  private readonly thinkingLevel: string | undefined;
  private readonly safetySettings: Array<{ category: string; threshold: string }> | undefined;
  private readonly headers: Record<string, string>;
  private readonly fetchImpl: typeof fetch;
  private readonly onWireRequest: GoogleProviderOptions['onWireRequest'];
  private readonly onWireResponse: GoogleProviderOptions['onWireResponse'];
  private readonly toolCallThoughtSignatures = new Map<string, string>();

  private rememberToolCallThoughtSignature(id: string, signature?: string): void {
    if (!signature) return;
    if (this.toolCallThoughtSignatures.size >= 4096 && !this.toolCallThoughtSignatures.has(id)) {
      const oldestId = this.toolCallThoughtSignatures.keys().next().value;
      if (oldestId) this.toolCallThoughtSignatures.delete(oldestId);
    }
    this.toolCallThoughtSignatures.set(id, signature);
  }

  constructor(opts: GoogleProviderOptions) {
    this.provider = 'google';
    this.model = (opts.defaultModel ?? 'gemini-2.5-flash') as ModelId;
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.contextLimit = opts.contextLimit;
    this.capabilities = {
      streaming: true,
      toolCalling: true,
      imageInput: false,
      thinking: true,
      structuredOutput: true,
      ...(opts.capabilities ?? {}),
    };
    this.pricing = opts.pricing;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxRetries = opts.retry?.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.baseBackoffMs = opts.retry?.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS;
    this.maxBackoffMs = opts.retry?.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
    this.thinkingBudget = opts.thinkingBudget;
    this.thinkingLevel = opts.thinkingLevel;
    this.safetySettings = opts.safetySettings;
    this.headers = {
      'content-type': 'application/json',
      'x-goog-api-key': opts.apiKey,
      ...(opts.headers ?? {}),
    };
    this.fetchImpl = opts.fetchImpl ?? ((globalThis as { fetch?: typeof fetch }).fetch!);
    this.onWireRequest = opts.onWireRequest;
    this.onWireResponse = opts.onWireResponse;
  }

  /** Non-streaming generation. */
  async generate(request: ModelRequest, signal?: AbortSignal): Promise<ModelResponse> {
    const callMetadata = getCallDiagnosticMetadata(request);
    const url = `${this.baseUrl}/models/${this.model}:generateContent`;
    const body = buildGoogleRequest(request, {
      model: this.model,
      thinkingBudget: this.thinkingBudget,
      thinkingLevel: this.thinkingLevel,
      safetySettings: this.safetySettings,
      toolCallThoughtSignatures: this.toolCallThoughtSignatures,
    });

    const res = await this.fetchWithRetry(url, {
      method: 'POST',
      headers: this.headers,
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    }, signal, callMetadata);

    if (!res.ok) {
      let body: unknown;
      try { body = await res.json(); } catch { body = await res.text(); }
      this.notifyWireResponse(url, res.status, body, callMetadata);
      throw googleErrorToVntError(res.status, body);
    }

    const data = await res.json();
    this.notifyWireResponse(url, res.status, data, callMetadata);
    return googleResponseToModelResponse(data, data.usageMetadata, this.provider, (id, signature) => {
      this.rememberToolCallThoughtSignature(id, signature);
    });
  }

  /** Streaming generation via SSE (`alt=sse`). */
  async *stream(request: ModelRequest, signal?: AbortSignal): AsyncIterable<ModelStreamEvent> {
    const callMetadata = getCallDiagnosticMetadata(request);
    const url = `${this.baseUrl}/models/${this.model}:streamGenerateContent?alt=sse`;
    const body = buildGoogleRequest(request, {
      model: this.model,
      thinkingBudget: this.thinkingBudget,
      thinkingLevel: this.thinkingLevel,
      safetySettings: this.safetySettings,
      toolCallThoughtSignatures: this.toolCallThoughtSignatures,
    });

    const res = await this.fetchWithRetry(url, {
      method: 'POST',
      headers: this.headers,
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    }, signal, callMetadata);

    if (!res.ok) {
      let body: unknown;
      try { body = await res.json(); } catch { body = await res.text(); }
      this.notifyWireResponse(url, res.status, body, callMetadata);
      throw googleErrorToVntError(res.status, body);
    }

    if (!res.body) {
      yield { type: 'error', error: 'Empty response body from upstream' };
      return;
    }

    const decoder = new TextDecoder();
    let buffer = '';
    let chunkIndex = 0;

    const emitChunk = (parsed: {
      candidates?: Array<{ content?: { parts?: Record<string, unknown>[] }; finishReason?: string }>;
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number; thoughtsTokenCount?: number };
    }): ModelStreamEvent[] => {
        this.notifyWireResponse(url, res.status, {
          ...parsed,
          streaming: true,
          chunkIndex: chunkIndex++,
        }, callMetadata);
      const response = googleResponseToModelResponse(parsed, parsed.usageMetadata, this.provider, (id, signature) => {
        this.rememberToolCallThoughtSignature(id, signature);
      });
      const events: ModelStreamEvent[] = [];

      if (parsed.candidates?.[0]?.finishReason) {
        // Use the same canonical finish-reason mapping as the non-streaming
        // path so the SDK can handle provider errors consistently.
        if (response.finishReason) {
          events.push({
            type: 'finish',
            reason: response.finishReason,
            ...(response.metadata ? { metadata: response.metadata } : {}),
          });
        }
      }
      if (response.content) {
        events.push({ type: 'text', content: response.content });
      }
      if (response.toolCalls?.length) {
        for (const tc of response.toolCalls) {
          events.push({ type: 'tool_call', id: tc.id, name: tc.name, args: tc.args as Record<string, unknown> });
        }
      }
      if (parsed.usageMetadata) {
        events.push({
          type: 'usage',
          inputTokens: parsed.usageMetadata.promptTokenCount ?? 0,
          outputTokens: parsed.usageMetadata.candidatesTokenCount ?? 0,
          ...(parsed.usageMetadata.thoughtsTokenCount !== undefined ? { reasoningTokens: parsed.usageMetadata.thoughtsTokenCount } : {}),
        });
      }
      return events;
    };

    for await (const chunk of res.body) {
      if (signal?.aborted) return;
      buffer += decoder.decode(chunk, { stream: true });

      let newlineIndex: number;
      while ((newlineIndex = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newlineIndex).replace(/\r$/, '');
        buffer = buffer.slice(newlineIndex + 1);

        if (line.startsWith('data:')) {
          const payload = line.slice(5).trimStart();
          if (payload) {
            try {
              const parsed = JSON.parse(payload) as {
                candidates?: Array<{ content?: { parts?: Record<string, unknown>[] }; finishReason?: string }>;
                usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number; thoughtsTokenCount?: number };
              };
              for (const ev of emitChunk(parsed)) {
                yield ev;
              }
            } catch {
              // ignore malformed SSE lines
            }
          }
        }
      }
    }

    if (buffer) {
      const tail = buffer.replace(/\r$/, '');
      if (tail.startsWith('data:')) {
        const payload = tail.slice(5).trimStart();
        if (payload) {
          try {
            const parsed = JSON.parse(payload) as {
              candidates?: Array<{ content?: { parts?: Record<string, unknown>[] }; finishReason?: string }>;
              usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number; thoughtsTokenCount?: number };
            };
            for (const ev of emitChunk(parsed)) {
              yield ev;
            }
          } catch {
            // ignore malformed tail
          }
        }
      }
    }

    yield { type: 'done' };
  }

  /** Approximate token count (4 chars ≈ 1 token). */
  countTokens?(text: string): number {
    return Math.ceil(text.length / 4);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Retry with backoff (provider-level; kernel CircuitBreaker is the outer owner)
  // ─────────────────────────────────────────────────────────────────────────

  private async fetchWithRetry(
    url: string,
    init: RequestInit,
    signal?: AbortSignal,
    callMetadata?: CallDiagnosticMetadata,
  ): Promise<Response> {
    let attempt = 0;
    const requestBody = typeof init.body === 'string'
      ? (() => {
          try { return JSON.parse(init.body as string) as Record<string, unknown>; } catch { return {}; }
        })()
      : {};

    for (;;) {
      let res: Response;
      try {
        this.notifyWireRequest(url, requestBody, callMetadata);
        res = await this.fetchImpl(url, { ...init, signal });
      } catch (err) {
        if (signal?.aborted) throw err;
        if (attempt >= this.maxRetries) {
          throw new TimeoutError('Upstream request', this.timeoutMs);
        }
        await this.sleep(this.computeBackoff(attempt), signal);
        attempt++;
        continue;
      }

      if (res.status < 500) {
        return res;
      }

      if (attempt >= this.maxRetries) {
        return res;
      }

      try {
        const retryBody = await res.clone().json();
        this.notifyWireResponse(url, res.status, retryBody, callMetadata);
      } catch {
        // Diagnostics must not interfere with provider retries.
      }

      await res.body?.cancel().catch(() => undefined);
      await this.sleep(this.computeBackoff(attempt), signal);
      attempt++;
    }
  }

  private notifyWireRequest(url: string, body: Record<string, unknown>, callMetadata?: CallDiagnosticMetadata): void {
    try { this.onWireRequest?.(url, body, callMetadata); } catch { /* diagnostics must not fail model calls */ }
  }

  private notifyWireResponse(
    url: string,
    status: number,
    response: unknown,
    callMetadata?: CallDiagnosticMetadata,
  ): void {
    try { this.onWireResponse?.(url, status, response, callMetadata); } catch { /* diagnostics must not fail model calls */ }
  }

  private computeBackoff(attempt: number): number {
    const growth = Math.pow(2, attempt) * this.baseBackoffMs;
    const jittered = growth * (0.9 + Math.random() * 0.2);
    return Math.min(Math.round(jittered), this.maxBackoffMs);
  }

  private sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason instanceof Error ? signal.reason : new Error('Aborted'));
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal?.reason instanceof Error ? signal.reason : new Error('Aborted'));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }
}

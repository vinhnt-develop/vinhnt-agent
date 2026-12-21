# Google Generative Language API Provider

Tài liệu toàn bộ cho `GoogleModelProvider` — adapter kết nối vinhnt-agent với **Google Generative Language API** (`generativelanguage.googleapis.com/v1beta`), hỗ trợ `generateContent` và `streamGenerateContent`.

---

## 1. Tổng quan

`GoogleModelProvider` implements `ModelProvider` từ `@vinhnt-sdk/schema`. Nó ánh xạ `ModelRequest` (format OpenAI-compatible) sang yêu cầu native của Google, gửi qua `fetch`, và parse phản hồi (SSE stream + `usageMetadata`) về `ModelResponse` / `ModelStreamEvent`.

### Đặc tính chính

| Đặc tính | Giá trị |
|----------|---------|
| Provider name | `google` |
| Base URL mặc định | `https://generativelanguage.googleapis.com/v1beta` |
| Streaming | ✅ (`streamGenerateContent?alt=sse`) |
| Tool calling | ✅ (`functionDeclarations`) |
| Structured output | ✅ (`responseMimeType` + `responseSchema`) |
| Thinking config | ✅ (`thinkingConfig.thinkingBudget` / `thinkingLevel`) |
| Safety settings | ✅ (`safetySettings`) |
| Count tokens | ✅ (xấp xỉ: 4 ký tự ≈ 1 token) |

---

## 2. Cách sử dụng

### Khởi tạo provider

```typescript
import { GoogleModelProvider } from './google-provider';

const provider = new GoogleModelProvider({
  apiKey: process.env.GOOGLE_API_KEY!,
  defaultModel: 'gemini-2.5-flash',
  thinkingBudget: 1024,
  thinkingLevel: 'MEDIUM',
  safetySettings: [
    { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_NONE' },
    { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_MEDIUM_AND_ABOVE' },
  ],
  timeoutMs: 120_000,
  retry: { maxRetries: 3, baseBackoffMs: 1000, maxBackoffMs: 30_000 },
});
```

### Gọi generate (không stream)

```typescript
const res = await provider.generate({
  provider: 'google',
  model: 'gemini-2.5-flash',
  messages: [
    { role: 'system', content: 'Bạn là trợ lý hữu ích.' },
    { role: 'user', content: 'Chào bạn!' },
  ],
  tools: [],
  temperature: 0.7,
});

console.log(res.content);      // "Chào bạn! Tôi có thể giúp gì cho bạn?"
console.log(res.provider);     // "google"
console.log(res.usage?.totalTokens); // 15
```

### Gọi stream (SSE)

```typescript
for await (const ev of provider.stream({
  provider: 'google',
  model: 'gemini-2.5-flash',
  messages: [{ role: 'user', content: 'Kể chuyện ngắn' }],
  tools: [],
})) {
  switch (ev.type) {
    case 'text': process.stdout.write(ev.content); break;
    case 'tool_call': console.log(`\n[Tool] ${ev.name}(${JSON.stringify(ev.args)})`); break;
    case 'usage': console.log(`\n[Usage] ${ev.inputTokens} in / ${ev.outputTokens} out`); break;
    case 'finish': console.log(`\n[Finish] ${ev.reason}`); break;
    case 'done': console.log('\n[Done]'); break;
  }
}
```

### Structured output (JSON mode)

```typescript
const res = await provider.generate({
  provider: 'google',
  model: 'gemini-2.5-flash',
  messages: [{ role: 'user', content: 'Trả về JSON với tên và tuổi' }],
  responseFormat: { type: 'json_object' },
  tools: [],
});
// res.content là chuỗi JSON
```

### Structured output (JSON Schema)

```typescript
const res = await provider.generate({
  provider: 'google',
  model: 'gemini-2.5-flash',
  messages: [{ role: 'user', content: 'Mô tả một người' }],
  responseFormat: {
    type: 'json_schema',
    jsonSchema: {
      name: 'Person',
      schema: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          age: { type: 'integer' },
        },
        required: ['name', 'age'],
      },
      strict: true,
    },
  },
  tools: [],
});
```

---

## 3. Tùy chọn cấu hình (`GoogleProviderOptions`)

| Trường | Kiểu | Bắt buộc | Mô tả |
|--------|------|----------|-------|
| `apiKey` | `string` | ✅ | Google API key, gửi qua header `x-goog-api-key` |
| `defaultModel` | `string` | ✅ | Model id, ví dụ `gemini-2.5-flash`, `gemini-1.5-pro` |
| `baseUrl` | `string` | ❌ | Mặc định `https://generativelanguage.googleapis.com/v1beta` |
| `contextLimit` | `number` | ❌ | Giới hạn context window |
| `capabilities` | `ModelCapabilities` | ❌ | Cờ năng lực, override default |
| `pricing` | `ModelPricing` | ❌ | Giá input/output per 1M token |
| `timeoutMs` | `number` | ❌ | Mặc định 120_000 ms |
| `retry` | `{maxRetries, baseBackoffMs, maxBackoffMs}` | ❌ | Mặc định 3 lần, backoff exhibitions |
| `thinkingBudget` | `number` | ❌ | Ngân sách token thinking (0 = tắt) |
| `thinkingLevel` | `'MINIMAL' \| 'LOW' \| 'MEDIUM' \| 'HIGH'` | ❌ | Mức độ thinking |
| `safetySettings` | `Array<{category, threshold}>` | ❌ | Cài đặt an toàn nội dung |
| `headers` | `Record<string, string>` | ❌ | Header HTTP bổ sung |
| `fetchImpl` | `typeof fetch` | ❌ | Custom fetch (testing / env không có global fetch) |

---

## 4. Schema normalization (`normalizeGoogleSchema`)

Google `function_declarations.parameters` chỉ chấp nhận **22-field OpenAPI 3.0 subset**:

```
type, format, title, description, nullable, enum, items, maxItems,
minItems, properties, required, minProperties, maxProperties, minimum,
maximum, minLength, maxLength, pattern, example, anyOf, propertyOrdering,
default
```

Tất cả field khác (dưới đây) bị **xóa hoàn toàn** ở mọi cấp độ đệ quy:

```
additionalProperties, strict, $schema, $ref, $defs, definitions, $id,
oneOf, allOf, not, const, prefixItems, uniqueItems, multipleOf,
exclusiveMinimum, exclusiveMaximum, propertyNames, unevaluatedProperties,
unevaluatedItems, dependencies, if/then/else, examples, readOnly,
writeOnly, deprecated, contentMediaType, contentEncoding, contentSchema
```

### Quy đổi đặc biệt

| Từ | Thành | Ghi chú |
|----|-------|---------|
| `oneOf` | `anyOf` | Google từ chối `oneOf` |
| `allOf` | `anyOf` | Google từ chối `allOf` |
| `const: "x"` | `enum: ["x"]` | Chỉ khi `const` là string |
| `enum: [...]` | `string[]` | Lọc giữ chỉ phần tử string |
| `type: ["string", "null"]` | `type: "string", nullable: true` | Nullable union |
| `type: "STRING"` | `type: "string"` | Lowercase cho REST-safe |
| `additionalProperties: true` | *(bị xóa)* | Từ chối ở mọi cấp độ |
| `strict: true` | *(bị xóa)* | Không nằm trong whitelist |

### Quy tắc cấu trúc

- Mỗi node phải có `type` (được suy từ `properties`→object, `items`→array, mặc định `string`).
- `items` luôn có trên node array (mặc định `{ type: "object" }`).
- Object node chỉ giữ `properties` khi non-empty.
- `additionalProperties` bị xóa hoàn toàn (boolean hay object schema).

### Ví dụ

```typescript
import { normalizeGoogleSchema } from './google-provider';

const result = normalizeGoogleSchema({
  type: 'object',
  properties: {
    name: { type: 'string', strict: true, additionalProperties: false },
  },
  oneOf: [{ type: 'string' }, { type: 'integer' }],
  additionalProperties: true,   // ← bị xóa
});

// Kết quả:
// {
//   type: 'object',
//   properties: { name: { type: 'string' } },
//   anyOf: [{ type: 'string' }, { type: 'integer' } ],
// }
```

---

## 5. Tool declaration (`toolToGoogleFunctionDeclaration`)

Chuyển `ToolDefinitionLike` thành Google `functionDeclaration`, với `parameters` được normalize qua `normalizeGoogleSchema`.

```typescript
import { toolToGoogleFunctionDeclaration } from './google-provider';

const decl = toolToGoogleFunctionDeclaration({
  id: 'weather',
  name: 'get_weather',
  description: 'Lấy thời tiết',
  function: {
    name: 'get_weather',
    description: 'Lấy thời tiết',
    parameters: {
      type: 'object',
      properties: { city: { type: 'string' } },
      required: ['city'],
      additionalProperties: true,   // ← bị xóa
    },
  },
});
// decl = { name: 'get_weather', description: 'Lấy thời tiết', parameters: {...} }
```

---

## 6. Tool choice mapping (`toolChoiceToGoogleMode`)

| `ToolChoice` | Google `functionCallingConfig.mode` |
|--------------|-------------------------------------|
| `undefined` | `undefined` (không gửi `toolConfig`) |
| `'none'` | `'NONE'` |
| `'required'` | `'ANY'` |
| `'auto'` / object | `'AUTO'` |

---

## 7. Response format mapping (`responseFormatToGoogle`)

| `ResponseFormat` | Google `responseMimeType` | `responseSchema` |
|------------------|---------------------------|------------------|
| `undefined` | *(không gửi)* | *(không gửi)* |
| `{ type: 'json_object' }` | `'application/json'` | `undefined` |
| `{ type: 'json_schema', jsonSchema }` | `'application/json'` | schema đã normalize |

---

## 8. Request body (`buildGoogleRequest`)

Tạo body cho `generateContent` / `streamGenerateContent`:

```typescript
{
  contents: [...],              // [{ role, parts: [...] }]
  generationConfig: {...},      // { maxOutputTokens, temperature, topP, ... }
  systemInstruction?: {...},    // Chỉ khi có message role 'system'
  tools?: [{ functionDeclarations: [...] }],
  toolConfig?: { functionCallingConfig: { mode } },
  safetySettings?: [...],
}
```

- `system` messages được tách ra thành `systemInstruction` (không gửi vào `contents`).
- `assistant` tool calls → `functionCall` parts (role `model`).
- `tool` results → `functionResponse` parts (role `user`).

---

## 9. Xử lý lỗi

Google HTTP status được ánh xạ sang lỗi vinhnt-sdk:

| HTTP status | Lỗi ném ra | Điều kiện |
|-------------|------------|-----------|
| 401 | `AuthenticationError` | API key không hợp lệ |
| 429 | `RateLimitError` | Giới hạn tần suất ngắn hạn có thể retry; quota theo ngày có code `GOOGLE_DAILY_QUOTA_EXCEEDED` và không retry |
| 400 | `ValidationError` | Yêu cầu không hợp lệ (schema sai, v.v.) |
| 403 | `PermissionDeniedError` | Không có quyền |
| 404 | `NetworkError` | Không tìm thấy model / endpoint |
| 500, 502, 503, 504 | `NetworkError` | Lỗi server Google |
| Mặc định | `NetworkError` | Lỗi khác |

Lỗi mạng (fetch ném exception) sau `maxRetries` lần sẽ ném `TimeoutError`.

---

## 10. Stream parsing

SSE stream từ `streamGenerateContent?alt=sse` được parse dòng `data: <json>`. Mỗi sự kiện được chuyển thành `ModelStreamEvent`:

| Sự kiện | Trường |
|---------|--------|
| `text` | `content` |
| `tool_call` | `id`, `name`, `args` |
| `usage` | `inputTokens`, `outputTokens`, `reasoningTokens?` |
| `finish` | `reason` |
| `done` | — |
| `error` | `error` |

Lines malformed trong SSE được bỏ qua (không làm gián đoạn stream).

---

## 11. Count tokens

`countTokens(text)` xấp xỉ số token theo công thức `Math.ceil(text.length / 4)` (4 ký tự ≈ 1 token). Đây là ước lượng, không phải chính xác từ Google tokenizer.

---

## 12. Cấu hình qua ProviderFactory

Trong `vinhnt-agent`, provider Google được tạo qua `ProviderFactory.buildProvider()` khi `config.provider === 'google'`. Cấu hình được đọc từ database (`provider_configs`) qua `ProviderConfigService`.

Ví dụ cấu hình trong DB:

| Trường | Giá trị ví dụ |
|--------|---------------|
| `provider` | `google` |
| `baseUrl` | `https://generativelanguage.googleapis.com/v1beta` |
| `apiKey` | `AIzaSy...` (hoặc `env:GOOGLE_API_KEY`) |
| `defaultModel` | `gemini-2.5-flash` |
| `contextLimit` | `1048576` |
| `capabilities` | `{ "streaming": true, "toolCalling": true, ... }` |

---

## 13. Test

File test: `src/infrastructure/model/google-provider.spec.ts`

Chạy:
```bash
# Chỉ test google-provider
npx jest --testPathPatterns="google-provider" --no-coverage

# Test tất cả
pnpm run test

# Typecheck
npx tsc --noEmit -p tsconfig.build.json

# Lint
pnpm run lint
```

Kết quả mong đợi: 0 errors, 0 failures.

---

## 14. Lưu ý quan trọng khi triển khai

1. **API key:** Phải cấu hình Google API key hợp lệ trong Settings → Providers,否则 sẽ nhận `AuthenticationError` (HTTP 401).
2. **Role `function`:** Google **không chấp nhận** role `function`. Các message `tool` được gửi là role `user` với `functionResponse` parts.
3. **Schema:** Tất cả tool `parameters` phải qua `normalizeGoogleSchema` trước khi gửi. `additionalProperties` bị từ chối ở mọi cấp độ.
4. **System instruction:** Được gửi riêng qua `systemInstruction`, không nằm trong `contents`.
5. **Stream:** Sử dụng `?alt=sse` endpoint cho streaming.
6. **Thinking:** `ModelRequest.thinkingBudget` được ưu tiên hơn giá trị mặc định của provider; `thinkingLevel` điều chỉnh mức độ.
7. **Output limit:** `ModelRequest.maxCompletionTokens` hoặc `maxTokens` được ánh xạ sang `generationConfig.maxOutputTokens`.

## 15. Chẩn đoán request/response

`ProviderFactory` lưu summary wire an toàn theo mặc định: model, endpoint, số lượng message/tool, độ dài nội dung, generation settings, finish reason và usage. Exact Google request/response body không được lưu nguyên văn ở chế độ mặc định. Snapshot `llm.request` của SDK là một lớp riêng, chứa request đã lắp trước provider (prompt và tool schemas), và được điều khiển bởi `LLM_CAPTURE_REQUEST_SNAPSHOTS`.

Để lưu exact Google wire body đầy đủ trong Trajectory ở môi trường debug do người vận hành kiểm soát, đặt `LLM_LOG_WIRE_BODIES=1` trước khi khởi động agent. `LLM_DEBUG_BODY=1` hoặc `LLM_DEBUG_BODY=true` tiếp tục được hỗ trợ để tương thích cấu hình cũ. Mặc định `.env.example` đặt tùy chọn wire body ở `0`.

Để điều khiển snapshot prompt/tool của SDK, đặt `LLM_CAPTURE_REQUEST_SNAPSHOTS=1` (bật) hoặc `0` (tắt). Nếu không đặt, agent bật snapshot ngoài production và tắt trong production. Hai cờ này độc lập: snapshot SDK cho biết cấu hình trước adapter; wire capture cho biết body đã gửi đến Google. Bật bất kỳ capture đầy đủ nào đều có thể lưu prompt, dữ liệu tool hoặc output nhạy cảm; chỉ bật trong môi trường được kiểm soát và tắt sau khi chẩn đoán.

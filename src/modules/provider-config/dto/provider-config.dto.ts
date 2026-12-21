import { IsString, IsNotEmpty, IsOptional, IsBoolean, IsObject, IsUrl, IsNumber, Min, ValidateNested, IsArray } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Expose, Type } from 'class-transformer';
import type { ModelCapabilities } from '@vinhnt-sdk/schema';

export class PricingDto {
  @ApiPropertyOptional({ name: 'input', type: Number, description: 'Price per 1M input tokens', example: 0.00015 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Expose({ name: 'input' })
  input?: number;

  @ApiPropertyOptional({ name: 'output', type: Number, description: 'Price per 1M output tokens', example: 0.001 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Expose({ name: 'output' })
  output?: number;

  @ApiPropertyOptional({ name: 'cacheRead', type: Number, description: 'Price per 1M cached read tokens', example: 0.000075 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Expose({ name: 'cacheRead' })
  cacheRead?: number;

  @ApiPropertyOptional({ name: 'cacheWrite', type: Number, description: 'Price per 1M cached write tokens', example: 0.00015 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Expose({ name: 'cacheWrite' })
  cacheWrite?: number;
}

class RetryOptionsDto {
  @ApiPropertyOptional({ name: 'maxRetries', type: Number, example: 3 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Expose({ name: 'maxRetries' })
  maxRetries?: number;

  @ApiPropertyOptional({ name: 'baseBackoffMs', type: Number, example: 1000 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Expose({ name: 'baseBackoffMs' })
  baseBackoffMs?: number;

  @ApiPropertyOptional({ name: 'maxBackoffMs', type: Number, example: 30000 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Expose({ name: 'maxBackoffMs' })
  maxBackoffMs?: number;

  @ApiPropertyOptional({ name: 'fixedBackoffMs', type: Number, example: 2000 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Expose({ name: 'fixedBackoffMs' })
  fixedBackoffMs?: number;

  @ApiPropertyOptional({ name: 'retryableStatuses', type: [Number], example: [408, 429, 503] })
  @IsOptional()
  @IsArray()
  @IsNumber({}, { each: true })
  @Expose({ name: 'retryableStatuses' })
  retryableStatuses?: number[];
}

export class CreateProviderConfigDto {
  @ApiProperty({ name: 'provider', type: String, description: 'Provider identifier', example: 'openai' })
  @IsString()
  @IsNotEmpty()
  @Expose({ name: 'provider' })
  provider!: string;

  @ApiProperty({ name: 'name', type: String, description: 'Config name', example: 'My OpenAI' })
  @IsString()
  @IsNotEmpty()
  @Expose({ name: 'name' })
  name!: string;

  @ApiPropertyOptional({ name: 'apiKey', type: String, description: 'API key' })
  @IsOptional()
  @IsString()
  @Expose({ name: 'apiKey' })
  apiKey?: string;

  @ApiPropertyOptional({ name: 'defaultModel', type: String, description: 'Default model ID', example: 'gpt-4o' })
  @IsOptional()
  @IsString()
  @Expose({ name: 'defaultModel' })
  defaultModel?: string;

  @ApiPropertyOptional({ name: 'contextLimit', type: Number, description: 'Context window limit', example: 128000 })
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Expose({ name: 'contextLimit' })
  contextLimit?: number;

  @ApiPropertyOptional({ name: 'capabilities', type: 'object', description: 'Model capabilities', additionalProperties: true })
  @IsOptional()
  @IsObject()
  @Expose({ name: 'capabilities' })
  capabilities?: ModelCapabilities;

  @ApiPropertyOptional({ name: 'headers', type: 'object', description: 'Custom headers', additionalProperties: true })
  @IsOptional()
  @IsObject()
  @Expose({ name: 'headers' })
  headers?: Record<string, string>;

  @ApiPropertyOptional({ name: 'timeout', type: Number, description: 'Request timeout in ms', example: 120000 })
  @IsOptional()
  @IsNumber()
  @Min(1000)
  @Expose({ name: 'timeout' })
  timeout?: number;

  @ApiPropertyOptional({ name: 'retry', type: Number, description: 'Max retries', example: 3 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Expose({ name: 'retry' })
  retry?: number;

  @ApiPropertyOptional({ name: 'authStyle', type: String, description: 'Authentication style: bearer | query | header-x-goog | header-x-api-key', example: 'bearer' })
  @IsOptional()
  @IsString()
  @Expose({ name: 'authStyle' })
  authStyle?: 'bearer' | 'query' | 'header-x-goog' | 'header-x-api-key';

  @ApiPropertyOptional({ name: 'nativeChatUrl', type: String, description: 'Override chat/completions URL per provider', example: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions' })
  @IsOptional()
  @IsString()
  @IsUrl()
  @Expose({ name: 'nativeChatUrl' })
  nativeChatUrl?: string;

  @ApiPropertyOptional({ name: 'baseUrl', type: String, description: 'Base URL for API calls', example: 'https://api.openai.com/v1' })
  @IsOptional()
  @IsString()
  @IsUrl()
  @Expose({ name: 'baseUrl' })
  baseUrl?: string;

  @ApiPropertyOptional({ name: 'configs', type: 'object', description: 'Additional config', additionalProperties: true })
  @IsOptional()
  @IsObject()
  @Expose({ name: 'configs' })
  configs?: Record<string, unknown>;

  @ApiPropertyOptional({ name: 'pricing', type: PricingDto, description: 'Pricing info (per 1M tokens)' })
  @IsOptional()
  @ValidateNested()
  @Type(() => PricingDto)
  @Expose({ name: 'pricing' })
  pricing?: PricingDto;

  @ApiPropertyOptional({ name: 'isDefault', type: Boolean, description: 'Is default provider', example: false })
  @IsOptional()
  @IsBoolean()
  @Expose({ name: 'isDefault' })
  isDefault?: boolean;
}

export class UpdateProviderConfigDto {
  @ApiPropertyOptional({ name: 'name', type: String, description: 'Config name', example: 'My OpenAI' })
  @IsOptional()
  @IsString()
  @Expose({ name: 'name' })
  name?: string;

  @ApiPropertyOptional({ name: 'apiKey', type: String, description: 'API key' })
  @IsOptional()
  @IsString()
  @Expose({ name: 'apiKey' })
  apiKey?: string;

  @ApiPropertyOptional({ name: 'defaultModel', type: String, description: 'Default model ID', example: 'gpt-4o' })
  @IsOptional()
  @IsString()
  @Expose({ name: 'defaultModel' })
  defaultModel?: string;

  @ApiPropertyOptional({ name: 'contextLimit', type: Number, description: 'Context window limit', example: 128000 })
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Expose({ name: 'contextLimit' })
  contextLimit?: number;

  @ApiPropertyOptional({ name: 'capabilities', type: 'object', description: 'Model capabilities', additionalProperties: true })
  @IsOptional()
  @IsObject()
  @Expose({ name: 'capabilities' })
  capabilities?: ModelCapabilities;

  @ApiPropertyOptional({ name: 'headers', type: 'object', description: 'Custom headers', additionalProperties: true })
  @IsOptional()
  @IsObject()
  @Expose({ name: 'headers' })
  headers?: Record<string, string>;

  @ApiPropertyOptional({ name: 'timeout', type: Number, description: 'Request timeout in ms', example: 120000 })
  @IsOptional()
  @IsNumber()
  @Min(1000)
  @Expose({ name: 'timeout' })
  timeout?: number;

  @ApiPropertyOptional({ name: 'retry', type: Number, description: 'Max retries', example: 3 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Expose({ name: 'retry' })
  retry?: number;

  @ApiPropertyOptional({ name: 'authStyle', type: String, description: 'Authentication style: bearer | query | header-x-goog | header-x-api-key', example: 'bearer' })
  @IsOptional()
  @IsString()
  @Expose({ name: 'authStyle' })
  authStyle?: 'bearer' | 'query' | 'header-x-goog' | 'header-x-api-key';

  @ApiPropertyOptional({ name: 'nativeChatUrl', type: String, description: 'Override chat/completions URL per provider', example: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions' })
  @IsOptional()
  @IsString()
  @IsUrl()
  @Expose({ name: 'nativeChatUrl' })
  nativeChatUrl?: string;

  @ApiPropertyOptional({ name: 'baseUrl', type: String, description: 'Base URL', example: 'https://api.openai.com/v1' })
  @IsOptional()
  @IsString()
  @IsUrl()
  @Expose({ name: 'baseUrl' })
  baseUrl?: string;

  @ApiPropertyOptional({ name: 'configs', type: 'object', description: 'Additional config', additionalProperties: true })
  @IsOptional()
  @IsObject()
  @Expose({ name: 'configs' })
  configs?: Record<string, unknown>;

  @ApiPropertyOptional({ name: 'pricing', type: PricingDto, description: 'Pricing info (per 1M tokens)' })
  @IsOptional()
  @ValidateNested()
  @Type(() => PricingDto)
  @Expose({ name: 'pricing' })
  pricing?: PricingDto;

  @ApiPropertyOptional({ name: 'isActive', type: Boolean, description: 'Is active', example: true })
  @IsOptional()
  @IsBoolean()
  @Expose({ name: 'isActive' })
  isActive?: boolean;

  @ApiPropertyOptional({ name: 'isDefault', type: Boolean, description: 'Is default', example: false })
  @IsOptional()
  @IsBoolean()
  @Expose({ name: 'isDefault' })
  isDefault?: boolean;
}

export class ProviderConfigResponseDto {
  @ApiProperty({ name: 'id', type: String, description: 'Config ID', example: '123e4567-e89b-12d3-a456-426614174000' })
  @Expose({ name: 'id' })
  id!: string;

  @ApiProperty({ name: 'provider', type: String, description: 'Provider identifier', example: 'openai' })
  @Expose({ name: 'provider' })
  provider!: string;

  @ApiPropertyOptional({ name: 'name', type: String, description: 'Config name', example: 'My OpenAI' })
  @Expose({ name: 'name' })
  name?: string;

  @ApiPropertyOptional({ name: 'baseUrl', type: String, description: 'Base URL', example: 'https://api.openai.com/v1' })
  @Expose({ name: 'baseUrl' })
  baseUrl?: string;

  @ApiPropertyOptional({ name: 'defaultModel', type: String, description: 'Default model ID', example: 'gpt-4o' })
  @Expose({ name: 'defaultModel' })
  defaultModel?: string;

  @ApiPropertyOptional({ name: 'contextLimit', type: Number, description: 'Context window limit', example: 128000 })
  @Expose({ name: 'contextLimit' })
  contextLimit?: number;

  @ApiPropertyOptional({ name: 'capabilities', type: 'object', description: 'Model capabilities', additionalProperties: true })
  @Expose({ name: 'capabilities' })
  capabilities?: ModelCapabilities;

  @ApiPropertyOptional({ name: 'headers', type: 'object', description: 'Custom headers', additionalProperties: true })
  @Expose({ name: 'headers' })
  headers?: Record<string, string>;

  @ApiPropertyOptional({ name: 'timeout', type: Number, description: 'Request timeout in ms', example: 120000 })
  @Expose({ name: 'timeout' })
  timeout?: number;

  @ApiPropertyOptional({ name: 'retry', type: RetryOptionsDto, description: 'Retry/backoff policy' })
  @Expose({ name: 'retry' })
  retry?: RetryOptionsDto;

  @ApiPropertyOptional({ name: 'authStyle', type: String, description: 'Authentication style', example: 'bearer' })
  @Expose({ name: 'authStyle' })
  authStyle?: 'bearer' | 'query' | 'header-x-goog' | 'header-x-api-key';

  @ApiPropertyOptional({ name: 'nativeChatUrl', type: String, description: 'Override chat/completions URL per provider', example: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions' })
  @Expose({ name: 'nativeChatUrl' })
  nativeChatUrl?: string;

  @ApiPropertyOptional({ name: 'configs', type: 'object', description: 'Additional config', additionalProperties: true })
  @Expose({ name: 'configs' })
  configs?: Record<string, unknown>;

  @ApiPropertyOptional({ name: 'pricing', type: PricingDto, description: 'Pricing info (per 1M tokens)' })
  @Expose({ name: 'pricing' })
  pricing?: PricingDto;

  @ApiPropertyOptional({ name: 'isActive', type: Boolean, description: 'Is active', example: true })
  @Expose({ name: 'isActive' })
  isActive?: boolean;

  @ApiPropertyOptional({ name: 'isDefault', type: Boolean, description: 'Is default', example: false })
  @Expose({ name: 'isDefault' })
  isDefault?: boolean;

  @ApiPropertyOptional({ name: 'hasApiKey', type: Boolean, description: 'Whether API key is configured', example: true })
  @Expose({ name: 'hasApiKey' })
  hasApiKey?: boolean;

  @ApiPropertyOptional({ name: 'createdAt', type: String, description: 'Creation timestamp (ISO 8601)', example: '2026-09-01T12:00:00.000Z' })
  @Expose({ name: 'createdAt' })
  createdAt?: string;

  @ApiPropertyOptional({ name: 'updatedAt', type: String, description: 'Last update timestamp (ISO 8601)', example: '2026-09-01T12:00:00.000Z' })
  @Expose({ name: 'updatedAt' })
  updatedAt?: string;

  @ApiPropertyOptional({ name: 'metadata', type: 'object', description: 'Extensible metadata', additionalProperties: true })
  @Expose({ name: 'metadata' })
  metadata?: Record<string, unknown>;
}

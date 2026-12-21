import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  Headers,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBody, ApiParam, ApiQuery, ApiHeader, ApiExtraModels } from '@nestjs/swagger';
import { ApiDataResponse } from '@/common/decorators';
import { formatResponse } from '@/common/helpers';
import type { ApiResponse } from '@/common/interfaces';
import { ProviderConfigService } from '../services/provider-config.service';
import {
  CreateProviderConfigDto,
  UpdateProviderConfigDto,
  ProviderConfigResponseDto,
} from '../dto/provider-config.dto';
import {
  SupportedProviderItemDto,
  ProviderModelDto,
  ProviderModelsGroupDto,
} from '../dto/supported-providers.dto';
import { PROVIDER_REGISTRY, getProviderDefinition, type ProviderDefinition } from '../providers/provider-registry';
import { resolveApiKeyRef } from '@/infrastructure/config/json-config-store';

@ApiTags('Provider Configs')
@ApiExtraModels(
  CreateProviderConfigDto,
  UpdateProviderConfigDto,
  ProviderConfigResponseDto,
  SupportedProviderItemDto,
  ProviderModelDto,
  ProviderModelsGroupDto,
)
@Controller({ path: 'providers', version: '1' })
export class ProviderConfigController {
  constructor(private readonly providerConfigService: ProviderConfigService) {}

  private missingApiKeyMessage(definition: ProviderDefinition, apiKeyRef: string | null): string {
    if (apiKeyRef && apiKeyRef.startsWith('env:')) {
      const varName = apiKeyRef.slice(4).trim();
      return (
        `No API key resolved: "${apiKeyRef}" points to environment variable ${varName}, but it is empty. ` +
        `Paste the key directly in Settings -> Providers, or define ${varName} in .env and restart the agent.`
      );
    }
    return `Missing API key for provider ${definition.name}: add it in Settings -> Providers.`;
  }

  @Get('supported')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get all supported providers' })
  @ApiDataResponse(SupportedProviderItemDto, { isArray: true })
  async getSupported(): Promise<ApiResponse<SupportedProviderItemDto[]>> {
    const providers = PROVIDER_REGISTRY.map((p) => ({
      ...p,
      hasApiKey: false,
      isAvailable: true,
    }));
    return formatResponse.array(SupportedProviderItemDto, providers, 'Supported providers retrieved successfully.');
  }

  @Get('all-models')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get models for all configured providers' })
  @ApiDataResponse(ProviderModelsGroupDto, { isArray: true })
  async getAllProviderModels(): Promise<ApiResponse<ProviderModelsGroupDto[]>> {
    const configs = await this.providerConfigService.findAll();
    const results: ProviderModelsGroupDto[] = [];

    for (const config of configs) {
      const definition = getProviderDefinition(config.provider);
      if (!definition) continue;

      const url = config.baseUrl || definition.defaultBaseUrl;

      try {
        if (definition.requiresApiKey && !config.hasApiKey) {
          results.push({
            provider: config.provider,
            providerName: definition.name,
            configured: true,
            isActive: config.isActive,
            models: [],
            error: this.missingApiKeyMessage(definition, config.apiKeyRef),
          });
          continue;
        }

        const { models, error } = await this.providerConfigService.fetchModels(
          config.provider,
          url,
          config.apiKey ?? undefined,
          config.authStyle ?? undefined,
        );

        results.push({
          provider: config.provider,
          providerName: definition.name,
          configured: true,
          isActive: config.isActive,
          models: models.map((m) => ({
            id: m.id,
            name: m.name ?? m.id,
            contextWindow: m.contextWindow,
            maxOutputTokens: m.maxOutputTokens,
            capabilities: m.capabilities,
          })),
          error,
        });
      } catch (error) {
        results.push({
          provider: config.provider,
          providerName: definition.name,
          configured: true,
          isActive: config.isActive,
          models: [],
          error: `Failed to fetch models: ${error}`,
        });
      }
    }

    return formatResponse.array(ProviderModelsGroupDto, results, 'Provider models retrieved successfully.');
  }

  @Get(':provider/models')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get models for a provider' })
  @ApiQuery({ name: 'baseUrl', required: false, type: String })
  @ApiHeader({ name: 'x-api-key', required: false, description: 'Provider API key' })
  @ApiDataResponse(ProviderModelDto, { isArray: true })
  async getProviderModels(
    @Param('provider') provider: string,
    @Query('baseUrl') baseUrl?: string,
    @Headers('x-api-key') apiKey?: string,
  ): Promise<ApiResponse<ProviderModelDto[]>> {
    const definition = getProviderDefinition(provider);
    if (!definition) {
      return formatResponse.array(ProviderModelDto, [], 'Unknown provider.');
    }

    const url = baseUrl || definition.defaultBaseUrl;

    try {
      const headerKey = apiKey ? resolveApiKeyRef(apiKey) : null;
      const stored = headerKey ? null : await this.providerConfigService.findSingleByProvider(provider);
      const effectiveKey = headerKey ?? stored?.apiKey ?? null;

      if (definition.requiresApiKey && !effectiveKey) {
        const ref = headerKey === null && apiKey ? apiKey : stored?.apiKeyRef ?? null;
        return formatResponse.array(ProviderModelDto, [], this.missingApiKeyMessage(definition, ref));
      }

      const { models, error } = await this.providerConfigService.fetchModels(provider, url, effectiveKey ?? undefined, definition.authStyle);

      if (error) {
        return formatResponse.array(ProviderModelDto, [], error);
      }

      return formatResponse.array(
        ProviderModelDto,
        models.map((m) => ({
          id: m.id,
          name: m.name ?? m.id,
          contextWindow: m.contextWindow,
          maxOutputTokens: m.maxOutputTokens,
          capabilities: m.capabilities,
        })),
        'Models retrieved successfully.',
      );
    } catch (error) {
      return formatResponse.array(ProviderModelDto, [], `Failed to fetch models: ${error}`);
    }
  }

  @Get()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'List provider configs' })
  @ApiDataResponse(ProviderConfigResponseDto, { isArray: true })
  async findAll(): Promise<ApiResponse<ProviderConfigResponseDto[]>> {
    const configs = await this.providerConfigService.findAll();
    return formatResponse.array(ProviderConfigResponseDto, configs, 'Provider configs retrieved successfully.');
  }

  @Get(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get provider config by ID' })
  @ApiParam({ name: 'id', type: 'string' })
  @ApiDataResponse(ProviderConfigResponseDto)
  async findById(@Param('id') id: string): Promise<ApiResponse<ProviderConfigResponseDto>> {
    const config = await this.providerConfigService.findById(id);
    return formatResponse.single(ProviderConfigResponseDto, config, 'Provider config retrieved successfully.');
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create provider config' })
  @ApiBody({ type: CreateProviderConfigDto })
  @ApiDataResponse(ProviderConfigResponseDto)
  async create(@Body() dto: CreateProviderConfigDto): Promise<ApiResponse<ProviderConfigResponseDto>> {
    const config = await this.providerConfigService.create(dto);
    return formatResponse.single(ProviderConfigResponseDto, config, 'Provider config created successfully.');
  }

  @Put(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update provider config' })
  @ApiParam({ name: 'id', type: 'string' })
  @ApiBody({ type: UpdateProviderConfigDto })
  @ApiDataResponse(ProviderConfigResponseDto)
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateProviderConfigDto,
  ): Promise<ApiResponse<ProviderConfigResponseDto>> {
    const config = await this.providerConfigService.update(id, dto);
    return formatResponse.single(ProviderConfigResponseDto, config, 'Provider config updated successfully.');
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete provider config' })
  @ApiParam({ name: 'id', type: 'string' })
  @ApiDataResponse(null)
  async remove(@Param('id') id: string): Promise<ApiResponse<null>> {
    await this.providerConfigService.softDelete(id);
    return formatResponse.single(null, null, 'Provider config deleted successfully.');
  }
}

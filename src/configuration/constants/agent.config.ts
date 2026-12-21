import { registerAs } from '@nestjs/config';

function safeJsonParse<T>(value: string | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function safeNumber(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export const agentConfig = registerAs('agent', () => ({
  workspaceRoot: process.env.AGENT_WORKSPACE_ROOT || '.',
  // Only set a seed when the env var is EXPLICITLY present: hardcoded
  // fallbacks here would silently override DEFAULT_SETTINGS on reset (they
  // already drifted once: 30/4096/128000 vs 100/32768/model-aware).
  maxSteps: process.env.AGENT_MAX_STEPS ? parseInt(process.env.AGENT_MAX_STEPS, 10) : undefined,
  maxTokens: process.env.AGENT_MAX_TOKENS ? parseInt(process.env.AGENT_MAX_TOKENS, 10) : undefined,
  stepTimeout: process.env.AGENT_STEP_TIMEOUT ? parseInt(process.env.AGENT_STEP_TIMEOUT, 10) : undefined,
  doomLoopThreshold: process.env.AGENT_DOOM_LOOP_THRESHOLD ? parseInt(process.env.AGENT_DOOM_LOOP_THRESHOLD, 10) : undefined,
  thinkingBudget: process.env.AGENT_THINKING_BUDGET ? parseInt(process.env.AGENT_THINKING_BUDGET, 10) : undefined,
  // P4.6: seed kernel-settings defaults (Settings UI overrides env; env
  // overrides the literal fallbacks below). Previously unregistered →
  // configService.get('agent.temperature') always returned the fallback.
  temperature: process.env.AGENT_TEMPERATURE ? safeNumber(process.env.AGENT_TEMPERATURE, 0.7) : undefined,
  topP: process.env.AGENT_TOP_P ? safeNumber(process.env.AGENT_TOP_P, 1.0) : undefined,
  // Kill switch: AGENT_AUTO_APPROVAL=false forces ask for every run regardless
  // of permissionMode. Otherwise the kernel setting permissionMode (default
  // "ask"; composer can override per run with "edit"/"full") decides.
  autoApproval: process.env.AGENT_AUTO_APPROVAL !== 'false',
  // Approval wait timeout — independent of stale-run threshold (5 min).
  // Unanswered dialog fails the tool after this window (default 2 min).
  approvalTimeoutMs: parseInt(process.env.AGENT_APPROVAL_TIMEOUT_MS || '120000', 10),
  // VNT-322: env seeds for the editable Agent runtime settings.
  browseRoots: process.env.AGENT_BROWSE_ROOTS || '',
  browseHome: process.env.AGENT_BROWSE_HOME || '',
  elicitTimeoutMs: process.env.AGENT_ELICIT_TIMEOUT_MS || '',
  maxKernelCacheSize: parseInt(process.env.AGENT_MAX_KERNEL_CACHE_SIZE || '50', 10),
  globalPermissionRules: safeJsonParse<Record<string, string | Record<string, string>> | undefined>(
    process.env.AGENT_PERMISSION_RULES,
    undefined,
  ),
  permissionRiskDefaults: safeJsonParse<Record<string, string> | undefined>(
    process.env.AGENT_PERMISSION_RISK_DEFAULTS,
    undefined,
  ),
  // P6.4: OTLP/HTTP traces endpoint seed — '' = run-span export disabled.
  otlpEndpoint: process.env.AGENT_OTLP_ENDPOINT || '',
  // P7.1: ContextBudget.maxContextTokens seed (0 = model-aware).
  maxContextTokens: process.env.AGENT_MAX_CONTEXT_TOKENS ? parseInt(process.env.AGENT_MAX_CONTEXT_TOKENS, 10) : undefined,
}));

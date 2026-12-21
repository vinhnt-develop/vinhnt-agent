/**
 * Decide whether SDK `llm.request` events should include full prompt/tool
 * snapshots. This is deliberately independent from exact provider wire-body
 * capture (`LLM_LOG_WIRE_BODIES`).
 */
export function shouldCaptureRequestSnapshot(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (env.LLM_CAPTURE_REQUEST_SNAPSHOTS === '1') return true;
  if (env.LLM_CAPTURE_REQUEST_SNAPSHOTS === '0') return false;
  return env.NODE_ENV !== 'production';
}

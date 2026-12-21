import { shouldCaptureRequestSnapshot } from './request-snapshot-policy';

describe('shouldCaptureRequestSnapshot', () => {
  it('defaults to enabled outside production', () => {
    expect(shouldCaptureRequestSnapshot({ NODE_ENV: 'development' })).toBe(true);
    expect(shouldCaptureRequestSnapshot({ NODE_ENV: 'test' })).toBe(true);
  });

  it('defaults to disabled in production', () => {
    expect(shouldCaptureRequestSnapshot({ NODE_ENV: 'production' })).toBe(false);
  });

  it('honors explicit 1/0 overrides in either environment', () => {
    expect(shouldCaptureRequestSnapshot({ NODE_ENV: 'production', LLM_CAPTURE_REQUEST_SNAPSHOTS: '1' })).toBe(true);
    expect(shouldCaptureRequestSnapshot({ NODE_ENV: 'development', LLM_CAPTURE_REQUEST_SNAPSHOTS: '0' })).toBe(false);
  });

  it('uses the environment default for unsupported override values', () => {
    expect(shouldCaptureRequestSnapshot({ NODE_ENV: 'production', LLM_CAPTURE_REQUEST_SNAPSHOTS: 'true' })).toBe(false);
    expect(shouldCaptureRequestSnapshot({ NODE_ENV: 'development', LLM_CAPTURE_REQUEST_SNAPSHOTS: 'true' })).toBe(true);
  });
});

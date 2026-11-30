import { describe, expect, it } from 'vitest';
import { envFor, isCredentialFailure, isRateLimitRejection, isSuccess } from './credentials.ts';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';

describe('envFor', () => {
  it('strips every provider variable for the subscription credential', () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    process.env.ANTHROPIC_BASE_URL = 'https://example.com';
    const env = envFor('subscription');
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_BASE_URL;

    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(env.ANTHROPIC_BASE_URL).toBeUndefined();
    expect(env.CLAUDE_CODE_USE_BEDROCK).toBeUndefined();
    expect(env.CLAUDE_CODE_USE_VERTEX).toBeUndefined();
  });

  it('leaves the environment untouched for the api credential', () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    const env = envFor('api');
    expect(env.ANTHROPIC_API_KEY).toBe('sk-test');
    delete process.env.ANTHROPIC_API_KEY;
  });
});

function assistantMessage(overrides: Partial<Extract<SDKMessage, { type: 'assistant' }>>): SDKMessage {
  return {
    type: 'assistant',
    message: { role: 'assistant', content: [] },
    parent_tool_use_id: null,
    session_id: 'test',
    ...overrides,
  } as SDKMessage;
}

describe('isRateLimitRejection', () => {
  it('matches an assistant message with a rate_limit error', () => {
    expect(isRateLimitRejection(assistantMessage({ error: 'rate_limit' } as never))).toBe(true);
  });

  it('does not match an ordinary assistant message', () => {
    expect(isRateLimitRejection(assistantMessage({}))).toBe(false);
  });
});

describe('isCredentialFailure', () => {
  it('matches known account-shaped errors', () => {
    expect(isCredentialFailure(assistantMessage({ error: 'authentication_failed' } as never))).toBe(true);
    expect(isCredentialFailure(assistantMessage({ error: 'billing_error' } as never))).toBe(true);
  });

  it('does not treat a rate limit as a credential failure', () => {
    expect(isCredentialFailure(assistantMessage({ error: 'rate_limit' } as never))).toBe(false);
  });
});

describe('isSuccess', () => {
  it('requires both subtype success and is_error false', () => {
    expect(isSuccess({ subtype: 'success', is_error: false })).toBe(true);
    expect(isSuccess({ subtype: 'success', is_error: true })).toBe(false);
    expect(isSuccess({ subtype: 'error_max_turns', is_error: false })).toBe(false);
  });
});

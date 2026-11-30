import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';

import { anthropicKey } from '../config.ts';

/**
 * The one place that decides which credential a query() call spends.
 *
 * The Agent SDK is the same engine as Claude Code, and the CLI it spawns
 * prefers an API key over the Keychain OAuth credentials whenever both are
 * reachable. dotenv puts ANTHROPIC_API_KEY into process.env, and the
 * subprocess inherits process.env by default — so without this, every
 * enrichment pass, sort and constellation-naming call would bill per token
 * for no reason. Withholding that one variable from the subprocess is the
 * entire mechanism: the CLI falls through to the subscription.
 *
 * Consequence worth knowing: the server has to run as the logged-in macOS
 * user, because that is whose Keychain holds `Claude Code-credentials`. A
 * container, another user, or a headless box has nothing to fall through to.
 */

export type Credential = 'subscription' | 'api';

/**
 * Any one of these left in the subprocess environment silently redirects
 * billing, so 'subscription' strips the whole family rather than just the
 * key — a stray ANTHROPIC_BASE_URL is as much a leak as the key itself.
 */
const PROVIDER_VARS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
] as const;

export function envFor(credential: Credential): Record<string, string | undefined> {
  const env = { ...process.env };
  if (credential === 'api') return env;
  for (const name of PROVIDER_VARS) delete env[name];
  return env;
}

/** Whether the reserve tank has anything in it. */
export function apiFallbackAvailable(): boolean {
  return anthropicKey() !== null;
}

/** Manual override, for proving the API path still works. Not a user-facing knob. */
export function forcedCredential(): Credential | null {
  const value = process.env.POCKET_CREDENTIAL?.trim();
  return value === 'api' || value === 'subscription' ? value : null;
}

/**
 * The subscription window turned this request away. Two shapes mean the same
 * thing: a standalone rate_limit_event whose status is 'rejected', and an
 * assistant message carrying the 'rate_limit' error.
 */
export function isRateLimitRejection(message: SDKMessage): boolean {
  if (message.type === 'rate_limit_event') return message.rate_limit_info.status === 'rejected';
  if (message.type === 'assistant') return message.error === 'rate_limit';
  return false;
}

/**
 * Errors meaning "this machine's subscription credential is not usable"
 * rather than "the request had a problem" — account- and auth-shaped, not
 * rate-shaped. Deliberately excludes 'overloaded', 'server_error' and the
 * like: those are not credential-shaped, so retrying on the API key would
 * likely fail identically and spend the reserve tank for nothing.
 */
const CREDENTIAL_FAILURE_ERRORS = new Set([
  'authentication_failed',
  'oauth_org_not_allowed',
  'account_on_hold',
  'billing_error',
]);

export function isCredentialFailure(message: SDKMessage): boolean {
  return message.type === 'assistant'
    && message.error !== undefined
    && CREDENTIAL_FAILURE_ERRORS.has(message.error);
}

/**
 * A result's `subtype` alone does not mean the turn succeeded: `subtype:
 * 'success'` can still carry `is_error: true`. The "Not logged in - please run
 * /login" case is exactly this, with the login prompt sitting in `.result`
 * where reply text would normally be.
 */
export function isSuccess<T extends { subtype: string; is_error: boolean }>(
  result: T,
): result is T & { subtype: 'success' } {
  return result.subtype === 'success' && !result.is_error;
}

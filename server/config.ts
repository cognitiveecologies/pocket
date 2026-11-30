/**
 * Every optional capability in one place. Nothing here throws: a missing key
 * degrades one feature rather than stopping the app, and `/api/health`
 * reports what is actually wired.
 */

export function anthropicKey(): string | null {
  return process.env.ANTHROPIC_API_KEY?.trim() || null;
}

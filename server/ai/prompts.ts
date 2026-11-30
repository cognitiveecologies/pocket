/**
 * Small shared fragments for the AI layer's system prompts, plus the one
 * helper every JSON-returning call needs: Claude's reply sometimes wraps
 * JSON in a code fence or a sentence, so this pulls out the object rather
 * than trusting the whole string to parse.
 */

export const POCKET_VOICE = `You are helping organize Pocket, a personal repository of ideas, thoughts and
scraps — separate from the user's to-do list. Nothing here is a task; everything
is raw material they might use someday. Be precise and unsentimental: your job
is to make things findable, not to comment on them.`;

/** A human-readable explanation for a failed run, shared by every route that streams an AI call's result. */
export function describeRunError(subtype: string | undefined): string {
  if (subtype === 'error_rate_limited') return 'The subscription is rate-limited right now — try again in a bit.';
  if (subtype === 'error_not_authenticated') return 'Not logged in to Claude on this Mac — run `claude /login` in a terminal.';
  return 'That did not come back with a result — try again.';
}

export function extractJson<T>(text: string): T | null {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : trimmed;
  const start = candidate.search(/[[{]/);
  if (start === -1) return null;
  // Walk from the first brace/bracket to its match, so trailing prose after
  // the JSON (a common model habit) doesn't break JSON.parse.
  const open = candidate[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let end = -1;
  for (let i = start; i < candidate.length; i++) {
    if (candidate[i] === open) depth++;
    else if (candidate[i] === close) {
      depth--;
      if (depth === 0) { end = i; break; }
    }
  }
  if (end === -1) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1)) as T;
  } catch {
    return null;
  }
}

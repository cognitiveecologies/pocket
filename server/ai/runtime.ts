import { query, type Options, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';

import * as store from '../store.ts';
import type { RunPurpose } from '../../shared/types.ts';
import {
  apiFallbackAvailable, envFor, forcedCredential, isCredentialFailure,
  isRateLimitRejection, isSuccess, type Credential,
} from './credentials.ts';

/**
 * The one place that calls query(). Ported from School's
 * server/agents/runtime.ts, minus the per-class session/resume machinery:
 * every Pocket AI call (enrich a scrap, run a sort, name a constellation) is
 * a fresh, independent conversation, so there is no thread to resume.
 *
 * It is also the one place that decides whether a rejected request may retry
 * on the API key. Callers opt in explicitly; nothing spends money by default.
 */

export interface RuntimeEvent {
  type: 'text' | 'tool_call' | 'result';
  text?: string;
  toolName?: string;
  toolInput?: unknown;
  resultSubtype?: string;
  resultText?: string;
  credential?: Credential;
}

/** The only image types the Messages API accepts inline. */
export type AnthropicImageMime = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

export interface ImageInput {
  mediaType: AnthropicImageMime;
  base64: string;
}

/** Narrows an arbitrary upload mime (heic, bmp, ...) to a type the API accepts, defaulting to PNG. */
export function toAnthropicImageMime(mime: string): AnthropicImageMime {
  if (mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/gif' || mime === 'image/webp') return mime;
  if (mime === 'image/jpg') return 'image/jpeg';
  return 'image/png';
}

export interface RunAgentOptions {
  purpose: RunPurpose;
  prompt: string;
  /** Attaches images alongside the text prompt — used for describing a pasted screenshot. */
  images?: ImageInput[];
  systemPrompt: string;
  model?: string;
  mcpServers?: Options['mcpServers'];
  allowedTools?: string[];
  maxTurns?: number;
  allowApiFallback?: boolean;
}

/** Builds the single-turn async iterable query() needs when images are attached. */
async function* onceWithImages(text: string, images: ImageInput[]) {
  yield {
    type: 'user' as const,
    message: {
      role: 'user' as const,
      content: [
        { type: 'text' as const, text },
        ...images.map((img) => ({
          type: 'image' as const,
          source: { type: 'base64' as const, media_type: img.mediaType, data: img.base64 },
        })),
      ],
    },
    parent_tool_use_id: null,
  };
}

export async function* runAgent(opts: RunAgentOptions): AsyncGenerator<RuntimeEvent> {
  const allowApiFallback = opts.allowApiFallback ?? false;
  let credential: Credential = forcedCredential() ?? 'subscription';
  let sawText = false;

  // One outer loop rather than recursion: at most one retry ever happens,
  // because the second pass always runs as 'api' and so cannot satisfy the
  // fallback condition below.
  for (;;) {
    const options: Options = {
      model: opts.model ?? 'claude-sonnet-4-5',
      systemPrompt: { type: 'preset', preset: 'claude_code', append: opts.systemPrompt },
      tools: [],
      mcpServers: opts.mcpServers ?? {},
      allowedTools: opts.allowedTools ?? [],
      maxTurns: opts.maxTurns ?? 15,
      env: envFor(credential),
    };

    let finalResult: Extract<SDKMessage, { type: 'result' }> | null = null;
    let apiKeySource: string | undefined;
    let rejected = false;
    let credentialFailure = false;
    let caughtError: Error | null = null;

    const prompt = opts.images && opts.images.length > 0
      ? onceWithImages(opts.prompt, opts.images)
      : opts.prompt;

    try {
      for await (const message of query({ prompt, options })) {
        const typed = message as SDKMessage;

        if (typed.type === 'system' && typed.subtype === 'init') {
          apiKeySource = typed.apiKeySource;
        }

        if (typed.type === 'assistant') {
          if (isRateLimitRejection(typed)) rejected = true;
          if (isCredentialFailure(typed)) credentialFailure = true;

          if (!typed.error) {
            for (const block of typed.message.content) {
              if (block.type === 'text' && block.text) {
                sawText = true;
                yield { type: 'text', text: block.text };
              }
              if (block.type === 'tool_use') {
                yield { type: 'tool_call', toolName: block.name, toolInput: block.input };
              }
            }
          }
        }

        if (typed.type === 'rate_limit_event' && isRateLimitRejection(typed)) rejected = true;
        if (typed.type === 'result') finalResult = typed;
      }
    } catch (error) {
      caughtError = error as Error;
    }

    const subscriptionUnusable = rejected || credentialFailure;

    const resultSubtype = finalResult
      ? isSuccess(finalResult)
        ? finalResult.subtype
        : credentialFailure ? 'error_not_authenticated'
        : rejected ? 'error_rate_limited'
        : finalResult.subtype
      : null;

    if (finalResult) {
      store.recordRun(opts.purpose, credential, apiKeySource ?? null, resultSubtype, finalResult.total_cost_usd);
    }

    const shouldFallBack = subscriptionUnusable
      && !sawText
      && credential === 'subscription'
      && allowApiFallback
      && apiFallbackAvailable();

    if (shouldFallBack) {
      credential = 'api';
      continue;
    }

    if (finalResult) {
      yield {
        type: 'result',
        resultText: isSuccess(finalResult) ? finalResult.result : '',
        resultSubtype: resultSubtype!,
        credential,
      };
    } else if (subscriptionUnusable) {
      yield {
        type: 'result',
        resultText: '',
        resultSubtype: credentialFailure ? 'error_not_authenticated' : 'error_rate_limited',
        credential,
      };
    } else if (caughtError) {
      throw caughtError;
    }

    break;
  }
}

/**
 * Runs an agent turn to completion and returns only its final result text —
 * for callers (enrichment, constellation naming) that want plain JSON back,
 * not a live stream. Tool calls, if any, still fire during the run.
 */
export async function runAgentOnce(opts: RunAgentOptions): Promise<{ text: string; ok: boolean }> {
  let resultText = '';
  let ok = false;
  for await (const event of runAgent(opts)) {
    if (event.type === 'result') {
      resultText = event.resultText ?? '';
      ok = event.resultSubtype === 'success';
    }
  }
  return { text: resultText, ok };
}

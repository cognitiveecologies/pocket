/**
 * Fetches title, description and a short excerpt for a pasted URL. Called
 * fire-and-forget from the capture route: the scrap row is saved first with
 * the bare URL as its body, and this fills it in a moment later, so pasting a
 * link never blocks on the network.
 */

export interface LinkMeta {
  title: string | null;
  description: string | null;
  excerpt: string | null;
}

const URL_ONLY = /^https?:\/\/\S+$/i;

export function isBareUrl(text: string): boolean {
  return URL_ONLY.test(text.trim());
}

export async function fetchLinkMeta(url: string): Promise<LinkMeta> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; PocketBot/1.0)' },
    });
    clearTimeout(timeout);
    if (!res.ok) return { title: null, description: null, excerpt: null };

    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.includes('text/html')) return { title: null, description: null, excerpt: null };

    // Cap how much HTML we read — a title and description live near the top
    // of <head>, and reading a whole page for that would be wasteful.
    const html = await readCapped(res, 200_000);

    const title = firstMatch(html, /<title[^>]*>([^<]*)<\/title>/i)
      ?? firstMatch(html, /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']*)["']/i);
    const description = firstMatch(html, /<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i)
      ?? firstMatch(html, /<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']*)["']/i);

    const excerpt = extractExcerpt(html);

    return {
      title: title ? decodeEntities(title.trim()).slice(0, 300) : null,
      description: description ? decodeEntities(description.trim()).slice(0, 500) : null,
      excerpt,
    };
  } catch {
    return { title: null, description: null, excerpt: null };
  }
}

async function readCapped(res: Response, maxBytes: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return await res.text();
  const decoder = new TextDecoder();
  let out = '';
  let read = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    read += value.byteLength;
    out += decoder.decode(value, { stream: true });
    if (read >= maxBytes) {
      reader.cancel().catch(() => {});
      break;
    }
  }
  return out;
}

function firstMatch(html: string, re: RegExp): string | null {
  return html.match(re)?.[1] ?? null;
}

function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ');
}

/** A rough readable excerpt: strip tags/scripts, collapse whitespace, cap length. */
function extractExcerpt(html: string): string | null {
  const withoutScripts = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ');
  const text = withoutScripts.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return decodeEntities(text).slice(0, 1000);
}

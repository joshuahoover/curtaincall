import { XMLParser } from 'fast-xml-parser';
import {
  AdapterResult,
  ParsedFeedItem,
  ParsedFeedResult,
  SourceAdapter,
  SubrequestBudget,
} from '../domain/types';

const MAX_FEED_BYTES = 1_048_576; // 1 MB
const MAX_REDIRECTS = 3;
const FEED_TIMEOUT_MS = 5000;
const MAX_ATTRIBUTION_LEN = 240;

const BLOCKED_HOSTNAMES = new Set(['localhost', 'localhost.localdomain']);

function isPrivateOrBlockedIp(hostname: string): boolean {
  const clean = hostname.replace(/^\[|\]$/g, '').toLowerCase();

  // Check IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (clean.startsWith('::ffff:')) {
    return true;
  }

  // IPv6 literal checks
  if (clean.includes(':')) {
    if (
      clean === '::' ||
      clean === '::1' ||
      clean.startsWith('fe8') ||
      clean.startsWith('fe9') ||
      clean.startsWith('fea') ||
      clean.startsWith('feb') ||
      clean.startsWith('fc') ||
      clean.startsWith('fd')
    ) {
      return true;
    }
    // Reject all raw IPv6 literals to avoid obfuscated internal targets
    return true;
  }

  // IPv4 literal check (reject private, loopback, link-local, 0.0.0.0/8, CGNAT, or raw IP literals)
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(clean)) {
    const parts = clean.split('.').map(Number);
    const [a, b] = parts;
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b !== undefined && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b !== undefined && b >= 64 && b <= 127)
    ) {
      return true;
    }
    // Reject raw IPv4 literals altogether for RSS feeds
    return true;
  }

  // Obfuscated numeric/hex hostnames (e.g. 2130706433 or 0x7f000001)
  if (/^(0x[0-9a-f]+|\d+)$/i.test(clean)) {
    return true;
  }

  return false;
}

export function validateFeedUrl(
  rawUrl: string,
): { ok: true; url: URL } | { ok: false; error: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: 'Invalid URL format' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Feed URL must use https://' };
  }

  if (parsed.port !== '' && parsed.port !== '443') {
    return { ok: false, error: 'Feed URL must use default HTTPS port 443' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Feed URL must not embed credentials' };
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    !host.includes('.')
  ) {
    return { ok: false, error: 'Feed hostname is not allowed' };
  }

  if (isPrivateOrBlockedIp(host)) {
    return { ok: false, error: 'IP literals and private addresses are not allowed' };
  }

  return { ok: true, url: parsed };
}

export function sanitizeItemUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') return null;
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.toString();
  } catch {
    return null;
  }
}

export function stripHtml(input: string): string {
  return input
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function truncateAttribution(text: string): string {
  const clean = stripHtml(text);
  if (clean.length <= MAX_ATTRIBUTION_LEN) return clean;
  return `${clean.slice(0, MAX_ATTRIBUTION_LEN - 3).trimEnd()}...`;
}

export function normalizeTitleForMatch(title: string): string {
  return title
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Extracts quoted title phrases from feed item title + snippet for deterministic matching.
 */
export function extractQuotedCandidates(text: string): string[] {
  const candidates = new Set<string>();
  const patterns = [
    /"([^"\n]{2,80})"/g,
    /“([^”\n]{2,80})”/g,
    /(?:^|[\s(,])'([^'\n]{2,80})'(?:[\s).,!?:;]|$)/g,
    /‘([^’\n]{2,80})’/g,
  ];

  for (const regex of patterns) {
    let m: RegExpExecArray | null;
    while ((m = regex.exec(text)) !== null) {
      const phrase = m[1]?.trim();
      if (phrase && phrase.length >= 2 && phrase.length <= 80) {
        candidates.add(phrase);
      }
    }
  }

  return [...candidates];
}

function asArray(val: unknown): unknown[] {
  if (val === undefined || val === null) return [];
  return Array.isArray(val) ? val : [val];
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' ? (val as Record<string, unknown>) : null;
}

function extractText(val: unknown): string {
  if (typeof val === 'string') return val;
  if (typeof val === 'number') return String(val);
  const rec = asRecord(val);
  if (rec && typeof rec['#text'] === 'string') return rec['#text'];
  return '';
}

function extractAtomLink(linkField: unknown): string | null {
  for (const l of asArray(linkField)) {
    if (typeof l === 'string') {
      const safe = sanitizeItemUrl(l);
      if (safe) return safe;
    } else {
      const rec = asRecord(l);
      if (rec) {
        const rel = rec['@_rel'];
        const href = rec['@_href'];
        if ((rel === undefined || rel === 'alternate') && typeof href === 'string') {
          const safe = sanitizeItemUrl(href);
          if (safe) return safe;
        }
      }
    }
  }
  return null;
}

export function parseFeedXml(xmlText: string): AdapterResult<ParsedFeedItem[]> {
  if (/<!\s*(DOCTYPE|ENTITY)\b/i.test(xmlText)) {
    return {
      status: 'schema_error',
      error: 'XML feed rejected: DOCTYPE/ENTITY declarations are forbidden',
    };
  }

  let doc: Record<string, unknown>;
  try {
    const parser = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: '@_',
      processEntities: true,
      allowBooleanAttributes: true,
    });
    doc = parser.parse(xmlText) as Record<string, unknown>;
  } catch (err) {
    return {
      status: 'schema_error',
      error: err instanceof Error ? err.message : 'Malformed XML feed',
    };
  }

  const items: ParsedFeedItem[] = [];

  // RSS 2.0
  const rss = asRecord(doc.rss);
  const channel = rss ? asRecord(rss.channel) : null;
  if (channel) {
    for (const raw of asArray(channel.item)) {
      const rawItem = asRecord(raw);
      if (!rawItem) continue;
      const title = stripHtml(extractText(rawItem.title));
      const link = sanitizeItemUrl(extractText(rawItem.link));
      const guid = extractText(rawItem.guid).trim() || link || title;
      if (!title || !link || !guid) continue;

      const rawDesc =
        extractText(rawItem['itunes:summary']) ||
        extractText(rawItem.description) ||
        extractText(rawItem['content:encoded']) ||
        title;

      const shortAttribution = truncateAttribution(rawDesc);
      const publishedRaw = extractText(rawItem.pubDate).trim();
      const parsedDate = publishedRaw ? new Date(publishedRaw) : null;
      const publishedAt =
        parsedDate && !Number.isNaN(parsedDate.getTime())
          ? parsedDate.toISOString()
          : null;

      items.push({
        guid,
        url: link,
        title,
        shortAttribution,
        publishedAt,
        candidateTitles: extractQuotedCandidates(`${title}\n${stripHtml(rawDesc)}`),
      });
    }
    return { status: 'ok', data: items };
  }

  // Atom
  const feed = asRecord(doc.feed);
  if (feed) {
    for (const raw of asArray(feed.entry)) {
      const rawEntry = asRecord(raw);
      if (!rawEntry) continue;
      const title = stripHtml(extractText(rawEntry.title));
      const link = extractAtomLink(rawEntry.link);
      const guid = extractText(rawEntry.id).trim() || link || title;
      if (!title || !link || !guid) continue;

      const rawSummary =
        extractText(rawEntry.summary) || extractText(rawEntry.content) || title;
      const shortAttribution = truncateAttribution(rawSummary);

      const publishedRaw =
        extractText(rawEntry.published).trim() || extractText(rawEntry.updated).trim();
      const parsedDate = publishedRaw ? new Date(publishedRaw) : null;
      const publishedAt =
        parsedDate && !Number.isNaN(parsedDate.getTime())
          ? parsedDate.toISOString()
          : null;

      items.push({
        guid,
        url: link,
        title,
        shortAttribution,
        publishedAt,
        candidateTitles: extractQuotedCandidates(`${title}\n${stripHtml(rawSummary)}`),
      });
    }
    return { status: 'ok', data: items };
  }

  return { status: 'schema_error', error: 'Unrecognized feed format (expected RSS or Atom)' };
}

async function readBodyWithByteCap(
  response: Response,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const contentLen = response.headers.get('content-length');
  if (contentLen !== null && Number(contentLen) > maxBytes) {
    return { ok: false, error: `Feed exceeds maximum size of ${maxBytes} bytes` };
  }

  if (!response.body) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      return { ok: false, error: `Feed exceeds maximum size of ${maxBytes} bytes` };
    }
    return { ok: true, text };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          return { ok: false, error: `Feed exceeds maximum size of ${maxBytes} bytes` };
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(merged) };
}

export class RssSourceAdapter implements SourceAdapter {
  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  validateFeedUrl(rawUrl: string) {
    return validateFeedUrl(rawUrl);
  }

  async fetchAndParseFeed(
    feedUrl: string,
    etag: string | null,
    budget?: SubrequestBudget,
  ): Promise<AdapterResult<ParsedFeedResult>> {
    let currentUrl = feedUrl;

    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const check = validateFeedUrl(currentUrl);
      if (!check.ok) {
        return { status: 'schema_error', error: `Blocked feed URL: ${check.error}` };
      }

      if (budget && !budget.consume(1)) {
        return { status: 'rate_limited', error: 'Per-invocation subrequest budget exhausted' };
      }

      const headers: Record<string, string> = {
        Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml',
        'User-Agent': 'CurtainCall/0.1 (Personal Watchlist)',
      };
      if (etag && hop === 0) {
        headers['If-None-Match'] = etag;
      }

      let response: Response;
      try {
        response = await this.fetchImpl(check.url.toString(), {
          redirect: 'manual',
          headers,
          signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
        });
      } catch (err) {
        return {
          status: 'transient_error',
          error: err instanceof Error ? err.message : 'Feed fetch error',
        };
      }

      if (response.status >= 300 && response.status < 400) {
        const loc = response.headers.get('location');
        if (!loc || hop === MAX_REDIRECTS) {
          return { status: 'transient_error', error: 'Feed exceeded maximum redirect hops' };
        }
        try {
          currentUrl = new URL(loc, check.url).toString();
        } catch {
          return { status: 'schema_error', error: 'Invalid redirect Location URL' };
        }
        continue;
      }

      if (response.status === 304) {
        return {
          status: 'ok',
          data: {
            notModified: true,
            etag: response.headers.get('etag') ?? etag,
            items: [],
          },
        };
      }

      if (response.status === 429) {
        return { status: 'rate_limited', error: 'Feed host rate limited (HTTP 429)' };
      }

      if (!response.ok) {
        return { status: 'transient_error', error: `Feed returned HTTP ${response.status}` };
      }

      const bodyRes = await readBodyWithByteCap(response, MAX_FEED_BYTES);
      if (!bodyRes.ok) {
        return { status: 'schema_error', error: bodyRes.error };
      }

      const parsed = parseFeedXml(bodyRes.text);
      if (parsed.status !== 'ok') {
        return parsed;
      }

      return {
        status: 'ok',
        data: {
          notModified: false,
          etag: response.headers.get('etag'),
          items: parsed.data,
        },
      };
    }

    return { status: 'transient_error', error: 'Feed redirect loop aborted' };
  }
}

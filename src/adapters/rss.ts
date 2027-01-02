import { XMLParser } from 'fast-xml-parser';
import {
  AdapterResult,
  ParsedFeedItem,
  ParsedFeedResult,
  SourceAdapter,
  SourceType,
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

  const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (
    !host ||
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith('.localhost') ||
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

const SCRIPT_STYLE_TAGS = new Set(['script', 'style']);
const BOILERPLATE_TAGS = new Set([
  'script',
  'style',
  'noscript',
  'svg',
  'nav',
  'footer',
  'aside',
  'form',
]);
const TITLE_TAGS = new Set(['title']);
const ARTICLE_TAGS = new Set(['article']);
const MAIN_TAGS = new Set(['main']);
const EMPHASIS_TAGS = new Set(['em', 'i', 'cite']);
const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4']);

function isAsciiWhitespace(ch: number): boolean {
  return ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 12;
}

function isTagNameChar(ch: number): boolean {
  return (
    (ch >= 97 && ch <= 122) || // a-z
    (ch >= 65 && ch <= 90) || // A-Z
    (ch >= 48 && ch <= 57) // 0-9
  );
}

function readOpeningTagName(
  html: string,
  ltIndex: number,
): { name: string; nameEnd: number } | null {
  let i = ltIndex + 1;
  if (i >= html.length || !isTagNameChar(html.charCodeAt(i))) return null;
  const start = i;
  while (i < html.length && isTagNameChar(html.charCodeAt(i))) {
    i++;
  }
  const next = i < html.length ? html.charCodeAt(i) : -1;
  if (next !== -1 && next !== 62 /* > */ && next !== 47 /* / */ && !isAsciiWhitespace(next)) {
    return null;
  }
  return { name: html.slice(start, i).toLowerCase(), nameEnd: i };
}

function findClosingTag(
  lowerHtml: string,
  tagName: string,
  fromIndex: number,
): { start: number; end: number } | null {
  const needle = `</${tagName}`;
  let searchPos = fromIndex;
  while (searchPos < lowerHtml.length) {
    const idx = lowerHtml.indexOf(needle, searchPos);
    if (idx === -1) return null;
    const after = idx + needle.length;
    const nextCh = after < lowerHtml.length ? lowerHtml.charCodeAt(after) : -1;
    if (nextCh === 62 /* > */ || isAsciiWhitespace(nextCh)) {
      const gt = lowerHtml.indexOf('>', after);
      if (gt === -1) return null;
      return { start: idx, end: gt + 1 };
    }
    searchPos = after;
  }
  return null;
}

function stripHtmlCommentsLinear(html: string): string {
  let pos = 0;
  let result = '';
  while (pos < html.length) {
    const start = html.indexOf('<!--', pos);
    if (start === -1) {
      result += html.slice(pos);
      break;
    }
    result += html.slice(pos, start);
    result += ' ';
    const end = html.indexOf('-->', start + 4);
    if (end === -1) break;
    pos = end + 3;
  }
  return result;
}

function removeElementsByTagNames(html: string, tagNames: ReadonlySet<string>): string {
  const lower = html.toLowerCase();
  const missingClose = new Set<string>();
  let pos = 0;
  let result = '';

  while (pos < html.length) {
    const lt = html.indexOf('<', pos);
    if (lt === -1) {
      result += html.slice(pos);
      break;
    }
    result += html.slice(pos, lt);

    const parsed = readOpeningTagName(html, lt);
    if (!parsed || !tagNames.has(parsed.name)) {
      result += '<';
      pos = lt + 1;
      continue;
    }

    const gt = html.indexOf('>', parsed.nameEnd);
    if (gt === -1) {
      result += ' ';
      break;
    }

    // Self-closing tag (e.g. <svg ... />)
    if (html.charCodeAt(gt - 1) === 47 /* / */) {
      result += ' ';
      pos = gt + 1;
      continue;
    }

    if (missingClose.has(parsed.name)) {
      result += ' ';
      pos = gt + 1;
      continue;
    }

    const close = findClosingTag(lower, parsed.name, gt + 1);
    if (!close) {
      missingClose.add(parsed.name);
      result += ' ';
      pos = gt + 1;
      continue;
    }

    result += ' ';
    pos = close.end;
  }

  return result;
}

function extractElementsByTagNames(
  html: string,
  tagNames: ReadonlySet<string>,
  firstOnly = false,
): string[] {
  const lower = html.toLowerCase();
  const missingClose = new Set<string>();
  const matches: string[] = [];
  let pos = 0;

  while (pos < html.length) {
    const lt = html.indexOf('<', pos);
    if (lt === -1) break;

    const parsed = readOpeningTagName(html, lt);
    if (!parsed || !tagNames.has(parsed.name)) {
      pos = lt + 1;
      continue;
    }

    const gt = html.indexOf('>', parsed.nameEnd);
    if (gt === -1) break;

    if (html.charCodeAt(gt - 1) === 47 /* / */) {
      pos = gt + 1;
      continue;
    }

    if (missingClose.has(parsed.name)) {
      pos = gt + 1;
      continue;
    }

    const close = findClosingTag(lower, parsed.name, gt + 1);
    if (!close) {
      missingClose.add(parsed.name);
      pos = gt + 1;
      continue;
    }

    matches.push(html.slice(gt + 1, close.start));
    if (firstOnly) break;
    pos = close.end;
  }

  return matches;
}

function extractFirstTimeDatetime(html: string): string {
  const lower = html.toLowerCase();
  let pos = 0;
  while (pos < lower.length) {
    const lt = lower.indexOf('<time', pos);
    if (lt === -1) return '';
    const after = lt + 5;
    const nextCh = after < lower.length ? lower.charCodeAt(after) : -1;
    if (!isAsciiWhitespace(nextCh)) {
      pos = after;
      continue;
    }
    const gt = html.indexOf('>', after);
    if (gt === -1) return '';
    const dt = getHtmlAttr(html.slice(lt, gt + 1), 'datetime');
    if (dt !== null) return dt;
    pos = gt + 1;
  }
  return '';
}

function stripTagsLinear(html: string): string {
  let pos = 0;
  let result = '';
  while (pos < html.length) {
    const lt = html.indexOf('<', pos);
    if (lt === -1) {
      result += html.slice(pos);
      break;
    }
    result += html.slice(pos, lt);
    const gt = html.indexOf('>', lt + 1);
    if (gt === -1) {
      // Unclosed '<': emit literally and advance so we never re-scan O(N^2)
      result += html.slice(lt);
      break;
    }
    result += ' ';
    pos = gt + 1;
  }
  return result;
}

export function stripHtml(input: string): string {
  const withoutScripts = removeElementsByTagNames(input, SCRIPT_STYLE_TAGS);
  return stripTagsLinear(withoutScripts).replace(/\s+/g, ' ').trim();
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

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  mdash: '—',
  ndash: '–',
  hellip: '...',
};

export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower.startsWith('#x')) {
      const code = Number.parseInt(lower.slice(2), 16);
      if (
        Number.isInteger(code) &&
        code >= 0 &&
        code <= 0x10ffff &&
        (code < 0xd800 || code > 0xdfff)
      ) {
        return String.fromCodePoint(code);
      }
      return match;
    }
    if (lower.startsWith('#')) {
      const code = Number.parseInt(lower.slice(1), 10);
      if (
        Number.isInteger(code) &&
        code >= 0 &&
        code <= 0x10ffff &&
        (code < 0xd800 || code > 0xdfff)
      ) {
        return String.fromCodePoint(code);
      }
      return match;
    }
    return NAMED_HTML_ENTITIES[lower] ?? match;
  });
}

function getHtmlAttr(tag: string, attrName: string): string | null {
  const regex = new RegExp(
    `\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\\\`]+))`,
    'i',
  );
  const m = regex.exec(tag);
  const val = m?.[1] ?? m?.[2] ?? m?.[3];
  return val !== undefined ? decodeHtmlEntities(val).trim() : null;
}

function extractMetaMap(html: string): Map<string, string> {
  const map = new Map<string, string>();
  const metaRegex = /<meta\b[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = metaRegex.exec(html)) !== null) {
    const tag = m[0];
    const key = (getHtmlAttr(tag, 'property') ?? getHtmlAttr(tag, 'name') ?? '').toLowerCase();
    const content = getHtmlAttr(tag, 'content');
    if (key && content && !map.has(key)) {
      map.set(key, content);
    }
  }
  return map;
}

function extractCanonicalUrl(html: string, fallbackUrl: string): string {
  const linkRegex = /<link\b[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = linkRegex.exec(html)) !== null) {
    const tag = m[0];
    const rel = (getHtmlAttr(tag, 'rel') ?? '').toLowerCase().split(/\s+/);
    if (rel.includes('canonical')) {
      const href = getHtmlAttr(tag, 'href');
      if (href) {
        try {
          const resolved = sanitizeItemUrl(new URL(href, fallbackUrl).toString());
          if (resolved) return resolved;
        } catch {
          // ignore invalid canonical href
        }
      }
    }
  }
  return fallbackUrl;
}

function addCandidateIfValid(
  raw: string,
  seenLower: Set<string>,
  out: string[],
): void {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (clean.length < 2 || clean.length > 80) return;
  if (/^\d+$/.test(clean)) return;
  if (/^https?:\/\//i.test(clean)) return;
  const lower = clean.toLowerCase();
  if (!seenLower.has(lower)) {
    seenLower.add(lower);
    out.push(clean);
  }
}

export function parseWebPageHtml(
  htmlText: string,
  pageUrl: string,
): AdapterResult<ParsedFeedItem[]> {
  const meta = extractMetaMap(htmlText);
  const canonicalUrl = extractCanonicalUrl(htmlText, pageUrl);

  const titleInner = extractElementsByTagNames(htmlText, TITLE_TAGS, true)[0];
  const rawHtmlTitle = titleInner !== undefined ? decodeHtmlEntities(stripHtml(titleInner)) : '';
  const ogTitle = meta.get('og:title') ?? '';
  let hostnameFallback = canonicalUrl;
  try {
    hostnameFallback = new URL(canonicalUrl).hostname;
  } catch {
    // keep canonicalUrl
  }
  const pageTitle = ogTitle || rawHtmlTitle || hostnameFallback;

  const metaDesc = meta.get('og:description') ?? meta.get('description') ?? '';

  const publishedRaw =
    meta.get('article:published_time') ??
    meta.get('pubdate') ??
    meta.get('date') ??
    extractFirstTimeDatetime(htmlText).trim();
  const parsedDate = publishedRaw ? new Date(publishedRaw) : null;
  const publishedAt =
    parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate.toISOString() : null;

  // Remove comments and non-content boilerplate blocks in linear time
  const cleanedHtml = removeElementsByTagNames(stripHtmlCommentsLinear(htmlText), BOILERPLATE_TAGS);

  // Prefer <main> or <article> sections if present
  const articleMatches = extractElementsByTagNames(cleanedHtml, ARTICLE_TAGS);
  const mainInner = extractElementsByTagNames(cleanedHtml, MAIN_TAGS, true)[0];
  const contentHtml =
    articleMatches.length > 0
      ? articleMatches.join('\n')
      : mainInner !== undefined
        ? mainInner
        : cleanedHtml;

  const bodyText = decodeHtmlEntities(stripHtml(contentHtml));
  if (!rawHtmlTitle && !ogTitle && !metaDesc && !bodyText) {
    return { status: 'ok', data: [] };
  }

  const seenLower = new Set<string>();
  const candidateTitles: string[] = [];

  for (const q of extractQuotedCandidates(`${pageTitle}\n${metaDesc}\n${bodyText}`)) {
    addCandidateIfValid(q, seenLower, candidateTitles);
  }

  // Emphasized / cited titles (common for film & TV titles in editorial prose)
  for (const emInner of extractElementsByTagNames(contentHtml, EMPHASIS_TAGS)) {
    const text = decodeHtmlEntities(stripHtml(emInner));
    addCandidateIfValid(text, seenLower, candidateTitles);
  }

  // Headings (listicle entries or section titles)
  for (const hInner of extractElementsByTagNames(contentHtml, HEADING_TAGS)) {
    const rawHeading = decodeHtmlEntities(stripHtml(hInner));
    addCandidateIfValid(rawHeading, seenLower, candidateTitles);
    const strippedHeading = rawHeading
      .replace(/^(?:#?\d+[.):\-–—]\s+)/, '')
      .replace(/\s*\([^)]{1,30}\)\s*$/, '')
      .trim();
    if (strippedHeading && strippedHeading !== rawHeading) {
      addCandidateIfValid(strippedHeading, seenLower, candidateTitles);
    }
  }

  const shortAttribution = truncateAttribution(metaDesc || bodyText || pageTitle);

  return {
    status: 'ok',
    data: [
      {
        guid: canonicalUrl,
        url: canonicalUrl,
        title: pageTitle,
        shortAttribution,
        publishedAt,
        candidateTitles,
      },
    ],
  };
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
      jPath: false,
      maxNestedTags: 20,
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
): Promise<
  | { ok: true; text: string }
  | { ok: false; status: 'schema_error' | 'transient_error'; error: string }
> {
  const contentLen = response.headers.get('content-length');
  if (contentLen !== null && Number(contentLen) > maxBytes) {
    return {
      ok: false,
      status: 'schema_error',
      error: `Feed exceeds maximum size of ${maxBytes} bytes`,
    };
  }

  if (!response.body) {
    try {
      const text = await response.text();
      if (new TextEncoder().encode(text).byteLength > maxBytes) {
        return {
          ok: false,
          status: 'schema_error',
          error: `Feed exceeds maximum size of ${maxBytes} bytes`,
        };
      }
      return { ok: true, text };
    } catch (err) {
      return {
        ok: false,
        status: 'transient_error',
        error: err instanceof Error ? err.message : 'Feed body read error',
      };
    }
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
          try {
            await reader.cancel();
          } catch {
            // ignore cancel errors after size cap is exceeded
          }
          return {
            ok: false,
            status: 'schema_error',
            error: `Feed exceeds maximum size of ${maxBytes} bytes`,
          };
        }
        chunks.push(value);
      }
    }
  } catch (err) {
    return {
      ok: false,
      status: 'transient_error',
      error: err instanceof Error ? err.message : 'Feed body read error',
    };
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

const BLOCKED_WEB_CONTENT_PREFIXES = ['image/', 'audio/', 'video/', 'font/'];
const BLOCKED_WEB_CONTENT_TYPES = new Set([
  'application/pdf',
  'application/octet-stream',
  'application/zip',
]);

export class RssSourceAdapter implements SourceAdapter {
  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  validateFeedUrl(rawUrl: string) {
    return validateFeedUrl(rawUrl);
  }

  async fetchAndParseFeed(
    feedUrl: string,
    etag: string | null,
    budget?: SubrequestBudget,
    sourceType?: SourceType,
  ): Promise<AdapterResult<ParsedFeedResult>> {
    let currentUrl = feedUrl;
    const isWebPage = sourceType === 'web_page';

    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const check = validateFeedUrl(currentUrl);
      if (!check.ok) {
        return { status: 'schema_error', error: `Blocked feed URL: ${check.error}` };
      }

      if (budget && !budget.consume(1)) {
        return { status: 'rate_limited', error: 'Per-invocation subrequest budget exhausted' };
      }

      const headers: Record<string, string> = {
        Accept: isWebPage
          ? 'text/html, application/xhtml+xml, application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8'
          : 'application/rss+xml, application/atom+xml, application/xml, text/xml',
        'User-Agent': 'CurtainCall/0.1 (Personal Watchlist)',
      };
      if (etag && hop === 0) {
        headers['If-None-Match'] = etag;
      }

      let response: Response;
      try {
        response = await this.fetchImpl.call(globalThis, check.url.toString(), {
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

      if (isWebPage) {
        const contentType = (response.headers.get('content-type') ?? '')
          .split(';')[0]
          ?.trim()
          .toLowerCase();
        if (
          contentType &&
          (BLOCKED_WEB_CONTENT_PREFIXES.some((p) => contentType.startsWith(p)) ||
            BLOCKED_WEB_CONTENT_TYPES.has(contentType))
        ) {
          return {
            status: 'schema_error',
            error: `Unsupported content type for web page: ${contentType}`,
          };
        }
      }

      const bodyRes = await readBodyWithByteCap(response, MAX_FEED_BYTES);
      if (!bodyRes.ok) {
        return { status: bodyRes.status, error: bodyRes.error };
      }

      let parsed: AdapterResult<ParsedFeedItem[]>;
      if (isWebPage) {
        const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
        const trimmed = bodyRes.text.trimStart();
        const looksLikeXmlFeed =
          contentType.includes('rss+xml') ||
          contentType.includes('atom+xml') ||
          trimmed.startsWith('<?xml') ||
          trimmed.startsWith('<rss') ||
          trimmed.startsWith('<feed');
        parsed = looksLikeXmlFeed
          ? parseFeedXml(bodyRes.text)
          : parseWebPageHtml(bodyRes.text, check.url.toString());
      } else {
        parsed = parseFeedXml(bodyRes.text);
      }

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

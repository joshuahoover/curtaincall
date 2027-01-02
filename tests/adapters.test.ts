import { describe, expect, it } from 'vitest';
import { TmdbAdapter } from '../src/adapters/tmdb';
import {
  parseFeedXml,
  parseWebPageHtml,
  RssSourceAdapter,
  validateFeedUrl,
} from '../src/adapters/rss';
import { ProviderRecord, SubrequestBudget } from '../src/domain/types';
import tvAiringFixture from './fixtures/tmdb_tv_airing.json';
import tvSplitFixture from './fixtures/tmdb_tv_split_season.json';
import movieFixture from './fixtures/tmdb_movie.json';
import rssPodcastXml from './fixtures/rss_podcast_feed.xml?raw';
import atomCriticXml from './fixtures/atom_critic_feed.xml?raw';

const KNOWN_PROVIDERS: ProviderRecord[] = [
  { id: 'netflix', tmdb_provider_id: 8, canonical_name: 'Netflix', is_addon: 0 },
  { id: 'apple_tv_plus', tmdb_provider_id: 350, canonical_name: 'Apple TV+', is_addon: 0 },
  { id: 'max', tmdb_provider_id: 1899, canonical_name: 'Max', is_addon: 0 },
  {
    id: 'max_amazon',
    tmdb_provider_id: 1825,
    canonical_name: 'Max (Prime Channel)',
    is_addon: 1,
  },
  {
    id: 'apple_tv_plus_amazon',
    tmdb_provider_id: 2243,
    canonical_name: 'Apple TV+ (Prime Channel)',
    is_addon: 1,
  },
];

describe('TmdbAdapter', () => {
  it('fetches series + latest non-special season with season watch/providers and add-on classification', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/tv/95396/season/2')) {
        return new Response(JSON.stringify(tvAiringFixture.season2), { status: 200 });
      }
      if (url.includes('/tv/95396?')) {
        return new Response(JSON.stringify(tvAiringFixture.series), { status: 200 });
      }
      return new Response('Not found', { status: 404 });
    };

    const budget = new SubrequestBudget(10);
    const adapter = new TmdbAdapter('test-token', mockFetch);
    const res = await adapter.fetchSeriesWithLatestSeason(
      95396,
      '2026-12-26',
      KNOWN_PROVIDERS,
      budget,
    );

    expect(res.status).toBe('ok');
    if (res.status !== 'ok') return;
    expect(res.data.name).toBe('Severance');
    expect(res.data.posterPath).toBe('/lFf6LLrQjYldcZItzOkGmMMigP7.jpg');
    expect(res.data.latestSeason?.seasonNumber).toBe(2);
    expect(res.data.latestSeason?.episodes).toHaveLength(6);
    expect(budget.count).toBe(2);

    const base = res.data.providers.find((p) => p.tmdbProviderId === 350);
    const addon = res.data.providers.find((p) => p.tmdbProviderId === 2243);
    expect(base?.monetizationType).toBe('subscription_base');
    expect(base?.availabilityScope).toBe('season');
    expect(addon?.monetizationType).toBe('add_on_channel');
  });

  it('falls back to series-level watch providers when season providers are empty', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/tv/66732/season/1')) {
        return new Response(JSON.stringify(tvSplitFixture.season1), { status: 200 });
      }
      return new Response(JSON.stringify(tvSplitFixture.series), { status: 200 });
    };

    const adapter = new TmdbAdapter('test-token', mockFetch);
    const res = await adapter.fetchSeriesWithLatestSeason(
      66732,
      '2026-12-26',
      KNOWN_PROVIDERS,
    );
    expect(res.status).toBe('ok');
    if (res.status !== 'ok') return;
    expect(res.data.providers).toHaveLength(1);
    expect(res.data.providers[0]?.availabilityScope).toBe('series_fallback');
    expect(res.data.providers[0]?.tmdbProviderId).toBe(8);
  });

  it('maps movie providers including add-on and rent_buy_excluded', async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(JSON.stringify(movieFixture), { status: 200 });
    const adapter = new TmdbAdapter('test-token', mockFetch);
    const res = await adapter.fetchMovie(693134, KNOWN_PROVIDERS);
    expect(res.status).toBe('ok');
    if (res.status !== 'ok') return;
    expect(res.data.name).toBe('Dune: Part Two');
    expect(res.data.providers.map((p) => p.monetizationType).sort()).toEqual([
      'add_on_channel',
      'rent_buy_excluded',
      'subscription_base',
    ]);
  });

  it('returns rate_limited on HTTP 429', async () => {
    const mockFetch: typeof fetch = async () => new Response('', { status: 429 });
    const adapter = new TmdbAdapter('test-token', mockFetch);
    const res = await adapter.searchTitles('Severance');
    expect(res.status).toBe('rate_limited');
  });

  it('invokes fetchImpl with globalThis as `this` to avoid Illegal invocation in Workers', async () => {
    const thisCheckingFetch: typeof fetch = async function (this: unknown) {
      if (this !== globalThis) {
        throw new TypeError('Illegal invocation');
      }
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    };
    const adapter = new TmdbAdapter('test-token', thisCheckingFetch);
    const res = await adapter.searchTitles('Severance');
    expect(res.status).toBe('ok_empty');
  });

  it('recovers from typos via fallback sub-queries and ranks fuzzy matches first', async () => {
    const queriedUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      queriedUrls.push(url);
      const q = new URL(url).searchParams.get('query');
      if (q === 'Mare of eastown') {
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }
      if (q === 'mare of') {
        return new Response(
          JSON.stringify({
            results: [
              { id: 999, media_type: 'movie', title: 'The Mare', vote_average: 5.1 },
              {
                id: 115004,
                media_type: 'tv',
                name: 'Mare of Easttown',
                first_air_date: '2021-04-18',
                vote_average: 8.4,
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    };

    const adapter = new TmdbAdapter('test-token', mockFetch);
    const res = await adapter.searchTitles('Mare of eastown');
    expect(res.status).toBe('ok');
    if (res.status !== 'ok') return;
    expect(res.data[0]?.name).toBe('Mare of Easttown');
    expect(res.data[0]?.tmdbId).toBe(115004);
    expect(queriedUrls.length).toBeGreaterThan(1);
  });
});

describe('RssSourceAdapter & SSRF/XXE guards', () => {
  it('validates HTTPS-only public hostnames and rejects private/localhost/non-443 URLs', () => {
    expect(validateFeedUrl('https://feeds.example.com/tv.xml').ok).toBe(true);
    expect(validateFeedUrl('http://feeds.example.com/tv.xml').ok).toBe(false);
    expect(validateFeedUrl('https://localhost/feed.xml').ok).toBe(false);
    expect(validateFeedUrl('https://127.0.0.1/feed.xml').ok).toBe(false);
    expect(validateFeedUrl('https://[::ffff:127.0.0.1]/feed.xml').ok).toBe(false);
    expect(validateFeedUrl('https://[fe80::1]/feed.xml').ok).toBe(false);
    expect(validateFeedUrl('https://feeds.example.com:8443/tv.xml').ok).toBe(false);
    expect(validateFeedUrl('https://service.internal/feed.xml').ok).toBe(false);
  });

  it('parses RSS 2.0, strips HTML, decodes entities, skips unsafe links, and extracts quoted titles', () => {
    const res = parseFeedXml(rssPodcastXml);
    expect(res.status).toBe('ok');
    if (res.status !== 'ok') return;
    expect(res.data).toHaveLength(1);
    const ep = res.data[0]!;
    expect(ep.guid).toBe('ep-401');
    expect(ep.title).toContain('&');
    expect(ep.shortAttribution).not.toContain('<p>');
    expect(ep.candidateTitles).toContain('Severance');
    expect(ep.candidateTitles).toContain('Dune: Part Two');
  });

  it('parses Atom feeds with smart quotes', () => {
    const res = parseFeedXml(atomCriticXml);
    expect(res.status).toBe('ok');
    if (res.status !== 'ok') return;
    expect(res.data).toHaveLength(1);
    expect(res.data[0]?.candidateTitles).toContain('Stranger Split');
    expect(res.data[0]?.url).toBe('https://critic.example.com/reviews/stranger-split');
  });

  it('rejects XML payloads containing DOCTYPE or ENTITY declarations', () => {
    const xxe = `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe "boom">]><rss><channel></channel></rss>`;
    const res = parseFeedXml(xxe);
    expect(res.status).toBe('schema_error');
  });

  it('rejects redirects to private/blocked hosts and enforces 1 MB streaming cap', async () => {
    const redirectFetch: typeof fetch = async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'https://127.0.0.1/secret.xml' },
      });
    const rss = new RssSourceAdapter(redirectFetch);
    const blocked = await rss.fetchAndParseFeed('https://feeds.example.com/rss', null);
    expect(blocked.status).toBe('schema_error');

    const bigChunk = new Uint8Array(600_000).fill(65);
    const bigStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bigChunk);
        controller.enqueue(bigChunk);
        controller.close();
      },
    });
    const oversizeFetch: typeof fetch = async () =>
      new Response(bigStream, { status: 200 });
    const rssBig = new RssSourceAdapter(oversizeFetch);
    const oversized = await rssBig.fetchAndParseFeed('https://feeds.example.com/big', null);
    expect(oversized.status).toBe('schema_error');
  });

  it('parses HTML web pages, extracts quoted/italic/heading titles, strips nav/footer, and decodes entities', () => {
    const html = `<!doctype html>
<html>
  <head>
    <title>Best Shows of 2026 &mdash; Critic&rsquo;s Notebook</title>
    <meta property="og:description" content="Our top picks include &ldquo;Severance&rdquo; and more." />
    <meta property="article:published_time" content="2026-12-20T15:30:00Z" />
    <link rel="canonical" href="https://critic.example.com/best-shows-2026" />
  </head>
  <body>
    <nav><a href="/home">Home</a> <em>Nav Noise</em></nav>
    <main>
      <article>
        <h1>Best Shows of 2026</h1>
        <h2>1. Severance (Apple TV+)</h2>
        <p>We also loved <em>Dune: Part Two</em> and &ldquo;The Bear&rdquo;.</p>
      </article>
    </main>
    <footer><p>Copyright 2026 <em>Footer Noise</em></p></footer>
  </body>
</html>`;

    const res = parseWebPageHtml(html, 'https://critic.example.com/best-shows-2026?utm=1');
    expect(res.status).toBe('ok');
    if (res.status !== 'ok') return;
    expect(res.data).toHaveLength(1);
    const item = res.data[0]!;
    expect(item.guid).toBe('https://critic.example.com/best-shows-2026');
    expect(item.url).toBe('https://critic.example.com/best-shows-2026');
    expect(item.title).toBe('Best Shows of 2026 — Critic’s Notebook');
    expect(item.publishedAt).toBe('2026-12-20T15:30:00.000Z');
    expect(item.candidateTitles).toContain('Severance');
    expect(item.candidateTitles).toContain('Dune: Part Two');
    expect(item.candidateTitles).toContain('The Bear');
    expect(item.candidateTitles).not.toContain('Nav Noise');
    expect(item.candidateTitles).not.toContain('Footer Noise');
  });

  it('handles web_page sources in RssSourceAdapter, rejecting binary content and supporting XML fallback', async () => {
    const pdfFetch: typeof fetch = async () =>
      new Response('pdf-bytes', {
        status: 200,
        headers: { 'content-type': 'application/pdf' },
      });
    const adapterPdf = new RssSourceAdapter(pdfFetch);
    const pdfRes = await adapterPdf.fetchAndParseFeed(
      'https://example.com/doc.pdf',
      null,
      undefined,
      'web_page',
    );
    expect(pdfRes.status).toBe('schema_error');

    const htmlFetch: typeof fetch = async () =>
      new Response(
        '<html><head><title>Pick</title></head><body><p>Watch <em>Severance</em>.</p></body></html>',
        { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
      );
    const adapterHtml = new RssSourceAdapter(htmlFetch);
    const htmlRes = await adapterHtml.fetchAndParseFeed(
      'https://example.com/picks',
      null,
      undefined,
      'web_page',
    );
    expect(htmlRes.status).toBe('ok');
    if (htmlRes.status !== 'ok') return;
    expect(htmlRes.data.items).toHaveLength(1);
    expect(htmlRes.data.items[0]?.candidateTitles).toContain('Severance');

    const xmlFetch: typeof fetch = async () =>
      new Response(rssPodcastXml, {
        status: 200,
        headers: { 'content-type': 'application/rss+xml' },
      });
    const adapterXml = new RssSourceAdapter(xmlFetch);
    const xmlRes = await adapterXml.fetchAndParseFeed(
      'https://example.com/feed',
      null,
      undefined,
      'web_page',
    );
    expect(xmlRes.status).toBe('ok');
    if (xmlRes.status !== 'ok') return;
    expect(xmlRes.data.items[0]?.guid).toBe('ep-401');
  });

  it('invokes fetchImpl with globalThis as `this` to avoid Illegal invocation in Workers', async () => {
    const thisCheckingFetch: typeof fetch = async function (this: unknown) {
      if (this !== globalThis) {
        throw new TypeError('Illegal invocation');
      }
      return new Response(rssPodcastXml, {
        status: 200,
        headers: { 'content-type': 'application/rss+xml' },
      });
    };
    const adapter = new RssSourceAdapter(thisCheckingFetch);
    const res = await adapter.fetchAndParseFeed('https://example.com/feed.xml', null);
    expect(res.status).toBe('ok');
  });

  it('handles repeated unclosed HTML tags in linear time without ReDoS', () => {
    const payload = `<html><head><title>Test</title></head><body>${'<nav>'.repeat(50_000)}${'<i>'.repeat(50_000)}${'<script>'.repeat(20_000)}<p><em>Severance</em></p></body></html>`;
    const start = Date.now();
    const res = parseWebPageHtml(payload, 'https://critic.example.com/redos');
    const elapsedMs = Date.now() - start;
    expect(res.status).toBe('ok');
    expect(elapsedMs).toBeLessThan(1000);
  });

  it('rejects excessively nested XML feeds via maxNestedTags', () => {
    const open = '<a>'.repeat(25);
    const close = '</a>'.repeat(25);
    const deepXml = `<?xml version="1.0"?><rss><channel><item><title>x</title><extra>${open}leaf${close}</extra></item></channel></rss>`;
    const res = parseFeedXml(deepXml);
    expect(res.status).toBe('schema_error');
  });

  it('returns transient_error instead of throwing when response body stream fails', async () => {
    const failingStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('<rss>'));
      },
      pull() {
        return Promise.reject(new Error('stream aborted'));
      },
    });
    const abortFetch: typeof fetch = async () =>
      new Response(failingStream, { status: 200 });
    const adapter = new RssSourceAdapter(abortFetch);
    const res = await adapter.fetchAndParseFeed('https://feeds.example.com/stall.xml', null);
    expect(res.status).toBe('transient_error');
  });

  it('blocks trailing-dot loopback/internal hosts and *.localhost subdomains', () => {
    expect(validateFeedUrl('https://localhost./feed.xml').ok).toBe(false);
    expect(validateFeedUrl('https://localhost.localdomain./feed.xml').ok).toBe(false);
    expect(validateFeedUrl('https://service.internal./feed.xml').ok).toBe(false);
    expect(validateFeedUrl('https://sub.localhost/feed.xml').ok).toBe(false);
    expect(validateFeedUrl('https://sub.localhost./feed.xml').ok).toBe(false);
  });

  it('does not emit lone UTF-16 surrogates from numeric HTML entities', () => {
    const res = parseWebPageHtml(
      '<html><head><title>Test</title></head><body><p><em>&#xD800;Severance</em> and <em>&#55296;Valid</em></p></body></html>',
      'https://critic.example.com/surrogate',
    );
    expect(res.status).toBe('ok');
    if (res.status !== 'ok') return;
    for (const c of res.data[0]?.candidateTitles ?? []) {
      expect(() => encodeURIComponent(c)).not.toThrow();
    }
  });
});

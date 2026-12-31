-- Seed default podcast and web page sources for all users

INSERT OR IGNORE INTO sources (
  id, name, feed_url, source_type, trust_weight, etag,
  enabled, last_polled_at, next_check_at, consecutive_failures
) VALUES
  (
    'seed-the-watch',
    'The Watch',
    'https://feeds.megaphone.fm/the-watch',
    'podcast',
    10,
    NULL,
    1,
    NULL,
    strftime('%Y-%m-%dT%H:%M:%SZ', 'now'),
    0
  ),
  (
    'seed-prestige-tv',
    'Prestige TV',
    'https://feeds.megaphone.fm/tvconcierge',
    'podcast',
    10,
    NULL,
    1,
    NULL,
    strftime('%Y-%m-%dT%H:%M:%SZ', 'now'),
    0
  ),
  (
    'seed-tv-is-good',
    'TV is Good',
    'https://feeds.acast.com/public/shows/69f4aa1b9dcd58edd9e316e9',
    'podcast',
    10,
    NULL,
    1,
    NULL,
    strftime('%Y-%m-%dT%H:%M:%SZ', 'now'),
    0
  ),
  (
    'seed-the-big-picture',
    'The Big Picture',
    'https://feeds.megaphone.fm/the-big-picture',
    'podcast',
    10,
    NULL,
    1,
    NULL,
    strftime('%Y-%m-%dT%H:%M:%SZ', 'now'),
    0
  ),
  (
    'seed-whats-alan-watching',
    'What''s Alan Watching',
    'https://www.whatsalanwatching.com/tag/newsletter/rss/',
    'newsletter',
    10,
    NULL,
    1,
    NULL,
    strftime('%Y-%m-%dT%H:%M:%SZ', 'now'),
    0
  ),
  (
    'seed-year-end-lists',
    'Year End Lists',
    'https://www.yearendlists.com/category/tvshows.rss',
    'critic_rss',
    10,
    NULL,
    1,
    NULL,
    strftime('%Y-%m-%dT%H:%M:%SZ', 'now'),
    0
  ),
  (
    'seed-metacritic-new-shows',
    'Metacritic new shows',
    'https://www.metacritic.com/browse/tv/all/all/all-time/new/',
    'web_page',
    10,
    NULL,
    1,
    NULL,
    strftime('%Y-%m-%dT%H:%M:%SZ', 'now'),
    0
  ),
  (
    'seed-rotten-tomatoes-new-shows',
    'Rotten Tomatoes new shows',
    'https://www.rottentomatoes.com/browse/tv_series_browse/sort:newest',
    'web_page',
    10,
    NULL,
    1,
    NULL,
    strftime('%Y-%m-%dT%H:%M:%SZ', 'now'),
    0
  ),
  (
    'seed-decoding-tv',
    'Decoding TV podcast',
    'https://feeds.acast.com/public/shows/62d997ae8fb68e00135146a4',
    'podcast',
    10,
    NULL,
    1,
    NULL,
    strftime('%Y-%m-%dT%H:%M:%SZ', 'now'),
    0
  );

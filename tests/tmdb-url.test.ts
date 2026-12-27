import { describe, expect, it } from 'vitest';
import { getTmdbUrl } from '../src/domain/types';

describe('getTmdbUrl', () => {
  it('builds TMDB TV URLs for series', () => {
    expect(getTmdbUrl('series', 1396)).toBe('https://www.themoviedb.org/tv/1396');
  });

  it('builds TMDB movie URLs for movies', () => {
    expect(getTmdbUrl('movie', 603)).toBe('https://www.themoviedb.org/movie/603');
  });
});

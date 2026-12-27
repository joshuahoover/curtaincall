import { describe, expect, it } from 'vitest';
import { computeDeterministicScore } from '../src/scoring/engine';

describe('computeDeterministicScore', () => {
  it('returns base 50 when no preferences, ratings, or sources exist', () => {
    const res = computeDeterministicScore({
      genres: ['Drama'],
      voteAverage: null,
      voteCount: null,
      positiveGenres: new Set(),
      explicitAvoidGenres: new Set(),
      dismissedGenreCounts: new Map(),
      citingSource: null,
    });
    expect(res.score).toBe(50);
    expect(res.modelVersion).toBe('v1-det');
    expect(res.reasons).toHaveLength(1);
    expect(res.reasons[0]?.factor).toBe('base');
  });

  it('adds positive genre overlap, TMDB rating, and source trust weight and clamps to 100', () => {
    const res = computeDeterministicScore({
      genres: ['Drama', 'Mystery'],
      voteAverage: 9.0,
      voteCount: 500,
      positiveGenres: new Set(['Drama', 'Mystery']),
      explicitAvoidGenres: new Set(),
      dismissedGenreCounts: new Map(),
      citingSource: { sourceName: 'The Watch', trustWeight: 20 },
    });
    // 50 + 25 + 15 + 20 = 110 -> clamped to 100
    expect(res.score).toBe(100);
    expect(res.reasons.map((r) => r.factor)).toEqual([
      'base',
      'positive_genres',
      'tmdb_rating',
      'source_trust',
    ]);
  });

  it('ignores TMDB rating when vote_count < 50', () => {
    const res = computeDeterministicScore({
      genres: [],
      voteAverage: 9.5,
      voteCount: 49,
      positiveGenres: new Set(),
      explicitAvoidGenres: new Set(),
      dismissedGenreCounts: new Map(),
      citingSource: null,
    });
    expect(res.score).toBe(50);
    expect(res.reasons.find((r) => r.factor === 'tmdb_rating')).toBeUndefined();
  });

  it('penalizes single explicit genre_avoid and >=2 dismissed items, clamped to -20', () => {
    const res = computeDeterministicScore({
      genres: ['Reality', 'Soap', 'Horror'],
      voteAverage: 4.0,
      voteCount: 200,
      positiveGenres: new Set(),
      explicitAvoidGenres: new Set(['Reality', 'Soap']),
      dismissedGenreCounts: new Map([
        ['Reality', 3],
        ['Horror', 2],
        ['Soap', 1],
      ]),
      citingSource: null,
    });
    // explicit: -5 (Reality) -5 (Soap) = -10; dismissed >=2: -5 (Reality) -5 (Horror) = -10 -> total -20
    // rating: ((4 - 6)/3)*15 = -10
    // 50 - 20 - 10 = 20
    expect(res.score).toBe(20);
    const neg = res.reasons.find((r) => r.factor === 'negative_genres');
    expect(neg?.delta).toBe(-20);
  });
});

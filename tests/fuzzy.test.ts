import { describe, expect, it } from 'vitest';
import {
  buildFallbackQueries,
  damerauLevenshtein,
  normalizeSearchText,
  rankFuzzyResults,
  scoreFuzzyMatch,
} from '../src/domain/fuzzy';

describe('fuzzy search helpers', () => {
  it('normalizes diacritics, punctuation, and whitespace', () => {
    expect(normalizeSearchText("Marvel's Daredevil: Born Again")).toBe(
      'marvels daredevil born again',
    );
    expect(normalizeSearchText('  Amélie — 2001  ')).toBe('amelie 2001');
  });

  it('computes Damerau-Levenshtein distance with transpositions', () => {
    expect(damerauLevenshtein('eastown', 'easttown')).toBe(1);
    expect(damerauLevenshtein('severence', 'severance')).toBe(1);
    expect(damerauLevenshtein('tehr', 'ther')).toBe(1);
  });

  it('scores "Mare of eastown" highly against "Mare of Easttown"', () => {
    const score = scoreFuzzyMatch('Mare of eastown', 'Mare of Easttown', 8.4);
    const noiseScore = scoreFuzzyMatch('Mare of eastown', 'The Mare of the Woods', 5.0);
    expect(score).toBeGreaterThan(0.9);
    expect(score).toBeGreaterThan(noiseScore);
  });

  it('builds useful fallback queries for multi-word and single-word typos', () => {
    const multi = buildFallbackQueries('Mare of eastown');
    expect(multi).toContain('mare of');
    expect(multi).toContain('mare');

    const single = buildFallbackQueries('Severence');
    expect(single.length).toBeGreaterThan(0);
    expect(single[0]).toBe('seve');
  });

  it('deduplicates and ranks fuzzy results by relevance', () => {
    const ranked = rankFuzzyResults(
      'Mare of eastown',
      [
        { tmdbId: 1, mediaType: 'series', name: 'Random Horse Show', voteAverage: 9.0 },
        { tmdbId: 2, mediaType: 'series', name: 'Mare of Easttown', voteAverage: 8.4 },
        { tmdbId: 2, mediaType: 'series', name: 'Mare of Easttown', voteAverage: 8.4 },
      ],
      { minScore: 0.45 },
    );
    expect(ranked).toHaveLength(1);
    expect(ranked[0]?.name).toBe('Mare of Easttown');
  });
});

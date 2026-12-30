import { describe, expect, it } from 'vitest';
import {
  computeNextCheckAt,
  deriveSeasonConfidence,
  formatFinaleVerb,
  selectLatestSeason,
} from '../src/domain/dates';

describe('selectLatestSeason', () => {
  it('excludes season 0 Specials and picks highest season within 180-day horizon', () => {
    const selected = selectLatestSeason(
      [
        { seasonNumber: 0, airDate: '2026-12-01', episodeCount: 3 },
        { seasonNumber: 1, airDate: '2024-01-01', episodeCount: 8 },
        { seasonNumber: 2, airDate: '2027-01-15', episodeCount: 8 },
        { seasonNumber: 3, airDate: '2028-05-01', episodeCount: 8 },
      ],
      '2026-12-26',
    );
    expect(selected?.seasonNumber).toBe(2);
  });

  it('returns null when only season 0 exists', () => {
    expect(
      selectLatestSeason(
        [{ seasonNumber: 0, airDate: '2026-01-01', episodeCount: 2 }],
        '2026-12-26',
      ),
    ).toBeNull();
  });
});

describe('deriveSeasonConfidence', () => {
  it('does not misclassify a single dated weekly episode as all_at_once_drop', () => {
    const res = deriveSeasonConfidence(
      8,
      [{ episodeNumber: 1, airDate: '2026-12-20' }],
      '2026-12-26',
    );
    expect(res.dateConfidence).toBe('estimated');
    expect(res.status).toBe('airing');
    expect(res.finaleDate).toBe('2027-02-07');
  });

  it('classifies multi-episode same-day past drop as all_at_once_drop', () => {
    const res = deriveSeasonConfidence(
      4,
      [
        { episodeNumber: 1, airDate: '2026-11-10' },
        { episodeNumber: 2, airDate: '2026-11-10' },
        { episodeNumber: 3, airDate: '2026-11-10' },
        { episodeNumber: 4, airDate: '2026-11-10' },
      ],
      '2026-12-26',
    );
    expect(res.dateConfidence).toBe('all_at_once_drop');
    expect(res.status).toBe('complete');
    expect(res.finaleDate).toBe('2026-11-10');
  });

  it('detects split season when aired episodes are followed by undated episodes', () => {
    const res = deriveSeasonConfidence(
      6,
      [
        { episodeNumber: 1, airDate: '2026-11-15' },
        { episodeNumber: 2, airDate: '2026-11-15' },
        { episodeNumber: 3, airDate: '2026-11-15' },
        { episodeNumber: 4, airDate: null },
        { episodeNumber: 5, airDate: null },
        { episodeNumber: 6, airDate: null },
      ],
      '2026-12-26',
    );
    expect(res.dateConfidence).toBe('split_part_pending');
    expect(res.partSummary).toBe('Part 1 ready / Part 2 TBD');
    expect(res.status).toBe('hiatus');
    expect(res.finaleDate).toBeNull();
  });

  it('detects split season on >= 28 day inter-episode gap with dated Part 2', () => {
    const res = deriveSeasonConfidence(
      4,
      [
        { episodeNumber: 1, airDate: '2026-11-01' },
        { episodeNumber: 2, airDate: '2026-11-08' },
        { episodeNumber: 3, airDate: '2027-01-10' },
        { episodeNumber: 4, airDate: '2027-01-17' },
      ],
      '2026-12-26',
    );
    expect(res.dateConfidence).toBe('split_part_pending');
    expect(res.partSummary).toBe('Part 1 ready / Part 2 ends 2027-01-17');
    expect(res.status).toBe('airing');
    expect(res.finaleDate).toBe('2027-01-17');
  });

  it('classifies confirmed weekly airing season with full episode dates', () => {
    const res = deriveSeasonConfidence(
      3,
      [
        { episodeNumber: 1, airDate: '2026-12-18' },
        { episodeNumber: 2, airDate: '2026-12-25' },
        { episodeNumber: 3, airDate: '2027-01-01' },
      ],
      '2026-12-26',
    );
    expect(res.dateConfidence).toBe('confirmed');
    expect(res.status).toBe('airing');
    expect(res.finaleDate).toBe('2027-01-01');
  });

  it('returns hiatus_tbd when no episode air dates exist', () => {
    const res = deriveSeasonConfidence(
      8,
      [{ episodeNumber: 1, airDate: null }],
      '2026-12-26',
    );
    expect(res.dateConfidence).toBe('hiatus_tbd');
    expect(res.finaleDate).toBeNull();
    expect(res.status).toBe('upcoming');
  });
});

describe('computeNextCheckAt', () => {
  const now = new Date('2026-12-26T12:00:00Z');

  it('schedules airing series in 24h, hiatus in 72h, complete/movie in 7d', () => {
    expect(
      computeNextCheckAt(
        {
          mediaType: 'series',
          status: 'airing',
          dateConfidence: 'confirmed',
          finaleDate: '2027-01-20',
        },
        now,
        '2026-12-26',
      ),
    ).toBe('2026-12-27T12:00:00.000Z');

    expect(
      computeNextCheckAt(
        {
          mediaType: 'series',
          status: 'hiatus',
          dateConfidence: 'hiatus_tbd',
          finaleDate: null,
        },
        now,
        '2026-12-26',
      ),
    ).toBe('2026-12-29T12:00:00.000Z');

    expect(computeNextCheckAt({ mediaType: 'movie' }, now, '2026-12-26')).toBe(
      '2027-01-02T12:00:00.000Z',
    );
  });
});

describe('formatFinaleVerb', () => {
  it('returns ends/Ends for future dates and ended/Ended for today or past dates', () => {
    expect(formatFinaleVerb('2026-12-30', { todayNy: '2026-12-29' })).toBe('ends');
    expect(formatFinaleVerb('2026-12-30', { capitalize: true, todayNy: '2026-12-29' })).toBe(
      'Ends',
    );
    expect(formatFinaleVerb('2026-12-29', { todayNy: '2026-12-29' })).toBe('ended');
    expect(formatFinaleVerb('2026-12-29', { capitalize: true, todayNy: '2026-12-29' })).toBe(
      'Ended',
    );
    expect(formatFinaleVerb('2026-05-03', { todayNy: '2026-12-29' })).toBe('ended');
    expect(formatFinaleVerb('2026-05-03', { capitalize: true, todayNy: '2026-12-29' })).toBe(
      'Ended',
    );
  });
});

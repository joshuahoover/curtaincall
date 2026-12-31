import {
  DateConfidence,
  EpisodeInfo,
  SeasonStatus,
} from './types';

export interface SeasonSummaryCandidate {
  seasonNumber: number;
  airDate: string | null;
  episodeCount: number;
}

export interface DerivedSeasonDates {
  premiereDate: string | null;
  finaleDate: string | null;
  dateConfidence: DateConfidence;
  partSummary: string | null;
  status: SeasonStatus;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const SPLIT_GAP_DAYS = 28;
const LATEST_SEASON_LOOKAHEAD_DAYS = 180;

/**
 * Returns today's date as YYYY-MM-DD in America/New_York (consistent US broadcast timezone).
 */
export function getTodayNewYork(now: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(now);
}

export function parseIsoDateMs(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return Date.UTC(y ?? 0, (m ?? 1) - 1, d ?? 1);
}

export function formatIsoDateUtc(ms: number): string {
  const dt = new Date(ms);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDays(dateStr: string, days: number): string {
  return formatIsoDateUtc(parseIsoDateMs(dateStr) + days * MS_PER_DAY);
}

export function diffDays(a: string, b: string): number {
  return Math.round((parseIsoDateMs(b) - parseIsoDateMs(a)) / MS_PER_DAY);
}

/**
 * Returns the appropriate verb tense for a season finale date label relative to today (America/New_York).
 * Dates strictly after today use "ends"/"Ends"; dates on or before today use "ended"/"Ended".
 */
export function formatFinaleVerb(
  finaleDate: string,
  options?: { capitalize?: boolean; todayNy?: string },
): 'ends' | 'ended' | 'Ends' | 'Ended' {
  const todayNy = options?.todayNy ?? getTodayNewYork();
  const isFuture = finaleDate > todayNy;
  if (options?.capitalize) {
    return isFuture ? 'Ends' : 'Ended';
  }
  return isFuture ? 'ends' : 'ended';
}

/**
 * Selects the latest regular season (excluding season_number === 0 Specials).
 * Picks the highest season_number with an air_date <= today + 180 days;
 * otherwise falls back to the highest announced regular season.
 */
export function selectLatestSeason(
  seasons: SeasonSummaryCandidate[],
  todayNy: string,
): SeasonSummaryCandidate | null {
  const regular = seasons
    .filter((s) => s.seasonNumber >= 1)
    .sort((a, b) => b.seasonNumber - a.seasonNumber);

  if (regular.length === 0) return null;

  const horizon = addDays(todayNy, LATEST_SEASON_LOOKAHEAD_DAYS);
  const withinHorizon = regular.find(
    (s) => s.airDate !== null && s.airDate <= horizon,
  );
  return withinHorizon ?? regular[0]!;
}

/**
 * Deterministically derives premiereDate, finaleDate, dateConfidence, partSummary,
 * and status from flat episode metadata sorted by episodeNumber.
 */
export function deriveSeasonConfidence(
  episodeCountInput: number,
  episodes: EpisodeInfo[],
  todayNy: string,
): DerivedSeasonDates {
  const sorted = [...episodes].sort((a, b) => a.episodeNumber - b.episodeNumber);
  const episodeCount = Math.max(episodeCountInput, sorted.length);

  const dated = sorted.filter(
    (e): e is { episodeNumber: number; airDate: string } =>
      e.airDate !== null && /^\d{4}-\d{2}-\d{2}$/.test(e.airDate),
  );

  const premiereDate = dated.length > 0 ? dated[0]!.airDate : null;

  // Rule 1: Split-season detection
  // (a) >= 1 aired episode followed by an undated episode
  const airedIndices: number[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const air = sorted[i]!.airDate;
    if (air !== null && /^\d{4}-\d{2}-\d{2}$/.test(air) && air <= todayNy) {
      airedIndices.push(i);
    }
  }
  const hasTrailingUndated =
    airedIndices.length > 0 &&
    sorted
      .slice(airedIndices[airedIndices.length - 1]! + 1)
      .some((e) => e.airDate === null || !/^\d{4}-\d{2}-\d{2}$/.test(e.airDate));

  if (hasTrailingUndated) {
    const latestDated = dated.length > 0 ? dated[dated.length - 1]!.airDate : null;
    const hasFutureDated = dated.some((e) => e.airDate > todayNy);
    return {
      premiereDate,
      finaleDate: hasFutureDated ? latestDated : null,
      dateConfidence: 'split_part_pending',
      partSummary: 'Part 1 ready / Part 2 TBD',
      status: hasFutureDated ? 'airing' : 'hiatus',
    };
  }

  // (b) Inter-episode gap >= 28 days where earlier block is complete and later block is future/incomplete
  for (let i = 0; i < dated.length - 1; i++) {
    const cur = dated[i]!;
    const next = dated[i + 1]!;
    if (diffDays(cur.airDate, next.airDate) >= SPLIT_GAP_DAYS) {
      const part1Complete = cur.airDate <= todayNy;
      const laterBlock = dated.slice(i + 1);
      const laterMax = laterBlock[laterBlock.length - 1]!.airDate;
      const laterHasUndated = sorted.some(
        (e) =>
          e.episodeNumber > cur.episodeNumber &&
          (e.airDate === null || !/^\d{4}-\d{2}-\d{2}$/.test(e.airDate)),
      );
      if (part1Complete && (laterMax > todayNy || laterHasUndated)) {
        const summary = laterHasUndated
          ? 'Part 1 ready / Part 2 TBD'
          : `Part 1 ready / Part 2 ends ${laterMax}`;
        return {
          premiereDate,
          finaleDate: laterHasUndated ? null : laterMax,
          dateConfidence: 'split_part_pending',
          partSummary: summary,
          status: laterMax > todayNy ? 'airing' : 'hiatus',
        };
      }
    }
  }

  // Rule 2: All-at-once drop (requires episodeCount >= 2 so single dated weekly ep isn't misclassified)
  if (episodeCount >= 2 && dated.length === episodeCount) {
    const minAir = dated[0]!.airDate;
    const maxAir = dated[dated.length - 1]!.airDate;
    if (diffDays(minAir, maxAir) <= 1 && maxAir <= todayNy) {
      return {
        premiereDate: minAir,
        finaleDate: maxAir,
        dateConfidence: 'all_at_once_drop',
        partSummary: null,
        status: 'complete',
      };
    }
  }

  // Rule 3: Confirmed full episode schedule
  if (episodeCount >= 1 && dated.length === episodeCount) {
    const minAir = dated[0]!.airDate;
    const maxAir = dated[dated.length - 1]!.airDate;
    const status: SeasonStatus =
      maxAir <= todayNy ? 'complete' : minAir <= todayNy ? 'airing' : 'upcoming';
    return {
      premiereDate: minAir,
      finaleDate: maxAir,
      dateConfidence: 'confirmed',
      partSummary: null,
      status,
    };
  }

  // Rule 4: Estimated from partial episode schedule + cadence
  if (episodeCount > dated.length && dated.length >= 1) {
    const gaps: number[] = [];
    for (let i = 0; i < dated.length - 1; i++) {
      const g = diffDays(dated[i]!.airDate, dated[i + 1]!.airDate);
      if (g > 0) gaps.push(g);
    }
    let cadenceDays = 7;
    if (gaps.length > 0) {
      gaps.sort((a, b) => a - b);
      cadenceDays = gaps[Math.floor(gaps.length / 2)]!;
    }
    const lastDated = dated[dated.length - 1]!.airDate;
    const remaining = episodeCount - dated.length;
    const extrapolatedFinale = addDays(lastDated, cadenceDays * remaining);
    const status: SeasonStatus =
      premiereDate !== null && premiereDate <= todayNy ? 'airing' : 'upcoming';
    return {
      premiereDate,
      finaleDate: extrapolatedFinale,
      dateConfidence: 'estimated',
      partSummary: null,
      status,
    };
  }

  // Rule 5: Hiatus / TBD
  const status: SeasonStatus =
    premiereDate !== null && premiereDate <= todayNy ? 'hiatus' : 'upcoming';
  return {
    premiereDate,
    finaleDate: null,
    dateConfidence: 'hiatus_tbd',
    partSummary: null,
    status,
  };
}

/**
 * Computes next_check_at ISO timestamp based on volatility:
 * - airing or finale within 14 days: +24 hours
 * - hiatus_tbd / split_part_pending / upcoming: +72 hours
 * - complete (or movie): +7 days
 */
export function computeNextCheckAt(
  input:
    | { mediaType: 'movie' }
    | {
        mediaType: 'series';
        status: SeasonStatus;
        dateConfidence: DateConfidence;
        finaleDate: string | null;
      },
  now: Date = new Date(),
  todayNy: string = getTodayNewYork(now),
): string {
  let hours = 24 * 7; // default 7 days (complete / movie)

  if (input.mediaType === 'series') {
    const finaleWithin14Days =
      input.finaleDate !== null &&
      input.finaleDate >= todayNy &&
      diffDays(todayNy, input.finaleDate) <= 14;

    if (input.status === 'airing' || finaleWithin14Days) {
      hours = 24;
    } else if (
      input.dateConfidence === 'hiatus_tbd' ||
      input.dateConfidence === 'split_part_pending' ||
      input.status === 'upcoming' ||
      input.status === 'hiatus'
    ) {
      hours = 72;
    }
  }

  return new Date(now.getTime() + hours * 60 * 60 * 1000).toISOString();
}

/**
 * Exponential backoff for failing RSS feeds: 6h -> 24h -> 72h.
 */
export function computeFeedBackoffNextCheck(
  consecutiveFailures: number,
  now: Date = new Date(),
): string {
  const hours = consecutiveFailures <= 1 ? 6 : consecutiveFailures === 2 ? 24 : 72;
  return new Date(now.getTime() + hours * 60 * 60 * 1000).toISOString();
}

import { ScoreReason, ScoreResult } from '../domain/types';

export interface ScoringInput {
  genres: string[];
  voteAverage: number | null;
  voteCount: number | null;
  positiveGenres: Set<string>;
  explicitAvoidGenres: Set<string>;
  dismissedGenreCounts: Map<string, number>;
  citingSource: { sourceName: string; trustWeight: number } | null;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

/**
 * Deterministic 0-100 recommendation scoring engine (model_version = 'v1-det').
 */
export function computeDeterministicScore(input: ScoringInput): ScoreResult {
  let score = 50;
  const reasons: ScoreReason[] = [
    { factor: 'base', delta: 50, detail: 'Base neutral score' },
  ];

  // 1. Positive genre overlap (max +25)
  if (input.genres.length > 0 && input.positiveGenres.size > 0) {
    const matched = input.genres.filter((g) => input.positiveGenres.has(g));
    if (matched.length > 0) {
      const delta = Math.round(25 * (matched.length / Math.max(1, input.genres.length)));
      if (delta > 0) {
        score += delta;
        reasons.push({
          factor: 'positive_genres',
          delta,
          detail: `Matches liked genres: ${matched.join(', ')}`,
        });
      }
    }
  }

  // 2. Negative genre penalty (explicit genre_avoid + >= 2 dismissed items, clamped to [-20, 0])
  if (input.genres.length > 0) {
    const explicitMatched: string[] = [];
    const dismissedMatched: string[] = [];
    let rawPenalty = 0;

    for (const g of input.genres) {
      if (input.explicitAvoidGenres.has(g)) {
        rawPenalty -= 5;
        explicitMatched.push(g);
      }
      if ((input.dismissedGenreCounts.get(g) ?? 0) >= 2) {
        rawPenalty -= 5;
        dismissedMatched.push(g);
      }
    }

    const clampedPenalty = clamp(rawPenalty, -20, 0);
    if (clampedPenalty < 0) {
      score += clampedPenalty;
      const parts: string[] = [];
      if (explicitMatched.length > 0) {
        parts.push(`avoided genres (${explicitMatched.join(', ')})`);
      }
      if (dismissedMatched.length > 0) {
        parts.push(`repeatedly dismissed genres (${dismissedMatched.join(', ')})`);
      }
      reasons.push({
        factor: 'negative_genres',
        delta: clampedPenalty,
        detail: `Penalized for ${parts.join(' and ')}`,
      });
    }
  }

  // 3. TMDB baseline rating (-10 to +15, only when vote_count >= 50)
  if (
    input.voteAverage !== null &&
    input.voteCount !== null &&
    input.voteCount >= 50
  ) {
    const ratingDelta = clamp(
      Math.round(((input.voteAverage - 6.0) / 3.0) * 15),
      -10,
      15,
    );
    if (ratingDelta !== 0) {
      score += ratingDelta;
      reasons.push({
        factor: 'tmdb_rating',
        delta: ratingDelta,
        detail: `TMDB rating ${input.voteAverage.toFixed(1)}/10 (${input.voteCount} votes)`,
      });
    }
  }

  // 4. Configured source trust_weight bonus (0 to +20)
  if (input.citingSource && input.citingSource.trustWeight > 0) {
    const trustDelta = clamp(Math.round(input.citingSource.trustWeight), 0, 20);
    if (trustDelta > 0) {
      score += trustDelta;
      reasons.push({
        factor: 'source_trust',
        delta: trustDelta,
        detail: `Mentioned by configured source "${input.citingSource.sourceName}"`,
      });
    }
  }

  return {
    score: clamp(Math.round(score), 0, 100),
    reasons,
    modelVersion: 'v1-det',
  };
}

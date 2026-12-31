// Pure fuzzy matching, Damerau-Levenshtein similarity, and TMDB fallback query expansion

const STOP_WORDS = new Set(['a', 'an', 'and', 'at', 'by', 'for', 'in', 'of', 'on', 'or', 'the', 'to']);

export function normalizeSearchText(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/**
 * Optimal String Alignment (restricted Damerau-Levenshtein) distance.
 * Treats adjacent character transpositions as a single edit.
 */
export function damerauLevenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  const cols = n + 1;
  const dp = new Int32Array((m + 1) * cols);
  for (let i = 0; i <= m; i++) dp[i * cols] = i;
  for (let j = 0; j <= n; j++) dp[j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      let val = Math.min(
        (dp[(i - 1) * cols + j] ?? 0) + 1, // deletion
        (dp[i * cols + (j - 1)] ?? 0) + 1, // insertion
        (dp[(i - 1) * cols + (j - 1)] ?? 0) + cost, // substitution
      );
      if (
        i > 1 &&
        j > 1 &&
        a.charCodeAt(i - 1) === b.charCodeAt(j - 2) &&
        a.charCodeAt(i - 2) === b.charCodeAt(j - 1)
      ) {
        val = Math.min(val, (dp[(i - 2) * cols + (j - 2)] ?? 0) + 1); // transposition
      }
      dp[i * cols + j] = val;
    }
  }
  return dp[m * cols + n] ?? 0;
}

function tokenSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  if (b.startsWith(a) || a.startsWith(b)) {
    const minLen = Math.min(a.length, b.length);
    return Math.max(0.8, minLen / maxLen);
  }
  const dist = damerauLevenshtein(a, b);
  return Math.max(0, 1 - dist / maxLen);
}

/**
 * Computes a fuzzy match score in [0, ~1.05] for a candidate title against a query.
 * Higher is better; includes a tiny voteAverage tie-breaker so popular titles win ties.
 */
export function scoreFuzzyMatch(
  query: string,
  candidateName: string,
  voteAverage?: number | null,
): number {
  const nq = normalizeSearchText(query);
  const nc = normalizeSearchText(candidateName);
  if (!nq || !nc) return 0;

  let baseScore: number;

  if (nc === nq) {
    baseScore = 1.0;
  } else if (nc.startsWith(nq)) {
    baseScore = 0.94;
  } else if (nc.includes(nq)) {
    baseScore = 0.88;
  } else {
    const qTokens = nq.split(' ');
    const cTokens = nc.split(' ');

    // Best fuzzy match for each query token against any candidate token
    let weightedSum = 0;
    let totalWeight = 0;
    for (const qt of qTokens) {
      const weight = STOP_WORDS.has(qt) ? 0.5 : 1.0;
      let best = 0;
      for (const ct of cTokens) {
        const sim = tokenSimilarity(qt, ct);
        if (sim > best) best = sim;
      }
      weightedSum += best * weight;
      totalWeight += weight;
    }

    const tokenAvg = totalWeight > 0 ? weightedSum / totalWeight : 0;
    const wholeDist = damerauLevenshtein(nq, nc);
    const wholeSim = Math.max(0, 1 - wholeDist / Math.max(nq.length, nc.length));

    // Coverage penalty if candidate has way more unrelated words
    const extraTokenFactor =
      cTokens.length > qTokens.length ? Math.min(1, (qTokens.length + 1) / cTokens.length) : 1;

    baseScore = tokenAvg * 0.72 + wholeSim * 0.2 + tokenAvg * extraTokenFactor * 0.08;
  }

  // Small quality tie-breaker (max +0.05) so well-known titles outrank obscure 0-vote entries
  const voteBoost =
    typeof voteAverage === 'number' && voteAverage > 0 ? Math.min(voteAverage, 10) * 0.005 : 0;

  return baseScore + voteBoost;
}

/**
 * Generates up to 3 fallback TMDB search queries when the full query returns no results.
 * Designed to recover from typos in one word (e.g., "Mare of eastown" -> "Mare of", "Mare")
 * or typos in the second half of a single word (e.g., "Severence" -> "Sever").
 */
export function buildFallbackQueries(query: string): string[] {
  const normalized = normalizeSearchText(query);
  if (!normalized || normalized.length < 3) return [];

  const tokens = normalized.split(' ');
  const candidates: string[] = [];
  const seen = new Set<string>([normalized]);

  const addCandidate = (q: string) => {
    const trimmed = q.trim();
    if (trimmed.length >= 2 && !seen.has(trimmed)) {
      seen.add(trimmed);
      candidates.push(trimmed);
    }
  };

  if (tokens.length >= 2) {
    // 1. Drop the last word (e.g. "mare of eastown" -> "mare of")
    addCandidate(tokens.slice(0, -1).join(' '));

    // 2. Drop the first word (e.g. "mre of easttown" -> "of easttown" or "easttown")
    const withoutFirst = tokens.slice(1).filter((t, idx) => idx > 0 || !STOP_WORDS.has(t));
    if (withoutFirst.length > 0) {
      addCandidate(withoutFirst.join(' '));
    }

    // 3. First non-stopword token (or longest non-stopword token)
    const contentTokens = tokens.filter((t) => !STOP_WORDS.has(t) && t.length >= 3);
    const firstContent = contentTokens[0];
    if (firstContent) {
      addCandidate(firstContent);
      const longest = [...contentTokens].sort((a, b) => b.length - a.length)[0];
      if (longest) addCandidate(longest);
    }
  } else {
    // Single word: try a ~55% prefix (min 3-4 chars) to catch typos near the end
    const word = tokens[0] ?? '';
    if (word.length >= 5) {
      const prefixLen = Math.max(4, Math.floor(word.length * 0.55));
      addCandidate(word.slice(0, prefixLen));
    } else if (word.length === 4) {
      addCandidate(word.slice(0, 3));
    }
  }

  return candidates.slice(0, 3);
}

export interface FuzzyRankable {
  tmdbId: number;
  mediaType: string;
  name: string;
  voteAverage?: number | null;
}

export function rankFuzzyResults<T extends FuzzyRankable>(
  query: string,
  items: T[],
  options: { minScore?: number } = {},
): T[] {
  const minScore = options.minScore ?? 0;
  const dedup = new Map<string, { item: T; score: number; index: number }>();

  items.forEach((item, index) => {
    const key = `${item.mediaType}:${item.tmdbId}`;
    if (dedup.has(key)) return;
    const score = scoreFuzzyMatch(query, item.name, item.voteAverage);
    if (score >= minScore) {
      dedup.set(key, { item, score, index });
    }
  });

  return [...dedup.values()]
    .sort((a, b) => {
      if (Math.abs(b.score - a.score) > 1e-6) return b.score - a.score;
      return a.index - b.index;
    })
    .map((entry) => entry.item);
}

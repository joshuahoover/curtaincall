import type { WatchlistGroup } from './types';

export interface BatchRankEntry {
  id: string;
  originalIndex: number;
  rawRank: string;
}

export type ParseSortRankResult =
  | { valid: true; value: number }
  | { valid: false; error: string };

export type BatchReorderResult =
  | {
      ok: true;
      orderedIds: string[];
      changed: boolean;
      previewIndexById: Record<string, number>;
    }
  | {
      ok: false;
      errors: Record<string, string>;
      firstInvalidId: string;
    };

const VALID_RANK_PATTERN = /^(?:\d+(?:\.\d+)?|\.\d+)$/;

export function reorderArray<T>(
  items: readonly T[],
  fromIndex: number,
  toIndex: number,
): T[] {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= items.length ||
    toIndex >= items.length
  ) {
    return [...items];
  }
  const next = [...items];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved!);
  return next;
}

export function moveItemToEdge<T>(
  items: readonly T[],
  fromIndex: number,
  edge: 'top' | 'bottom',
): T[] {
  if (items.length < 2 || fromIndex < 0 || fromIndex >= items.length) {
    return [...items];
  }
  const targetIndex = edge === 'top' ? 0 : items.length - 1;
  return reorderArray(items, fromIndex, targetIndex);
}

/**
 * Merges a reordered subset of visible item IDs back into the full group order,
 * preserving hidden items (for example when a service filter is active under
 * end_date grouping) in their existing positions.
 */
export function mergeReorderedSubset(
  fullIds: readonly string[],
  visibleReorderedIds: readonly string[],
): string[] {
  if (visibleReorderedIds.length === 0) return [...fullIds];
  const visibleSet = new Set(visibleReorderedIds);
  const fullSet = new Set(fullIds);
  const queue = visibleReorderedIds.filter((id) => fullSet.has(id));
  if (queue.length === 0) return [...fullIds];

  let cursor = 0;
  return fullIds.map((id) => {
    if (!visibleSet.has(id)) return id;
    const replacement = queue[cursor];
    cursor += 1;
    return replacement ?? id;
  });
}

export function parseSortRankInput(raw: string): ParseSortRankResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: false, error: 'Enter a position number.' };
  }
  if (!VALID_RANK_PATTERN.test(trimmed)) {
    return {
      valid: false,
      error: 'Enter a number 0 or greater (decimals like 2.5 are allowed).',
    };
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0) {
    return {
      valid: false,
      error: 'Enter a number 0 or greater (decimals like 2.5 are allowed).',
    };
  }
  return { valid: true, value };
}

/**
 * Computes the new item order from batch-edited rank inputs.
 *
 * Tie-breaking matches human intent when duplicate numbers are entered:
 * - Items moved UP to a target rank (rank < originalRank) sort BEFORE unedited items at that rank.
 * - Unedited items at their original rank stay in the middle tier.
 * - Items moved DOWN to a target rank (rank > originalRank) sort AFTER unedited items at that rank.
 * - Ties within the same tier preserve original relative order.
 */
export function computeBatchReorderedIds(
  entries: ReadonlyArray<BatchRankEntry>,
): BatchReorderResult {
  const errors: Record<string, string> = {};
  let firstInvalidId: string | null = null;

  const parsed: Array<{
    id: string;
    originalIndex: number;
    rank: number;
    tier: -1 | 0 | 1;
  }> = [];

  for (const entry of entries) {
    const result = parseSortRankInput(entry.rawRank);
    if (!result.valid) {
      errors[entry.id] = result.error;
      if (firstInvalidId === null) {
        firstInvalidId = entry.id;
      }
      continue;
    }

    const originalRank = entry.originalIndex + 1;
    const tier: -1 | 0 | 1 =
      result.value < originalRank ? -1 : result.value > originalRank ? 1 : 0;

    parsed.push({
      id: entry.id,
      originalIndex: entry.originalIndex,
      rank: result.value,
      tier,
    });
  }

  if (firstInvalidId !== null) {
    return { ok: false, errors, firstInvalidId };
  }

  const sorted = [...parsed].sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (a.tier !== b.tier) return a.tier - b.tier;
    return a.originalIndex - b.originalIndex;
  });

  const orderedIds = sorted.map((item) => item.id);
  const previewIndexById: Record<string, number> = {};
  let changed = false;

  for (let i = 0; i < orderedIds.length; i++) {
    const id = orderedIds[i]!;
    previewIndexById[id] = i;
    if (id !== entries[i]?.id) {
      changed = true;
    }
  }

  return {
    ok: true,
    orderedIds,
    changed,
    previewIndexById,
  };
}

function formatCleanRankNumber(value: number): string {
  const rounded = Number(value.toFixed(4));
  return String(rounded);
}

/**
 * Returns the rank string to assign to `targetId` so it moves to the very top
 * or very bottom of the batch draft without disturbing other rows' inputs.
 */
export function computeQuickEdgeRankValue(
  entries: ReadonlyArray<BatchRankEntry>,
  targetId: string,
  edge: 'top' | 'bottom',
): string {
  if (entries.length <= 1) return '1';

  const defaultCandidate = edge === 'top' ? '1' : String(entries.length);
  const desiredIndex = edge === 'top' ? 0 : entries.length - 1;

  const validOthers = entries
    .filter((entry) => entry.id !== targetId)
    .map((entry) => ({ entry, parsed: parseSortRankInput(entry.rawRank) }))
    .filter(
      (x): x is { entry: BatchRankEntry; parsed: { valid: true; value: number } } =>
        x.parsed.valid,
    );

  // If all entries (with candidate) are valid, test whether the clean default ("1" or "N") lands at the edge.
  if (validOthers.length === entries.length - 1) {
    const simulated = entries.map((entry) =>
      entry.id === targetId ? { ...entry, rawRank: defaultCandidate } : entry,
    );
    const result = computeBatchReorderedIds(simulated);
    if (result.ok && result.previewIndexById[targetId] === desiredIndex) {
      return defaultCandidate;
    }
  }

  if (edge === 'top') {
    const minOther = validOthers.reduce(
      (min, item) => Math.min(min, item.parsed.value),
      Number.POSITIVE_INFINITY,
    );
    if (!Number.isFinite(minOther) || minOther > 1) return '1';
    if (minOther > 0.5) return '0.5';
    if (minOther > 0.001) return formatCleanRankNumber(minOther / 2);
    return '0';
  }

  const maxOther = validOthers.reduce(
    (max, item) => Math.max(max, item.parsed.value),
    entries.length,
  );
  return String(Math.floor(maxOther) + 1);
}

export interface AutoScrollOptions {
  edgeZonePx?: number;
  maxSpeedPxPerSec?: number;
}

/**
 * Computes the vertical scroll delta (in CSS pixels) for viewport edge
 * auto-scrolling during a pointer drag.
 */
export function computeEdgeAutoScrollDelta(
  pointerY: number,
  viewportHeight: number,
  dtSeconds: number,
  options?: AutoScrollOptions,
): number {
  if (viewportHeight <= 0 || dtSeconds <= 0) return 0;

  const edgeZone =
    options?.edgeZonePx ?? Math.min(88, Math.max(48, viewportHeight * 0.14));
  const maxSpeed = options?.maxSpeedPxPerSec ?? 900;

  if (edgeZone <= 0 || maxSpeed <= 0) return 0;

  if (pointerY < edgeZone) {
    const distanceIntoZone = edgeZone - pointerY;
    const intensity = Math.min(1, Math.max(0, distanceIntoZone / edgeZone));
    return -(maxSpeed * intensity * intensity * dtSeconds);
  }

  const bottomStart = viewportHeight - edgeZone;
  if (pointerY > bottomStart) {
    const distanceIntoZone = pointerY - bottomStart;
    const intensity = Math.min(1, Math.max(0, distanceIntoZone / edgeZone));
    return maxSpeed * intensity * intensity * dtSeconds;
  }

  return 0;
}

/**
 * Extracts the deduplicated global item ID order from any grouped watchlist view,
 * using each item's 1-based globalRank when present.
 */
export function extractGlobalOrderedIds(groups: readonly WatchlistGroup[]): string[] {
  const seen = new Map<string, { rank: number; firstSeen: number }>();
  let order = 0;

  for (const group of groups) {
    for (const item of group.items) {
      if (!seen.has(item.id)) {
        seen.set(item.id, {
          rank: item.globalRank ?? Number.POSITIVE_INFINITY,
          firstSeen: order++,
        });
      }
    }
  }

  return [...seen.entries()]
    .sort(([, a], [, b]) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      return a.firstSeen - b.firstSeen;
    })
    .map(([id]) => id);
}

/**
 * Re-projects all watchlist groups using a new global item ID order so every
 * group (including multi-service titles) reflects updated global ranks immediately.
 */
export function projectGroupsWithGlobalOrder(
  groups: readonly WatchlistGroup[],
  nextGlobalIds: readonly string[],
): WatchlistGroup[] {
  const rankById = new Map<string, number>();
  for (let i = 0; i < nextGlobalIds.length; i++) {
    rankById.set(nextGlobalIds[i]!, i + 1);
  }

  return groups.map((group) => {
    const sortedItems = [...group.items]
      .sort((a, b) => {
        const aRank = rankById.get(a.id) ?? a.globalRank ?? Number.POSITIVE_INFINITY;
        const bRank = rankById.get(b.id) ?? b.globalRank ?? Number.POSITIVE_INFINITY;
        return aRank - bRank;
      })
      .map((item) => {
        const nextRank = rankById.get(item.id);
        return nextRank !== undefined ? { ...item, globalRank: nextRank } : item;
      });

    return {
      ...group,
      items: sortedItems,
    };
  });
}

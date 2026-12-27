import { describe, expect, it } from 'vitest';
import {
  type BatchRankEntry,
  computeBatchReorderedIds,
  computeEdgeAutoScrollDelta,
  computeQuickEdgeRankValue,
  mergeReorderedSubset,
  moveItemToEdge,
  parseSortRankInput,
  reorderArray,
} from '../src/domain/ordering';

function makeEntries(ranks: Array<[string, string]>): BatchRankEntry[] {
  return ranks.map(([id, rawRank], originalIndex) => ({
    id,
    originalIndex,
    rawRank,
  }));
}

describe('reorderArray & moveItemToEdge', () => {
  it('moves items without mutating the original array', () => {
    const items = ['a', 'b', 'c', 'd'];
    expect(reorderArray(items, 3, 1)).toEqual(['a', 'd', 'b', 'c']);
    expect(items).toEqual(['a', 'b', 'c', 'd']);
  });

  it('moves items cleanly to top or bottom', () => {
    const items = ['a', 'b', 'c', 'd'];
    expect(moveItemToEdge(items, 2, 'top')).toEqual(['c', 'a', 'b', 'd']);
    expect(moveItemToEdge(items, 1, 'bottom')).toEqual(['a', 'c', 'd', 'b']);
    expect(moveItemToEdge(items, 0, 'top')).toEqual(['a', 'b', 'c', 'd']);
    expect(moveItemToEdge(items, 3, 'bottom')).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('mergeReorderedSubset', () => {
  it('keeps hidden items in their exact slots when reordering a filtered subset', () => {
    const full = ['hulu-1', 'netflix-1', 'hulu-2', 'netflix-2', 'netflix-3'];
    const merged = mergeReorderedSubset(full, ['netflix-3', 'netflix-1', 'netflix-2']);
    expect(merged).toEqual(['hulu-1', 'netflix-3', 'hulu-2', 'netflix-1', 'netflix-2']);
  });

  it('returns the full reordered list when all items are visible', () => {
    expect(mergeReorderedSubset(['a', 'b', 'c'], ['c', 'a', 'b'])).toEqual(['c', 'a', 'b']);
  });
});

describe('parseSortRankInput', () => {
  it('accepts zero, integers, and decimals with optional whitespace', () => {
    expect(parseSortRankInput('1')).toEqual({ valid: true, value: 1 });
    expect(parseSortRankInput(' 42 ')).toEqual({ valid: true, value: 42 });
    expect(parseSortRankInput('2.5')).toEqual({ valid: true, value: 2.5 });
    expect(parseSortRankInput('.5')).toEqual({ valid: true, value: 0.5 });
    expect(parseSortRankInput('0')).toEqual({ valid: true, value: 0 });
  });

  it('rejects empty, negative, non-numeric, and scientific notation inputs', () => {
    expect(parseSortRankInput('').valid).toBe(false);
    expect(parseSortRankInput('   ').valid).toBe(false);
    expect(parseSortRankInput('-1').valid).toBe(false);
    expect(parseSortRankInput('abc').valid).toBe(false);
    expect(parseSortRankInput('1e3').valid).toBe(false);
    expect(parseSortRankInput('1.2.3').valid).toBe(false);
  });
});

describe('computeBatchReorderedIds', () => {
  it('places an item moved UP to an occupied rank ahead of the unedited item', () => {
    const res = computeBatchReorderedIds(
      makeEntries([
        ['a', '1'],
        ['b', '2'],
        ['c', '3'],
        ['d', '4'],
        ['e', '1'],
      ]),
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.changed).toBe(true);
      expect(res.orderedIds).toEqual(['e', 'a', 'b', 'c', 'd']);
      expect(res.previewIndexById['e']).toBe(0);
      expect(res.previewIndexById['a']).toBe(1);
    }
  });

  it('places an item moved DOWN to an occupied rank after the unedited item', () => {
    const res = computeBatchReorderedIds(
      makeEntries([
        ['a', '3'],
        ['b', '2'],
        ['c', '3'],
        ['d', '4'],
        ['e', '5'],
      ]),
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.changed).toBe(true);
      expect(res.orderedIds).toEqual(['b', 'c', 'a', 'd', 'e']);
      expect(res.previewIndexById['a']).toBe(2);
    }
  });

  it('supports decimals to slot items cleanly between neighbors and swaps', () => {
    const decimalRes = computeBatchReorderedIds(
      makeEntries([
        ['a', '1'],
        ['b', '2'],
        ['c', '3'],
        ['d', '4'],
        ['e', '2.5'],
      ]),
    );
    expect(decimalRes.ok).toBe(true);
    if (decimalRes.ok) {
      expect(decimalRes.orderedIds).toEqual(['a', 'b', 'e', 'c', 'd']);
    }

    const swapRes = computeBatchReorderedIds(
      makeEntries([
        ['a', '5'],
        ['b', '2'],
        ['c', '3'],
        ['d', '4'],
        ['e', '1'],
      ]),
    );
    expect(swapRes.ok).toBe(true);
    if (swapRes.ok) {
      expect(swapRes.orderedIds).toEqual(['e', 'b', 'c', 'd', 'a']);
    }
  });

  it('reports changed=false when ranks keep the same order', () => {
    const res = computeBatchReorderedIds(
      makeEntries([
        ['a', '1'],
        ['b', '2'],
        ['c', '3'],
      ]),
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.changed).toBe(false);
      expect(res.orderedIds).toEqual(['a', 'b', 'c']);
    }
  });

  it('returns per-item errors and firstInvalidId when any input is invalid', () => {
    const res = computeBatchReorderedIds(
      makeEntries([
        ['a', '1'],
        ['b', ''],
        ['c', '-3'],
      ]),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.firstInvalidId).toBe('b');
      expect(Object.keys(res.errors)).toEqual(['b', 'c']);
    }
  });
});

describe('computeQuickEdgeRankValue', () => {
  it('assigns "1" for a clean move to top and drops below existing top edits on repeat', () => {
    const base = makeEntries([
      ['a', '1'],
      ['b', '2'],
      ['c', '3'],
      ['d', '4'],
    ]);
    expect(computeQuickEdgeRankValue(base, 'c', 'top')).toBe('1');

    const afterFirstTop = makeEntries([
      ['a', '1'],
      ['b', '2'],
      ['c', '1'],
      ['d', '4'],
    ]);
    const secondTop = computeQuickEdgeRankValue(afterFirstTop, 'd', 'top');
    const simulated = afterFirstTop.map((e) =>
      e.id === 'd' ? { ...e, rawRank: secondTop } : e,
    );
    const res = computeBatchReorderedIds(simulated);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.orderedIds[0]).toBe('d');
      expect(res.orderedIds[1]).toBe('c');
    }
  });

  it('assigns N for a clean move to bottom and increments past existing bottom edits', () => {
    const base = makeEntries([
      ['a', '1'],
      ['b', '2'],
      ['c', '3'],
      ['d', '4'],
    ]);
    expect(computeQuickEdgeRankValue(base, 'a', 'bottom')).toBe('4');

    const afterFirstBottom = makeEntries([
      ['a', '4'],
      ['b', '2'],
      ['c', '3'],
      ['d', '4'],
    ]);
    const secondBottom = computeQuickEdgeRankValue(afterFirstBottom, 'b', 'bottom');
    const simulated = afterFirstBottom.map((e) =>
      e.id === 'b' ? { ...e, rawRank: secondBottom } : e,
    );
    const res = computeBatchReorderedIds(simulated);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.orderedIds[res.orderedIds.length - 1]).toBe('b');
      expect(res.orderedIds[res.orderedIds.length - 2]).toBe('a');
    }
  });
});

describe('computeEdgeAutoScrollDelta', () => {
  it('returns 0 in the safe middle zone or with invalid bounds', () => {
    expect(computeEdgeAutoScrollDelta(400, 800, 0.016)).toBe(0);
    expect(computeEdgeAutoScrollDelta(20, 0, 0.016)).toBe(0);
    expect(computeEdgeAutoScrollDelta(20, 800, 0)).toBe(0);
  });

  it('scrolls up near top edge and accelerates closer to the edge', () => {
    const gentle = computeEdgeAutoScrollDelta(60, 800, 0.016, { edgeZonePx: 80, maxSpeedPxPerSec: 800 });
    const fast = computeEdgeAutoScrollDelta(10, 800, 0.016, { edgeZonePx: 80, maxSpeedPxPerSec: 800 });
    const clamped = computeEdgeAutoScrollDelta(-50, 800, 0.016, { edgeZonePx: 80, maxSpeedPxPerSec: 800 });
    expect(gentle).toBeLessThan(0);
    expect(fast).toBeLessThan(gentle);
    expect(clamped).toBeCloseTo(-800 * 0.016, 5);
  });

  it('scrolls down near bottom edge and accelerates closer to the edge', () => {
    const gentle = computeEdgeAutoScrollDelta(740, 800, 0.016, { edgeZonePx: 80, maxSpeedPxPerSec: 800 });
    const fast = computeEdgeAutoScrollDelta(790, 800, 0.016, { edgeZonePx: 80, maxSpeedPxPerSec: 800 });
    const clamped = computeEdgeAutoScrollDelta(900, 800, 0.016, { edgeZonePx: 80, maxSpeedPxPerSec: 800 });
    expect(gentle).toBeGreaterThan(0);
    expect(fast).toBeGreaterThan(gentle);
    expect(clamped).toBeCloseTo(800 * 0.016, 5);
  });
});

import { useCallback, useEffect, useRef, useState } from 'react';
import type { SearchResult } from '../domain/types';
import { api } from './api';

interface UseTitleSearchOptions {
  debounceMs?: number;
  minLength?: number;
  limit?: number;
  enabled?: boolean;
}

export function useTitleSearch(options: UseTitleSearchOptions = {}) {
  const { debounceMs = 260, minLength = 2, limit = 8, enabled = true } = options;

  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [searchedQuery, setSearchedQuery] = useState('');
  const [error, setError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const reqIdRef = useRef(0);

  const runSearch = useCallback(
    async (rawQuery: string) => {
      const trimmed = rawQuery.trim();
      if (trimmed.length < minLength) {
        abortRef.current?.abort();
        setResults([]);
        setSearching(false);
        setHasSearched(false);
        setSearchedQuery('');
        setError(null);
        return;
      }

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const reqId = ++reqIdRef.current;

      setSearching(true);
      setError(null);

      try {
        const res = await api.searchTitles(trimmed, controller.signal);
        if (reqId !== reqIdRef.current) return;
        setResults(res.results.slice(0, limit));
        setHasSearched(true);
        setSearchedQuery(trimmed);
      } catch (err) {
        if (controller.signal.aborted) return;
        if (reqId !== reqIdRef.current) return;
        setError(err instanceof Error ? err.message : 'Search failed');
        setResults([]);
        setHasSearched(true);
        setSearchedQuery(trimmed);
      } finally {
        if (reqId === reqIdRef.current) {
          setSearching(false);
        }
      }
    },
    [limit, minLength],
  );

  useEffect(() => {
    if (!enabled) return;
    const trimmed = query.trim();
    if (trimmed.length < minLength) {
      abortRef.current?.abort();
      setResults([]);
      setSearching(false);
      setHasSearched(false);
      setSearchedQuery('');
      setError(null);
      return;
    }

    const timer = window.setTimeout(() => {
      void runSearch(trimmed);
    }, debounceMs);

    return () => {
      window.clearTimeout(timer);
    };
  }, [debounceMs, enabled, minLength, query, runSearch]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const searchNow = useCallback(
    async (overrideQuery?: string) => {
      await runSearch(overrideQuery ?? query);
    },
    [query, runSearch],
  );

  const reset = useCallback(() => {
    abortRef.current?.abort();
    reqIdRef.current += 1;
    setQuery('');
    setResults([]);
    setSearching(false);
    setHasSearched(false);
    setSearchedQuery('');
    setError(null);
  }, []);

  return {
    query,
    setQuery,
    results,
    searching,
    hasSearched,
    searchedQuery,
    error,
    setError,
    searchNow,
    reset,
  };
}

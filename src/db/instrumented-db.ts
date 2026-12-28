/**
 * Shared D1 safety constants, chunking helpers, and lightweight request-scoped
 * performance telemetry for Cloudflare Workers + D1.
 */

/** Cloudflare D1 enforces a hard maximum of 100 bound parameters per SQL statement. */
export const D1_MAX_BOUND_PARAMS = 100;

/**
 * Safe chunk size for dynamic `IN (?, ?, ...)` queries so callers always leave
 * headroom for additional bound predicates in the same statement.
 */
export const D1_SAFE_PARAM_CHUNK_SIZE = 90;

export function chunkArray<T>(
  items: readonly T[],
  chunkSize: number = D1_SAFE_PARAM_CHUNK_SIZE,
): T[][] {
  if (chunkSize <= 0 || chunkSize > D1_MAX_BOUND_PARAMS) {
    throw new Error(`Invalid D1 chunkSize ${chunkSize}; must be between 1 and ${D1_MAX_BOUND_PARAMS}`);
  }
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

export interface D1ExecutedQuery {
  sql: string;
  params: unknown[];
  boundParamCount: number;
  method: 'all' | 'first' | 'run' | 'raw' | 'batch' | 'exec';
  rowsRead: number;
  rowsWritten: number;
  durationMs: number;
}

export interface D1MetricsSnapshot {
  statements: number;
  roundTrips: number;
  rowsRead: number;
  rowsWritten: number;
  sqlDurationMs: number;
  maxBoundParams: number;
  queries: D1ExecutedQuery[];
}

export interface D1WarningThresholds {
  rowsRead: number;
  rowsWritten: number;
  roundTrips: number;
  sqlDurationMs: number;
}

export const DEFAULT_HTTP_D1_THRESHOLDS: D1WarningThresholds = {
  rowsRead: 3500,
  rowsWritten: 100,
  roundTrips: 20,
  sqlDurationMs: 500,
};

export const DEFAULT_JOB_D1_THRESHOLDS: D1WarningThresholds = {
  rowsRead: 10000,
  rowsWritten: 500,
  roundTrips: 80,
  sqlDurationMs: 2500,
};

export interface InstrumentD1Options {
  /** Capture per-query SQL and params (enable in tests; omit in production to minimize overhead). */
  recordQueries?: boolean;
  /**
   * When true, throws immediately if a statement binds more than D1_MAX_BOUND_PARAMS (100).
   * Useful in tests because local SQLite may allow >100 variables while production D1 rejects them.
   */
  enforceParamLimit?: boolean;
  /**
   * When true, routes `.first()` through `.all()` so `meta.rows_read` is populated in test profiling.
   * Leave false in production so native `.first()` behavior is untouched.
   */
  measureFirstViaAll?: boolean;
}

interface StatementMeta {
  raw: D1PreparedStatement;
  sql: string;
  params: unknown[];
}

export interface InstrumentedD1Handle {
  db: D1Database;
  getMetrics: () => D1MetricsSnapshot;
  resetMetrics: () => void;
  warnIfExceeded: (
    context: Record<string, unknown>,
    thresholds?: D1WarningThresholds,
  ) => boolean;
}

export function createInstrumentedD1(
  rawDb: D1Database,
  options: InstrumentD1Options = {},
): InstrumentedD1Handle {
  const recordQueries = options.recordQueries ?? false;
  const enforceParamLimit = options.enforceParamLimit ?? false;
  const measureFirstViaAll = options.measureFirstViaAll ?? false;

  const statementMetaMap = new WeakMap<D1PreparedStatement, StatementMeta>();

  let statements = 0;
  let roundTrips = 0;
  let rowsRead = 0;
  let rowsWritten = 0;
  let sqlDurationMs = 0;
  let maxBoundParams = 0;
  let queries: D1ExecutedQuery[] = [];

  function resetMetrics(): void {
    statements = 0;
    roundTrips = 0;
    rowsRead = 0;
    rowsWritten = 0;
    sqlDurationMs = 0;
    maxBoundParams = 0;
    queries = [];
  }

  function recordStatement(
    meta: StatementMeta,
    method: D1ExecutedQuery['method'],
    resultMeta?: Partial<D1Meta>,
    fallbackDurationMs = 0,
  ): void {
    const rRead = typeof resultMeta?.rows_read === 'number' ? resultMeta.rows_read : 0;
    const rWritten = typeof resultMeta?.rows_written === 'number' ? resultMeta.rows_written : 0;
    const dur = typeof resultMeta?.duration === 'number' ? resultMeta.duration : fallbackDurationMs;

    statements += 1;
    rowsRead += rRead;
    rowsWritten += rWritten;
    sqlDurationMs += dur;
    if (meta.params.length > maxBoundParams) {
      maxBoundParams = meta.params.length;
    }

    if (recordQueries) {
      queries.push({
        sql: meta.sql,
        params: meta.params,
        boundParamCount: meta.params.length,
        method,
        rowsRead: rRead,
        rowsWritten: rWritten,
        durationMs: dur,
      });
    }
  }

  function checkParamLimit(sql: string, params: unknown[]): void {
    if (params.length > maxBoundParams) {
      maxBoundParams = params.length;
    }
    if (params.length > D1_MAX_BOUND_PARAMS) {
      const msg = `D1 bound parameter limit exceeded: ${params.length} > ${D1_MAX_BOUND_PARAMS} in query: ${sql.replace(/\s+/g, ' ').trim().slice(0, 160)}`;
      if (enforceParamLimit) {
        throw new Error(msg);
      }
      console.error(
        JSON.stringify({
          event: 'd1_param_limit_exceeded',
          boundParams: params.length,
          limit: D1_MAX_BOUND_PARAMS,
          sqlPreview: sql.replace(/\s+/g, ' ').trim().slice(0, 160),
        }),
      );
    }
  }

  function wrapStatement(
    rawStmt: D1PreparedStatement,
    sql: string,
    params: unknown[],
  ): D1PreparedStatement {
    const meta: StatementMeta = { raw: rawStmt, sql, params };

    const proxy = new Proxy(rawStmt, {
      get(target, prop, receiver) {
        if (prop === 'bind') {
          return (...values: unknown[]) => {
            checkParamLimit(sql, values);
            const boundRaw = target.bind(...values);
            return wrapStatement(boundRaw, sql, values);
          };
        }

        if (prop === 'all') {
          return async <T = Record<string, unknown>>() => {
            roundTrips += 1;
            const started = performance.now();
            const res = await target.all<T>();
            recordStatement(meta, 'all', res.meta, performance.now() - started);
            return res;
          };
        }

        if (prop === 'run') {
          return async <T = Record<string, unknown>>() => {
            roundTrips += 1;
            const started = performance.now();
            const res = await target.run<T>();
            recordStatement(meta, 'run', res.meta, performance.now() - started);
            return res;
          };
        }

        if (prop === 'first') {
          return async <T = Record<string, unknown>>(colName?: string) => {
            roundTrips += 1;
            const started = performance.now();
            if (measureFirstViaAll) {
              const res = await target.all<Record<string, unknown>>();
              recordStatement(meta, 'first', res.meta, performance.now() - started);
              const firstRow = res.results[0];
              if (!firstRow) return null;
              if (colName !== undefined) {
                return (firstRow[colName] ?? null) as T | null;
              }
              return firstRow as T;
            }
            const value =
              colName !== undefined
                ? await target.first<T>(colName)
                : await target.first<T>();
            recordStatement(meta, 'first', undefined, performance.now() - started);
            return value;
          };
        }

        if (prop === 'raw') {
          return async (rawOptions?: { columnNames?: boolean }) => {
            roundTrips += 1;
            const started = performance.now();
            const res = rawOptions?.columnNames
              ? await target.raw({ columnNames: true })
              : await target.raw({ columnNames: false });
            recordStatement(meta, 'raw', undefined, performance.now() - started);
            return res;
          };
        }

        const val = Reflect.get(target, prop, receiver);
        return typeof val === 'function' ? val.bind(target) : val;
      },
    });

    statementMetaMap.set(proxy, meta);
    return proxy;
  }

  const dbProxy = new Proxy(rawDb, {
    get(target, prop, receiver) {
      if (prop === 'prepare') {
        return (query: string) => {
          const rawStmt = target.prepare(query);
          return wrapStatement(rawStmt, query, []);
        };
      }

      if (prop === 'batch') {
        return async <T = unknown>(batchStatements: D1PreparedStatement[]) => {
          if (batchStatements.length === 0) {
            return [];
          }
          roundTrips += 1;
          const metas: Array<StatementMeta | undefined> = [];
          const unwrapped: D1PreparedStatement[] = batchStatements.map((stmt) => {
            const meta = statementMetaMap.get(stmt);
            metas.push(meta);
            return meta ? meta.raw : stmt;
          });
          const started = performance.now();
          const results = await target.batch<T>(unwrapped);
          const elapsed = performance.now() - started;
          for (let i = 0; i < results.length; i++) {
            const meta = metas[i] ?? { raw: unwrapped[i]!, sql: '<untracked>', params: [] };
            recordStatement(meta, 'batch', results[i]?.meta, i === 0 ? elapsed : 0);
          }
          return results;
        };
      }

      if (prop === 'exec') {
        return async (query: string) => {
          roundTrips += 1;
          const started = performance.now();
          const res = await target.exec(query);
          statements += res.count ?? 1;
          sqlDurationMs += res.duration ?? performance.now() - started;
          if (recordQueries) {
            queries.push({
              sql: query,
              params: [],
              boundParamCount: 0,
              method: 'exec',
              rowsRead: 0,
              rowsWritten: 0,
              durationMs: res.duration ?? 0,
            });
          }
          return res;
        };
      }

      const val = Reflect.get(target, prop, receiver);
      return typeof val === 'function' ? val.bind(target) : val;
    },
  });

  function getMetrics(): D1MetricsSnapshot {
    return {
      statements,
      roundTrips,
      rowsRead,
      rowsWritten,
      sqlDurationMs: Number(sqlDurationMs.toFixed(2)),
      maxBoundParams,
      queries: [...queries],
    };
  }

  function warnIfExceeded(
    context: Record<string, unknown>,
    thresholds: D1WarningThresholds = DEFAULT_HTTP_D1_THRESHOLDS,
  ): boolean {
    const breached: string[] = [];
    if (rowsRead > thresholds.rowsRead) breached.push(`rowsRead(${rowsRead}>${thresholds.rowsRead})`);
    if (rowsWritten > thresholds.rowsWritten) {
      breached.push(`rowsWritten(${rowsWritten}>${thresholds.rowsWritten})`);
    }
    if (roundTrips > thresholds.roundTrips) {
      breached.push(`roundTrips(${roundTrips}>${thresholds.roundTrips})`);
    }
    if (sqlDurationMs > thresholds.sqlDurationMs) {
      breached.push(`sqlDurationMs(${sqlDurationMs.toFixed(1)}>${thresholds.sqlDurationMs})`);
    }
    if (maxBoundParams > D1_MAX_BOUND_PARAMS) {
      breached.push(`maxBoundParams(${maxBoundParams}>${D1_MAX_BOUND_PARAMS})`);
    }

    if (breached.length > 0) {
      console.warn(
        JSON.stringify({
          event: 'd1_perf_warning',
          breached,
          statements,
          roundTrips,
          rowsRead,
          rowsWritten,
          sqlDurationMs: Number(sqlDurationMs.toFixed(2)),
          maxBoundParams,
          ...context,
        }),
      );
      return true;
    }
    return false;
  }

  return {
    db: dbProxy,
    getMetrics,
    resetMetrics,
    warnIfExceeded,
  };
}

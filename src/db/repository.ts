import {
  AvailabilityRecord,
  AvailabilityWithProvider,
  DateConfidence,
  DEFAULT_WATCHLIST_VIEW_PREFERENCES,
  EmailOtpCodeRecord,
  GroupByOption,
  MediaType,
  MISS_REMOVAL_THRESHOLD,
  MonetizationType,
  PrefType,
  ProviderRecord,
  ReviewStatus,
  SeasonRecord,
  SeasonStatus,
  SessionRecord,
  SortOption,
  SourceMentionRecord,
  SourceRecord,
  SourceType,
  SyncStatus,
  TastePreferenceRecord,
  TitleRecord,
  UpstreamProvider,
  UserRecord,
  UserRole,
  WatchlistItemRecord,
  WatchlistShareInfo,
  WatchlistState,
  WatchlistViewPreferences,
} from '../domain/types';
import { chunkArray } from './instrumented-db';

export interface UpsertTitleInput {
  mediaType: MediaType;
  tmdbId: number;
  name: string;
  releaseYear: number | null;
  releaseDate: string | null;
  overviewShort: string | null;
  posterPath?: string | null;
  genres: string[];
  voteAverage: number | null;
  voteCount: number | null;
  syncStatus?: SyncStatus;
  lastCheckedAt?: string | null;
  lastChangedAt?: string | null;
  nextCheckAt?: string | null;
  nowIso: string;
}

export interface UpsertSeasonInput {
  titleId: string;
  seasonNumber: number;
  episodeCount: number | null;
  premiereDate: string | null;
  finaleDate: string | null;
  dateConfidence: DateConfidence;
  partSummary: string | null;
  status: SeasonStatus;
  syncStatus?: SyncStatus;
  lastCheckedAt: string;
  nextCheckAt: string;
}

export interface UpsertSourceMentionInput {
  sourceId: string;
  titleId: string;
  seasonId: string | null;
  itemGuid: string;
  itemUrl: string;
  itemTitle: string;
  shortAttribution: string;
  publishedAt: string | null;
}

export type WatchlistQueryScope = 'active' | 'watched' | 'visible';

export interface WatchlistJoinedRow {
  watchlist: WatchlistItemRecord;
  title: TitleRecord;
  season: SeasonRecord | null;
  availability: AvailabilityWithProvider[];
  providerOverrideName: string | null;
  providerOverrideLogoPath: string | null;
}

export interface InboxJoinedRow {
  mention: SourceMentionRecord;
  source: SourceRecord;
  title: TitleRecord;
  season: SeasonRecord | null;
  availability: AvailabilityWithProvider[];
}

export interface TitleSourceTrustRow {
  title_id: string;
  source_name: string;
  trust_weight: number;
}

export interface WatchlistShareLookup extends WatchlistShareInfo {
  userId: string;
  ownerDisplayName: string;
}

const ADDON_NAME_REGEX = /(Amazon|Apple TV|Roku) Channel$/i;

export class Repository {
  constructor(private readonly db: D1Database) {}

  // --- Users & Sessions ---

  async getUserById(id: string): Promise<UserRecord | null> {
    return this.db
      .prepare('SELECT * FROM users WHERE id = ?')
      .bind(id)
      .first<UserRecord>();
  }

  async getUserByEmail(email: string): Promise<UserRecord | null> {
    return this.db
      .prepare('SELECT * FROM users WHERE email = ?')
      .bind(email.trim().toLowerCase())
      .first<UserRecord>();
  }

  async createUser(input: {
    id?: string;
    email: string;
    displayName: string;
    passwordHash: string | null;
    role: UserRole;
    nowIso: string;
  }): Promise<UserRecord> {
    const id = input.id ?? crypto.randomUUID();
    const email = input.email.trim().toLowerCase();
    await this.db
      .prepare(
        `INSERT INTO users (id, email, display_name, password_hash, role, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(id, email, input.displayName.trim(), input.passwordHash, input.role, input.nowIso, input.nowIso)
      .run();

    const created = await this.getUserById(id);
    if (!created) {
      throw new Error('Failed to create user');
    }
    return created;
  }

  async updateUserProfile(
    userId: string,
    displayName: string,
    nowIso: string,
  ): Promise<UserRecord | null> {
    const res = await this.db
      .prepare('UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?')
      .bind(displayName.trim(), nowIso, userId)
      .run();
    if ((res.meta.changes ?? 0) === 0) return null;
    return this.getUserById(userId);
  }

  async updateUserPassword(
    userId: string,
    passwordHash: string,
    nowIso: string,
  ): Promise<boolean> {
    const res = await this.db
      .prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')
      .bind(passwordHash, nowIso, userId)
      .run();
    return (res.meta.changes ?? 0) > 0;
  }

  async createSession(input: {
    userId: string;
    tokenHash: string;
    expiresAt: string;
    nowIso: string;
  }): Promise<SessionRecord> {
    const id = crypto.randomUUID();
    await this.db
      .prepare(
        `INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(id, input.userId, input.tokenHash, input.expiresAt, input.nowIso, input.nowIso)
      .run();
    return {
      id,
      user_id: input.userId,
      token_hash: input.tokenHash,
      expires_at: input.expiresAt,
      created_at: input.nowIso,
      last_seen_at: input.nowIso,
    };
  }

  /**
   * Atomically creates a session only if the user's password_hash still matches
   * the value verified before async PBKDF2 hashing.
   */
  async createSessionIfPasswordHashMatches(input: {
    userId: string;
    expectedPasswordHash: string;
    tokenHash: string;
    expiresAt: string;
    nowIso: string;
  }): Promise<SessionRecord | null> {
    const id = crypto.randomUUID();
    const res = await this.db
      .prepare(
        `INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at, last_seen_at)
         SELECT ?, id, ?, ?, ?, ?
         FROM users
         WHERE id = ? AND password_hash = ?`,
      )
      .bind(
        id,
        input.tokenHash,
        input.expiresAt,
        input.nowIso,
        input.nowIso,
        input.userId,
        input.expectedPasswordHash,
      )
      .run();
    if ((res.meta.changes ?? 0) === 0) return null;
    return {
      id,
      user_id: input.userId,
      token_hash: input.tokenHash,
      expires_at: input.expiresAt,
      created_at: input.nowIso,
      last_seen_at: input.nowIso,
    };
  }

  async getSessionWithUser(
    tokenHash: string,
    nowIso: string,
  ): Promise<{ session: SessionRecord; user: UserRecord } | null> {
    interface SessionUserRow {
      s_id: string;
      s_user_id: string;
      s_token_hash: string;
      s_expires_at: string;
      s_created_at: string;
      s_last_seen_at: string;
      u_id: string;
      u_email: string;
      u_display_name: string;
      u_password_hash: string | null;
      u_role: UserRole;
      u_created_at: string;
      u_updated_at: string;
    }

    const row = await this.db
      .prepare(
        `SELECT
           s.id AS s_id, s.user_id AS s_user_id, s.token_hash AS s_token_hash,
           s.expires_at AS s_expires_at, s.created_at AS s_created_at, s.last_seen_at AS s_last_seen_at,
           u.id AS u_id, u.email AS u_email, u.display_name AS u_display_name,
           u.password_hash AS u_password_hash, u.role AS u_role,
           u.created_at AS u_created_at, u.updated_at AS u_updated_at
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ?`,
      )
      .bind(tokenHash, nowIso)
      .first<SessionUserRow>();

    if (!row) return null;

    return {
      session: {
        id: row.s_id,
        user_id: row.s_user_id,
        token_hash: row.s_token_hash,
        expires_at: row.s_expires_at,
        created_at: row.s_created_at,
        last_seen_at: row.s_last_seen_at,
      },
      user: {
        id: row.u_id,
        email: row.u_email,
        display_name: row.u_display_name,
        password_hash: row.u_password_hash,
        role: row.u_role,
        created_at: row.u_created_at,
        updated_at: row.u_updated_at,
      },
    };
  }

  async deleteSessionByTokenHash(tokenHash: string): Promise<void> {
    await this.db
      .prepare('DELETE FROM sessions WHERE token_hash = ?')
      .bind(tokenHash)
      .run();
  }

  async deleteOtherUserSessions(userId: string, keepSessionId: string | null): Promise<void> {
    if (keepSessionId) {
      await this.db
        .prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?')
        .bind(userId, keepSessionId)
        .run();
    } else {
      await this.db
        .prepare('DELETE FROM sessions WHERE user_id = ?')
        .bind(userId)
        .run();
    }
  }

  async deleteExpiredSessions(nowIso: string): Promise<number> {
    const res = await this.db
      .prepare('DELETE FROM sessions WHERE expires_at <= ?')
      .bind(nowIso)
      .run();
    return res.meta.changes ?? 0;
  }

  // --- Email OTP Verification Codes ---

  async createEmailOtp(input: {
    email: string;
    codeHash: string;
    displayName: string | null;
    expiresAt: string;
    nowIso: string;
  }): Promise<EmailOtpCodeRecord> {
    const id = crypto.randomUUID();
    await this.db
      .prepare(
        `INSERT INTO email_otp_codes (id, email, code_hash, display_name, attempts, expires_at, created_at)
         VALUES (?, ?, ?, ?, 0, ?, ?)`,
      )
      .bind(id, input.email, input.codeHash, input.displayName, input.expiresAt, input.nowIso)
      .run();
    return {
      id,
      email: input.email,
      code_hash: input.codeHash,
      display_name: input.displayName,
      attempts: 0,
      expires_at: input.expiresAt,
      created_at: input.nowIso,
    };
  }

  async getLatestEmailOtp(email: string): Promise<EmailOtpCodeRecord | null> {
    return this.db
      .prepare(
        `SELECT id, email, code_hash, display_name, attempts, expires_at, created_at
         FROM email_otp_codes
         WHERE email = ?
         ORDER BY created_at DESC
         LIMIT 1`,
      )
      .bind(email)
      .first<EmailOtpCodeRecord>();
  }

  async countRecentEmailOtps(email: string, sinceIso: string): Promise<number> {
    const row = await this.db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM email_otp_codes
         WHERE email = ? AND created_at >= ?`,
      )
      .bind(email, sinceIso)
      .first<{ cnt: number }>();
    return Number(row?.cnt ?? 0);
  }

  async consumeEmailOtpAttempt(
    id: string,
    maxAttempts: number,
    nowIso: string,
  ): Promise<boolean> {
    const res = await this.db
      .prepare(
        `UPDATE email_otp_codes
         SET attempts = attempts + 1
         WHERE id = ? AND attempts < ? AND expires_at > ?`,
      )
      .bind(id, maxAttempts, nowIso)
      .run();
    return (res.meta.changes ?? 0) === 1;
  }

  async deleteEmailOtpById(id: string): Promise<void> {
    await this.db
      .prepare('DELETE FROM email_otp_codes WHERE id = ?')
      .bind(id)
      .run();
  }

  async deleteEmailOtpsForEmail(email: string): Promise<number> {
    const res = await this.db
      .prepare('DELETE FROM email_otp_codes WHERE email = ?')
      .bind(email)
      .run();
    return res.meta.changes ?? 0;
  }

  async deleteExpiredEmailOtps(nowIso: string): Promise<number> {
    const res = await this.db
      .prepare('DELETE FROM email_otp_codes WHERE expires_at <= ?')
      .bind(nowIso)
      .run();
    return res.meta.changes ?? 0;
  }

  // --- Providers (Shared Catalog) & Preferred Providers (Per-User) ---

  async listProviders(): Promise<ProviderRecord[]> {
    const { results } = await this.db
      .prepare('SELECT id, tmdb_provider_id, canonical_name, is_addon, logo_path FROM providers ORDER BY canonical_name ASC')
      .all<ProviderRecord>();
    return results;
  }

  async ensureProvider(
    tmdbProviderId: number,
    providerName: string,
    logoPath?: string | null,
  ): Promise<ProviderRecord> {
    const existing = await this.db
      .prepare('SELECT id, tmdb_provider_id, canonical_name, is_addon, logo_path FROM providers WHERE tmdb_provider_id = ?')
      .bind(tmdbProviderId)
      .first<ProviderRecord>();
    if (existing) {
      if (logoPath && existing.logo_path !== logoPath) {
        await this.db
          .prepare('UPDATE providers SET logo_path = ? WHERE id = ?')
          .bind(logoPath, existing.id)
          .run();
        return { ...existing, logo_path: logoPath };
      }
      return existing;
    }

    const id = `tmdb:${tmdbProviderId}`;
    const isAddon = ADDON_NAME_REGEX.test(providerName.trim()) ? 1 : 0;
    const normalizedLogo = logoPath ?? null;
    await this.db
      .prepare(
        `INSERT OR IGNORE INTO providers (id, tmdb_provider_id, canonical_name, is_addon, logo_path)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(id, tmdbProviderId, providerName.trim(), isAddon, normalizedLogo)
      .run();

    const inserted = await this.db
      .prepare('SELECT id, tmdb_provider_id, canonical_name, is_addon, logo_path FROM providers WHERE tmdb_provider_id = ?')
      .bind(tmdbProviderId)
      .first<ProviderRecord>();
    if (!inserted) {
      throw new Error(`Failed to upsert provider ${tmdbProviderId}`);
    }
    return inserted;
  }

  async getProviderById(id: string): Promise<ProviderRecord | null> {
    return this.db
      .prepare('SELECT id, tmdb_provider_id, canonical_name, is_addon, logo_path FROM providers WHERE id = ?')
      .bind(id)
      .first<ProviderRecord>();
  }

  async listPreferredProviders(userId: string): Promise<ProviderRecord[]> {
    const { results } = await this.db
      .prepare(
        `SELECT p.id, p.tmdb_provider_id, p.canonical_name, p.is_addon, p.logo_path
         FROM preferred_providers pp
         JOIN providers p ON p.id = pp.provider_id
         WHERE pp.user_id = ?
         ORDER BY pp.position ASC`,
      )
      .bind(userId)
      .all<ProviderRecord>();
    return results;
  }

  async listPreferredProviderIds(userId: string): Promise<string[]> {
    const { results } = await this.db
      .prepare('SELECT provider_id FROM preferred_providers WHERE user_id = ? ORDER BY position ASC')
      .bind(userId)
      .all<{ provider_id: string }>();
    return results.map((r) => r.provider_id);
  }

  async findMissingProviderId(ids: string[]): Promise<string | null> {
    if (ids.length === 0) return null;
    const unique = [...new Set(ids)];
    const stmts: D1PreparedStatement[] = [];
    for (const chunk of chunkArray(unique)) {
      const placeholders = chunk.map(() => '?').join(', ');
      stmts.push(
        this.db.prepare(`SELECT id FROM providers WHERE id IN (${placeholders})`).bind(...chunk),
      );
    }

    const batchResults = await this.db.batch<{ id: string }>(stmts);
    const found = new Set<string>();
    for (const res of batchResults) {
      for (const row of res.results) {
        found.add(row.id);
      }
    }
    for (const id of unique) {
      if (!found.has(id)) return id;
    }
    return null;
  }

  async savePreferredProviders(
    userId: string,
    providerIds: string[],
    nowIso: string,
  ): Promise<string[]> {
    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const id of providerIds) {
      if (!seen.has(id)) {
        seen.add(id);
        deduped.push(id);
      }
    }

    const { results: existingRows } = await this.db
      .prepare(
        'SELECT provider_id, position FROM preferred_providers WHERE user_id = ? ORDER BY position ASC',
      )
      .bind(userId)
      .all<{ provider_id: string; position: number }>();

    const existingPosById = new Map<string, number>();
    for (const row of existingRows) {
      existingPosById.set(row.provider_id, row.position);
    }

    const stmts: D1PreparedStatement[] = [];
    for (const row of existingRows) {
      if (!seen.has(row.provider_id)) {
        stmts.push(
          this.db
            .prepare('DELETE FROM preferred_providers WHERE user_id = ? AND provider_id = ?')
            .bind(userId, row.provider_id),
        );
      }
    }

    for (let i = 0; i < deduped.length; i++) {
      const id = deduped[i]!;
      if (existingPosById.get(id) !== i) {
        stmts.push(
          this.db
            .prepare(
              `INSERT INTO preferred_providers (user_id, provider_id, position, updated_at)
               VALUES (?, ?, ?, ?)
               ON CONFLICT(user_id, provider_id) DO UPDATE SET
                 position = excluded.position,
                 updated_at = excluded.updated_at`,
            )
            .bind(userId, id, i, nowIso),
        );
      }
    }

    if (stmts.length > 0) {
      await this.db.batch(stmts);
    }
    return deduped;
  }

  // --- Titles (Shared Catalog) ---

  async getTitleById(id: string): Promise<TitleRecord | null> {
    return this.db
      .prepare('SELECT * FROM titles WHERE id = ?')
      .bind(id)
      .first<TitleRecord>();
  }

  async getTitleByTmdb(mediaType: MediaType, tmdbId: number): Promise<TitleRecord | null> {
    return this.db
      .prepare('SELECT * FROM titles WHERE media_type = ? AND tmdb_id = ?')
      .bind(mediaType, tmdbId)
      .first<TitleRecord>();
  }

  async listAllTitles(): Promise<TitleRecord[]> {
    const { results } = await this.db.prepare('SELECT * FROM titles').all<TitleRecord>();
    return results;
  }

  async listTitleMatchIndex(): Promise<Array<{ id: string; media_type: MediaType; name: string }>> {
    const { results } = await this.db
      .prepare('SELECT id, media_type, name FROM titles')
      .all<{ id: string; media_type: MediaType; name: string }>();
    return results;
  }

  async upsertTitle(input: UpsertTitleInput): Promise<TitleRecord> {
    const existing = await this.getTitleByTmdb(input.mediaType, input.tmdbId);
    const genresJson = JSON.stringify(input.genres);
    if (existing) {
      const posterPath =
        input.posterPath !== undefined ? input.posterPath : existing.poster_path;
      const changed =
        existing.name !== input.name ||
        existing.release_date !== input.releaseDate ||
        existing.genres_json !== genresJson;
      const lastChangedAt =
        input.lastChangedAt ?? (changed ? input.nowIso : existing.last_changed_at);

      await this.db
        .prepare(
          `UPDATE titles
           SET name = ?, release_year = ?, release_date = ?, overview_short = ?,
               poster_path = ?, genres_json = ?, vote_average = ?, vote_count = ?,
               sync_status = COALESCE(?, sync_status),
               last_checked_at = COALESCE(?, last_checked_at),
               last_changed_at = ?,
               next_check_at = COALESCE(?, next_check_at)
           WHERE id = ?`,
        )
        .bind(
          input.name,
          input.releaseYear,
          input.releaseDate,
          input.overviewShort,
          posterPath,
          genresJson,
          input.voteAverage,
          input.voteCount,
          input.syncStatus ?? null,
          input.lastCheckedAt ?? null,
          lastChangedAt,
          input.nextCheckAt ?? null,
          existing.id,
        )
        .run();

      return (await this.getTitleById(existing.id))!;
    }

    const id = crypto.randomUUID();
    await this.db
      .prepare(
        `INSERT INTO titles (
           id, media_type, tmdb_id, name, release_year, release_date,
           overview_short, poster_path, genres_json, vote_average, vote_count,
           sync_status, last_checked_at, last_changed_at, next_check_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        input.mediaType,
        input.tmdbId,
        input.name,
        input.releaseYear,
        input.releaseDate,
        input.overviewShort,
        input.posterPath ?? null,
        genresJson,
        input.voteAverage,
        input.voteCount,
        input.syncStatus ?? 'ok',
        input.lastCheckedAt ?? input.nowIso,
        input.lastChangedAt ?? null,
        input.nextCheckAt ?? null,
        input.nowIso,
      )
      .run();

    return (await this.getTitleById(id))!;
  }

  async markTitleStale(titleId: string, nextCheckAt: string): Promise<void> {
    await this.db
      .prepare(`UPDATE titles SET sync_status = 'stale', next_check_at = ? WHERE id = ?`)
      .bind(nextCheckAt, titleId)
      .run();
  }

  // --- Seasons (Shared Catalog) ---

  async getSeasonById(id: string): Promise<SeasonRecord | null> {
    return this.db.prepare('SELECT * FROM seasons WHERE id = ?').bind(id).first<SeasonRecord>();
  }

  async getLatestSeasonForTitle(titleId: string): Promise<SeasonRecord | null> {
    return this.db
      .prepare('SELECT * FROM seasons WHERE title_id = ? ORDER BY season_number DESC LIMIT 1')
      .bind(titleId)
      .first<SeasonRecord>();
  }

  async upsertSeason(input: UpsertSeasonInput): Promise<{ season: SeasonRecord; changed: boolean }> {
    const existing = await this.db
      .prepare('SELECT * FROM seasons WHERE title_id = ? AND season_number = ?')
      .bind(input.titleId, input.seasonNumber)
      .first<SeasonRecord>();

    if (existing) {
      const changed =
        existing.episode_count !== input.episodeCount ||
        existing.premiere_date !== input.premiereDate ||
        existing.finale_date !== input.finaleDate ||
        existing.date_confidence !== input.dateConfidence ||
        existing.part_summary !== input.partSummary ||
        existing.status !== input.status;
      const lastChangedAt = changed ? input.lastCheckedAt : existing.last_changed_at;

      await this.db
        .prepare(
          `UPDATE seasons
           SET episode_count = ?, premiere_date = ?, finale_date = ?,
               date_confidence = ?, part_summary = ?, status = ?,
               sync_status = ?, last_checked_at = ?, last_changed_at = ?, next_check_at = ?
           WHERE id = ?`,
        )
        .bind(
          input.episodeCount,
          input.premiereDate,
          input.finaleDate,
          input.dateConfidence,
          input.partSummary,
          input.status,
          input.syncStatus ?? 'ok',
          input.lastCheckedAt,
          lastChangedAt,
          input.nextCheckAt,
          existing.id,
        )
        .run();

      return { season: (await this.getSeasonById(existing.id))!, changed };
    }

    const id = crypto.randomUUID();
    await this.db
      .prepare(
        `INSERT INTO seasons (
           id, title_id, season_number, episode_count, premiere_date, finale_date,
           date_confidence, part_summary, status, sync_status,
           last_checked_at, last_changed_at, next_check_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      )
      .bind(
        id,
        input.titleId,
        input.seasonNumber,
        input.episodeCount,
        input.premiereDate,
        input.finaleDate,
        input.dateConfidence,
        input.partSummary,
        input.status,
        input.syncStatus ?? 'ok',
        input.lastCheckedAt,
        input.nextCheckAt,
      )
      .run();

    return { season: (await this.getSeasonById(id))!, changed: true };
  }

  async markSeasonStale(seasonId: string, nextCheckAt: string): Promise<void> {
    await this.db
      .prepare(`UPDATE seasons SET sync_status = 'stale', next_check_at = ? WHERE id = ?`)
      .bind(nextCheckAt, seasonId)
      .run();
  }

  // --- Availability Sync & Debouncing (Shared Catalog) ---

  async listAvailabilityForTarget(
    titleId: string,
    seasonId: string | null,
  ): Promise<AvailabilityWithProvider[]> {
    const query =
      seasonId === null
        ? `SELECT a.*, p.canonical_name AS provider_name, p.is_addon AS provider_is_addon_int
           FROM availability a
           JOIN providers p ON p.id = a.provider_id
           WHERE a.title_id = ? AND a.season_id IS NULL AND a.region = 'US'`
        : `SELECT a.*, p.canonical_name AS provider_name, p.is_addon AS provider_is_addon_int
           FROM availability a
           JOIN providers p ON p.id = a.provider_id
           WHERE a.title_id = ? AND a.season_id = ? AND a.region = 'US'`;

    const stmt =
      seasonId === null
        ? this.db.prepare(query).bind(titleId)
        : this.db.prepare(query).bind(titleId, seasonId);

    const { results } = await stmt.all<
      AvailabilityWithProvider & { provider_is_addon_int: number }
    >();

    return results.map((row) => ({
      ...row,
      provider_is_addon: row.provider_is_addon_int === 1,
    }));
  }

  async syncAvailabilityOk(
    titleId: string,
    seasonId: string | null,
    providers: UpstreamProvider[],
    verifiedAt: string,
  ): Promise<{ changed: boolean }> {
    const [existingRows, existingProviders] = await Promise.all([
      this.listAvailabilityForTarget(titleId, seasonId),
      this.listProviders(),
    ]);

    const providerByTmdbId = new Map<number, ProviderRecord>();
    for (const p of existingProviders) {
      if (p.tmdb_provider_id !== null) {
        providerByTmdbId.set(p.tmdb_provider_id, p);
      }
    }

    const providerStmts: D1PreparedStatement[] = [];
    const insertedTmdbIds = new Set<number>();
    const updatedLogoIds = new Set<string>();

    for (const up of providers) {
      const existing = providerByTmdbId.get(up.tmdbProviderId);
      const logoPath = up.logoPath ?? null;
      if (existing) {
        if (logoPath && existing.logo_path !== logoPath && !updatedLogoIds.has(existing.id)) {
          updatedLogoIds.add(existing.id);
          providerStmts.push(
            this.db
              .prepare('UPDATE providers SET logo_path = ? WHERE id = ?')
              .bind(logoPath, existing.id),
          );
          providerByTmdbId.set(up.tmdbProviderId, { ...existing, logo_path: logoPath });
        }
      } else if (!insertedTmdbIds.has(up.tmdbProviderId)) {
        insertedTmdbIds.add(up.tmdbProviderId);
        const id = `tmdb:${up.tmdbProviderId}`;
        const trimmedName = up.name.trim();
        const isAddon = ADDON_NAME_REGEX.test(trimmedName) ? 1 : 0;
        providerStmts.push(
          this.db
            .prepare(
              `INSERT OR IGNORE INTO providers (id, tmdb_provider_id, canonical_name, is_addon, logo_path)
               VALUES (?, ?, ?, ?, ?)`,
            )
            .bind(id, up.tmdbProviderId, trimmedName, isAddon, logoPath),
        );
      }
    }

    if (providerStmts.length > 0) {
      await this.db.batch(providerStmts);
    }

    if (insertedTmdbIds.size > 0) {
      const fetchStmts: D1PreparedStatement[] = [];
      for (const chunk of chunkArray([...insertedTmdbIds])) {
        const placeholders = chunk.map(() => '?').join(', ');
        fetchStmts.push(
          this.db
            .prepare(
              `SELECT id, tmdb_provider_id, canonical_name, is_addon, logo_path
               FROM providers
               WHERE tmdb_provider_id IN (${placeholders})`,
            )
            .bind(...chunk),
        );
      }
      const fetchedBatches = await this.db.batch<ProviderRecord>(fetchStmts);
      for (const batch of fetchedBatches) {
        for (const p of batch.results) {
          if (p.tmdb_provider_id !== null) {
            providerByTmdbId.set(p.tmdb_provider_id, p);
          }
        }
      }
    }

    const existingByKey = new Map<string, AvailabilityWithProvider>();
    for (const row of existingRows) {
      existingByKey.set(`${row.provider_id}|${row.region}|${row.monetization_type}`, row);
    }

    const seenKeys = new Set<string>();
    const availStmts: D1PreparedStatement[] = [];
    let changed = false;

    for (const up of providers) {
      const provider = providerByTmdbId.get(up.tmdbProviderId);
      if (!provider) {
        throw new Error(`Failed to upsert provider ${up.tmdbProviderId}`);
      }
      const monetization: MonetizationType =
        up.monetizationType === 'subscription_base' && provider.is_addon === 1
          ? 'add_on_channel'
          : up.monetizationType;

      const key = `${provider.id}|US|${monetization}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);

      const prev = existingByKey.get(key);
      if (prev) {
        if (prev.sync_status !== 'ok' || prev.availability_scope !== up.availabilityScope) {
          changed = true;
        }
        availStmts.push(
          this.db
            .prepare(
              `UPDATE availability
               SET availability_scope = ?, sync_status = 'ok', miss_count = 0, last_verified_at = ?
               WHERE id = ?`,
            )
            .bind(up.availabilityScope, verifiedAt, prev.id),
        );
      } else {
        changed = true;
        const id = crypto.randomUUID();
        availStmts.push(
          this.db
            .prepare(
              `INSERT INTO availability (
                 id, title_id, season_id, provider_id, region, monetization_type,
                 availability_scope, sync_status, miss_count, last_verified_at
               ) VALUES (?, ?, ?, ?, 'US', ?, ?, 'ok', 0, ?)`,
            )
            .bind(
              id,
              titleId,
              seasonId,
              provider.id,
              monetization,
              up.availabilityScope,
              verifiedAt,
            ),
        );
      }
    }

    for (const prev of existingRows) {
      if (prev.sync_status === 'removed') continue;
      const key = `${prev.provider_id}|${prev.region}|${prev.monetization_type}`;
      if (!seenKeys.has(key)) {
        const nextMiss = prev.miss_count + 1;
        const nextStatus: SyncStatus =
          nextMiss >= MISS_REMOVAL_THRESHOLD ? 'removed' : prev.sync_status;
        if (nextStatus === 'removed') {
          changed = true;
        }
        availStmts.push(
          this.db
            .prepare(`UPDATE availability SET miss_count = ?, sync_status = ? WHERE id = ?`)
            .bind(nextMiss, nextStatus, prev.id),
        );
      }
    }

    if (availStmts.length > 0) {
      await this.db.batch(availStmts);
    }

    return { changed };
  }

  async syncAvailabilityOkEmpty(
    titleId: string,
    seasonId: string | null,
  ): Promise<{ changed: boolean }> {
    const existingRows = await this.listAvailabilityForTarget(titleId, seasonId);
    const stmts: D1PreparedStatement[] = [];
    let changed = false;

    for (const prev of existingRows) {
      if (prev.sync_status === 'removed') continue;
      const nextMiss = prev.miss_count + 1;
      const nextStatus: SyncStatus =
        nextMiss >= MISS_REMOVAL_THRESHOLD ? 'removed' : prev.sync_status;
      if (nextStatus === 'removed') {
        changed = true;
      }
      stmts.push(
        this.db
          .prepare(`UPDATE availability SET miss_count = ?, sync_status = ? WHERE id = ?`)
          .bind(nextMiss, nextStatus, prev.id),
      );
    }

    if (stmts.length > 0) {
      await this.db.batch(stmts);
    }

    return { changed };
  }

  async markAvailabilityStale(titleId: string, seasonId: string | null): Promise<void> {
    if (seasonId === null) {
      await this.db
        .prepare(
          `UPDATE availability SET sync_status = 'stale'
           WHERE title_id = ? AND season_id IS NULL AND sync_status != 'removed'`,
        )
        .bind(titleId)
        .run();
    } else {
      await this.db
        .prepare(
          `UPDATE availability SET sync_status = 'stale'
           WHERE title_id = ? AND season_id = ? AND sync_status != 'removed'`,
        )
        .bind(titleId, seasonId)
        .run();
    }
  }

  // --- Watchlist (Per-User) ---

  async getWatchlistItemById(userId: string, id: string): Promise<WatchlistItemRecord | null> {
    return this.db
      .prepare('SELECT * FROM watchlist_items WHERE id = ? AND user_id = ?')
      .bind(id, userId)
      .first<WatchlistItemRecord>();
  }

  async getWatchlistItemByTitleId(
    userId: string,
    titleId: string,
  ): Promise<WatchlistItemRecord | null> {
    return this.db
      .prepare('SELECT * FROM watchlist_items WHERE user_id = ? AND title_id = ?')
      .bind(userId, titleId)
      .first<WatchlistItemRecord>();
  }

  async addOrReactivateWatchlistItem(
    userId: string,
    input: {
      titleId: string;
      seasonId: string | null;
      notes: string | null;
      providerOverrideId?: string | null;
      nowIso: string;
    },
  ): Promise<{ item: WatchlistItemRecord; status: 'created' | 'reactivated' | 'conflict' }> {
    const providerOverrideId = input.providerOverrideId ?? null;
    const existing = await this.getWatchlistItemByTitleId(userId, input.titleId);
    if (existing) {
      if (existing.state === 'dismissed' || existing.state === 'dropped') {
        await this.db
          .prepare(
            `UPDATE watchlist_items
             SET state = 'queued', season_id = COALESCE(?, season_id),
                 notes = COALESCE(?, notes),
                 provider_override_id = COALESCE(provider_override_id, ?),
                 updated_at = ?
             WHERE id = ? AND user_id = ?`,
          )
          .bind(input.seasonId, input.notes, providerOverrideId, input.nowIso, existing.id, userId)
          .run();
        return {
          item: (await this.getWatchlistItemById(userId, existing.id))!,
          status: 'reactivated',
        };
      }
      return { item: existing, status: 'conflict' };
    }

    const id = crypto.randomUUID();
    await this.db
      .prepare(
        `INSERT INTO watchlist_items (
           id, user_id, title_id, season_id, state, user_rating, provider_override_id,
           notes, added_at, updated_at
         ) VALUES (?, ?, ?, ?, 'queued', NULL, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        userId,
        input.titleId,
        input.seasonId,
        providerOverrideId,
        input.notes,
        input.nowIso,
        input.nowIso,
      )
      .run();

    return { item: (await this.getWatchlistItemById(userId, id))!, status: 'created' };
  }

  async updateWatchlistItem(
    userId: string,
    id: string,
    patch: {
      state?: WatchlistState;
      userRating?: number | null;
      notes?: string | null;
      providerOverrideId?: string | null;
      seasonId?: string | null;
      nowIso: string;
    },
  ): Promise<WatchlistItemRecord | null> {
    const existing = await this.getWatchlistItemById(userId, id);
    if (!existing) return null;

    const nextState = patch.state !== undefined ? patch.state : existing.state;
    const nextRating = patch.userRating !== undefined ? patch.userRating : existing.user_rating;
    const nextNotes = patch.notes !== undefined ? patch.notes : existing.notes;
    const nextOverride =
      patch.providerOverrideId !== undefined
        ? patch.providerOverrideId
        : existing.provider_override_id;
    const nextSeasonId = patch.seasonId !== undefined ? patch.seasonId : existing.season_id;

    await this.db
      .prepare(
        `UPDATE watchlist_items
         SET state = ?, user_rating = ?, notes = ?, provider_override_id = ?,
             season_id = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`,
      )
      .bind(nextState, nextRating, nextNotes, nextOverride, nextSeasonId, patch.nowIso, id, userId)
      .run();

    return this.getWatchlistItemById(userId, id);
  }

  async deleteWatchlistItem(userId: string, id: string): Promise<boolean> {
    const res = await this.db
      .prepare('DELETE FROM watchlist_items WHERE id = ? AND user_id = ?')
      .bind(id, userId)
      .run();
    return (res.meta.changes ?? 0) > 0;
  }

  async findMissingWatchlistItemId(userId: string, ids: string[]): Promise<string | null> {
    if (ids.length === 0) return null;
    const unique = [...new Set(ids)];
    const stmts: D1PreparedStatement[] = [];
    // Chunk to 85 so user_id + IN (...) stays safely under D1's 100-param ceiling
    for (const chunk of chunkArray(unique, 85)) {
      const placeholders = chunk.map(() => '?').join(', ');
      stmts.push(
        this.db
          .prepare(`SELECT id FROM watchlist_items WHERE user_id = ? AND id IN (${placeholders})`)
          .bind(userId, ...chunk),
      );
    }

    const batchResults = await this.db.batch<{ id: string }>(stmts);
    const found = new Set<string>();
    for (const res of batchResults) {
      for (const row of res.results) {
        found.add(row.id);
      }
    }
    for (const id of unique) {
      if (!found.has(id)) return id;
    }
    return null;
  }

  async getWatchlistOrder(userId: string): Promise<Map<string, number>> {
    const { results } = await this.db
      .prepare(
        `SELECT watchlist_item_id, position
         FROM watchlist_order
         WHERE user_id = ?
         ORDER BY position ASC`,
      )
      .bind(userId)
      .all<{ watchlist_item_id: string; position: number }>();

    const map = new Map<string, number>();
    for (const row of results) {
      map.set(row.watchlist_item_id, row.position);
    }
    return map;
  }

  async saveWatchlistOrder(
    userId: string,
    orderedItemIds: string[],
    nowIso: string,
  ): Promise<string[]> {
    const dedupedIncoming: string[] = [];
    const incomingSet = new Set<string>();
    for (const id of orderedItemIds) {
      if (!incomingSet.has(id)) {
        incomingSet.add(id);
        dedupedIncoming.push(id);
      }
    }

    const { results: existingRows } = await this.db
      .prepare(
        `SELECT watchlist_item_id, position
         FROM watchlist_order
         WHERE user_id = ?
         ORDER BY position ASC`,
      )
      .bind(userId)
      .all<{ watchlist_item_id: string; position: number }>();

    const existingPosById = new Map<string, number>();
    const existingIds: string[] = [];
    for (const row of existingRows) {
      existingIds.push(row.watchlist_item_id);
      existingPosById.set(row.watchlist_item_id, row.position);
    }

    const merged: string[] = [];
    const emitted = new Set<string>();
    let incomingIdx = 0;

    for (const existingId of existingIds) {
      if (incomingSet.has(existingId)) {
        const nextId = dedupedIncoming[incomingIdx++];
        if (nextId !== undefined && !emitted.has(nextId)) {
          merged.push(nextId);
          emitted.add(nextId);
        }
      } else if (!emitted.has(existingId)) {
        merged.push(existingId);
        emitted.add(existingId);
      }
    }

    for (; incomingIdx < dedupedIncoming.length; incomingIdx++) {
      const id = dedupedIncoming[incomingIdx]!;
      if (!emitted.has(id)) {
        merged.push(id);
        emitted.add(id);
      }
    }

    const stmts: D1PreparedStatement[] = [];
    for (let i = 0; i < merged.length; i++) {
      const id = merged[i]!;
      if (existingPosById.get(id) !== i) {
        stmts.push(
          this.db
            .prepare(
              `INSERT INTO watchlist_order (
                 watchlist_item_id, user_id, position, updated_at
               ) VALUES (?, ?, ?, ?)
               ON CONFLICT(watchlist_item_id) DO UPDATE SET
                 position = excluded.position,
                 updated_at = excluded.updated_at`,
            )
            .bind(id, userId, i, nowIso),
        );
      }
    }

    if (stmts.length > 0) {
      await this.db.batch(stmts);
    }
    return merged;
  }

  private async getSeasonsByIds(ids: string[]): Promise<SeasonRecord[]> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return [];
    const stmts: D1PreparedStatement[] = [];
    for (const chunk of chunkArray(unique)) {
      const placeholders = chunk.map(() => '?').join(', ');
      stmts.push(
        this.db.prepare(`SELECT * FROM seasons WHERE id IN (${placeholders})`).bind(...chunk),
      );
    }
    const batchResults = await this.db.batch<SeasonRecord>(stmts);
    const out: SeasonRecord[] = [];
    for (const res of batchResults) {
      for (const row of res.results) {
        out.push(row);
      }
    }
    return out;
  }

  async listWatchlistJoined(
    userId: string,
    scope: WatchlistQueryScope = 'active',
  ): Promise<WatchlistJoinedRow[]> {
    const statePredicate =
      scope === 'watched'
        ? `w.state = 'completed'`
        : scope === 'visible'
          ? `w.state IN ('queued', 'watching', 'completed')`
          : `w.state IN ('queued', 'watching')`;

    interface WatchlistWithTitleRow {
      w_id: string;
      w_user_id: string;
      w_title_id: string;
      w_season_id: string | null;
      w_state: WatchlistState;
      w_user_rating: number | null;
      w_provider_override_id: string | null;
      w_notes: string | null;
      w_added_at: string;
      w_updated_at: string;
      t_id: string;
      t_media_type: MediaType;
      t_tmdb_id: number;
      t_name: string;
      t_release_year: number | null;
      t_release_date: string | null;
      t_overview_short: string | null;
      t_poster_path: string | null;
      t_genres_json: string;
      t_vote_average: number | null;
      t_vote_count: number | null;
      t_sync_status: SyncStatus;
      t_last_checked_at: string | null;
      t_last_changed_at: string | null;
      t_next_check_at: string | null;
      t_created_at: string;
    }

    const { results: joinedItems } = await this.db
      .prepare(
        `SELECT
           w.id AS w_id, w.user_id AS w_user_id, w.title_id AS w_title_id, w.season_id AS w_season_id,
           w.state AS w_state, w.user_rating AS w_user_rating,
           w.provider_override_id AS w_provider_override_id,
           w.notes AS w_notes, w.added_at AS w_added_at, w.updated_at AS w_updated_at,
           t.id AS t_id, t.media_type AS t_media_type, t.tmdb_id AS t_tmdb_id,
           t.name AS t_name, t.release_year AS t_release_year, t.release_date AS t_release_date,
           t.overview_short AS t_overview_short, t.poster_path AS t_poster_path,
           t.genres_json AS t_genres_json, t.vote_average AS t_vote_average,
           t.vote_count AS t_vote_count, t.sync_status AS t_sync_status,
           t.last_checked_at AS t_last_checked_at, t.last_changed_at AS t_last_changed_at,
           t.next_check_at AS t_next_check_at, t.created_at AS t_created_at
         FROM watchlist_items w
         JOIN titles t ON t.id = w.title_id
         WHERE w.user_id = ? AND ${statePredicate}
         ORDER BY w.added_at DESC`,
      )
      .bind(userId)
      .all<WatchlistWithTitleRow>();

    if (joinedItems.length === 0) {
      return [];
    }

    const [providers, seasonsRes, availRes] = await Promise.all([
      this.listProviders(),
      this.db
        .prepare(
          `SELECT s.*
           FROM watchlist_items w
           CROSS JOIN seasons s ON s.title_id = w.title_id
           WHERE w.user_id = ? AND ${statePredicate}
           ORDER BY s.title_id ASC, s.season_number DESC`,
        )
        .bind(userId)
        .all<SeasonRecord>(),
      this.db
        .prepare(
          `SELECT a.*
           FROM watchlist_items w
           CROSS JOIN availability a ON a.title_id = w.title_id AND a.region = 'US'
           WHERE w.user_id = ? AND ${statePredicate}`,
        )
        .bind(userId)
        .all<AvailabilityRecord>(),
    ]);

    const providerMap = new Map(providers.map((p) => [p.id, p]));

    const seasonById = new Map<string, SeasonRecord>();
    const latestSeasonByTitleId = new Map<string, SeasonRecord>();
    for (const s of seasonsRes.results) {
      seasonById.set(s.id, s);
      if (!latestSeasonByTitleId.has(s.title_id)) {
        latestSeasonByTitleId.set(s.title_id, s);
      }
    }

    const missingSeasonIds = joinedItems
      .map((row) => row.w_season_id)
      .filter((id): id is string => id !== null && !seasonById.has(id));
    if (missingSeasonIds.length > 0) {
      for (const s of await this.getSeasonsByIds(missingSeasonIds)) {
        seasonById.set(s.id, s);
      }
    }

    const availByKey = new Map<string, AvailabilityWithProvider[]>();
    for (const row of availRes.results) {
      const provider = providerMap.get(row.provider_id);
      if (!provider) continue;
      const key = `${row.title_id}|${row.season_id ?? ''}`;
      let list = availByKey.get(key);
      if (!list) {
        list = [];
        availByKey.set(key, list);
      }
      list.push({
        ...row,
        provider_name: provider.canonical_name,
        provider_is_addon: provider.is_addon === 1,
        provider_logo_path: provider.logo_path ?? null,
      });
    }

    const rows: WatchlistJoinedRow[] = [];
    for (const row of joinedItems) {
      const item: WatchlistItemRecord = {
        id: row.w_id,
        user_id: row.w_user_id,
        title_id: row.w_title_id,
        season_id: row.w_season_id,
        state: row.w_state,
        user_rating: row.w_user_rating,
        provider_override_id: row.w_provider_override_id,
        notes: row.w_notes,
        added_at: row.w_added_at,
        updated_at: row.w_updated_at,
      };
      const title: TitleRecord = {
        id: row.t_id,
        media_type: row.t_media_type,
        tmdb_id: row.t_tmdb_id,
        name: row.t_name,
        release_year: row.t_release_year,
        release_date: row.t_release_date,
        overview_short: row.t_overview_short,
        poster_path: row.t_poster_path,
        genres_json: row.t_genres_json,
        vote_average: row.t_vote_average,
        vote_count: row.t_vote_count,
        sync_status: row.t_sync_status,
        last_checked_at: row.t_last_checked_at,
        last_changed_at: row.t_last_changed_at,
        next_check_at: row.t_next_check_at,
        created_at: row.t_created_at,
      };
      const season =
        item.season_id !== null
          ? (seasonById.get(item.season_id) ?? null)
          : title.media_type === 'series'
            ? (latestSeasonByTitleId.get(title.id) ?? null)
            : null;
      const availKey = `${title.id}|${title.media_type === 'series' ? (season?.id ?? '') : ''}`;
      const avail = availByKey.get(availKey) ?? [];
      const overrideProvider =
        item.provider_override_id !== null
          ? (providerMap.get(item.provider_override_id) ?? null)
          : null;

      rows.push({
        watchlist: item,
        title,
        season,
        availability: avail,
        providerOverrideName: overrideProvider?.canonical_name ?? null,
        providerOverrideLogoPath: overrideProvider?.logo_path ?? null,
      });
    }
    return rows;
  }

  // --- Due Media for Refresh (Shared Catalog) ---

  async listDueSeasons(
    nowIso: string,
    limit: number,
  ): Promise<Array<{ season: SeasonRecord; title: TitleRecord }>> {
    const { results } = await this.db
      .prepare(
        `SELECT s.*
         FROM seasons s
         JOIN titles t ON t.id = s.title_id
         WHERE s.next_check_at <= ?
           AND (
             EXISTS (SELECT 1 FROM watchlist_items w WHERE w.title_id = s.title_id AND w.state IN ('queued', 'watching'))
             OR EXISTS (SELECT 1 FROM source_mentions m WHERE m.title_id = s.title_id)
           )
         ORDER BY s.next_check_at ASC
         LIMIT ?`,
      )
      .bind(nowIso, limit)
      .all<SeasonRecord>();

    if (results.length === 0) {
      return [];
    }

    const titleIds = [...new Set(results.map((s) => s.title_id))];
    const titleMap = new Map<string, TitleRecord>();
    const stmts: D1PreparedStatement[] = [];
    for (const chunk of chunkArray(titleIds)) {
      const placeholders = chunk.map(() => '?').join(', ');
      stmts.push(
        this.db.prepare(`SELECT * FROM titles WHERE id IN (${placeholders})`).bind(...chunk),
      );
    }
    const batchResults = await this.db.batch<TitleRecord>(stmts);
    for (const res of batchResults) {
      for (const title of res.results) {
        titleMap.set(title.id, title);
      }
    }

    const out: Array<{ season: SeasonRecord; title: TitleRecord }> = [];
    for (const season of results) {
      const title = titleMap.get(season.title_id);
      if (title) out.push({ season, title });
    }
    return out;
  }

  async listDueMovies(nowIso: string, limit: number): Promise<TitleRecord[]> {
    if (limit <= 0) return [];

    // Split `next_check_at IS NULL` and `next_check_at <= ?` into two index-range queries
    // executed in a single D1 batch so SQLite uses `idx_titles_movie_next_check` and stops
    // at `LIMIT` instead of scanning all movies due to the `OR` + `COALESCE(...)` sort.
    const [nullRes, dueRes] = await this.db.batch<TitleRecord>([
      this.db
        .prepare(
          `SELECT t.*
           FROM titles t
           WHERE t.media_type = 'movie'
             AND t.next_check_at IS NULL
             AND (
               EXISTS (SELECT 1 FROM watchlist_items w WHERE w.title_id = t.id AND w.state IN ('queued', 'watching'))
               OR EXISTS (SELECT 1 FROM source_mentions m WHERE m.title_id = t.id)
             )
           LIMIT ?`,
        )
        .bind(limit),
      this.db
        .prepare(
          `SELECT t.*
           FROM titles t
           WHERE t.media_type = 'movie'
             AND t.next_check_at <= ?
             AND (
               EXISTS (SELECT 1 FROM watchlist_items w WHERE w.title_id = t.id AND w.state IN ('queued', 'watching'))
               OR EXISTS (SELECT 1 FROM source_mentions m WHERE m.title_id = t.id)
             )
           ORDER BY t.next_check_at ASC
           LIMIT ?`,
        )
        .bind(nowIso, limit),
    ]);

    const combined: TitleRecord[] = [];
    for (const row of nullRes?.results ?? []) {
      if (combined.length >= limit) break;
      combined.push(row);
    }
    for (const row of dueRes?.results ?? []) {
      if (combined.length >= limit) break;
      combined.push(row);
    }
    return combined;
  }

  // --- Shared Sources & Source Mentions (Global Ingestion) ---

  async listSharedSources(): Promise<SourceRecord[]> {
    const { results } = await this.db
      .prepare('SELECT * FROM sources ORDER BY name ASC')
      .all<SourceRecord>();
    return results;
  }

  async getSharedSourceById(id: string): Promise<SourceRecord | null> {
    return this.db.prepare('SELECT * FROM sources WHERE id = ?').bind(id).first<SourceRecord>();
  }

  async getSharedSourceByUrl(feedUrl: string): Promise<SourceRecord | null> {
    return this.db
      .prepare('SELECT * FROM sources WHERE feed_url = ?')
      .bind(feedUrl)
      .first<SourceRecord>();
  }

  async createSharedSource(input: {
    name: string;
    feedUrl: string;
    sourceType: SourceType;
    trustWeight: number;
    nowIso: string;
  }): Promise<SourceRecord> {
    const id = crypto.randomUUID();
    await this.db
      .prepare(
        `INSERT INTO sources (
           id, name, feed_url, source_type, trust_weight, etag,
           enabled, last_polled_at, next_check_at, consecutive_failures
         ) VALUES (?, ?, ?, ?, ?, NULL, 1, NULL, ?, 0)`,
      )
      .bind(id, input.name, input.feedUrl, input.sourceType, input.trustWeight, input.nowIso)
      .run();
    return (await this.getSharedSourceById(id))!;
  }

  async deleteSharedSource(id: string): Promise<boolean> {
    const res = await this.db.prepare('DELETE FROM sources WHERE id = ?').bind(id).run();
    return (res.meta.changes ?? 0) > 0;
  }

  async listDueSources(nowIso: string, limit: number): Promise<SourceRecord[]> {
    const { results } = await this.db
      .prepare(
        `SELECT * FROM sources
         WHERE enabled = 1 AND next_check_at <= ?
         ORDER BY next_check_at ASC
         LIMIT ?`,
      )
      .bind(nowIso, limit)
      .all<SourceRecord>();
    return results;
  }

  async recordSourcePollSuccess(
    id: string,
    etag: string | null,
    polledAt: string,
    nextCheckAt: string,
  ): Promise<void> {
    await this.db
      .prepare(
        `UPDATE sources
         SET etag = COALESCE(?, etag), last_polled_at = ?, next_check_at = ?, consecutive_failures = 0
         WHERE id = ?`,
      )
      .bind(etag, polledAt, nextCheckAt, id)
      .run();
  }

  async recordSourcePollFailure(
    id: string,
    consecutiveFailures: number,
    polledAt: string,
    nextCheckAt: string,
  ): Promise<void> {
    await this.db
      .prepare(
        `UPDATE sources
         SET last_polled_at = ?, next_check_at = ?, consecutive_failures = ?
         WHERE id = ?`,
      )
      .bind(polledAt, nextCheckAt, consecutiveFailures, id)
      .run();
  }

  async insertSourceMentionIfNew(input: UpsertSourceMentionInput): Promise<boolean> {
    const id = crypto.randomUUID();
    const res = await this.db
      .prepare(
        `INSERT OR IGNORE INTO source_mentions (
           id, source_id, title_id, season_id, item_guid, item_url,
           item_title, short_attribution, published_at, review_status
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
      )
      .bind(
        id,
        input.sourceId,
        input.titleId,
        input.seasonId,
        input.itemGuid,
        input.itemUrl,
        input.itemTitle,
        input.shortAttribution,
        input.publishedAt,
      )
      .run();
    return (res.meta.changes ?? 0) > 0;
  }

  // --- Per-User Source Subscriptions & Inbox Decisions ---

  async seedDefaultSourcesForUser(userId: string, nowIso: string): Promise<void> {
    await this.db
      .prepare(
        `INSERT OR IGNORE INTO user_sources (user_id, source_id, name, trust_weight, enabled, subscribed_at)
         SELECT ?, id, name, trust_weight, enabled, ?
         FROM sources
         WHERE id LIKE 'seed-%'`,
      )
      .bind(userId, nowIso)
      .run();
  }

  async listUserSources(userId: string): Promise<SourceRecord[]> {
    const { results } = await this.db
      .prepare(
        `SELECT
           s.id,
           us.name,
           s.feed_url,
           s.source_type,
           us.trust_weight,
           s.etag,
           us.enabled,
           s.last_polled_at,
           s.next_check_at,
           s.consecutive_failures
         FROM user_sources us
         JOIN sources s ON s.id = us.source_id
         WHERE us.user_id = ?
         ORDER BY us.name ASC`,
      )
      .bind(userId)
      .all<SourceRecord>();
    return results;
  }

  async getUserSourceById(userId: string, sourceId: string): Promise<SourceRecord | null> {
    return this.db
      .prepare(
        `SELECT
           s.id,
           us.name,
           s.feed_url,
           s.source_type,
           us.trust_weight,
           s.etag,
           us.enabled,
           s.last_polled_at,
           s.next_check_at,
           s.consecutive_failures
         FROM user_sources us
         JOIN sources s ON s.id = us.source_id
         WHERE us.user_id = ? AND us.source_id = ?`,
      )
      .bind(userId, sourceId)
      .first<SourceRecord>();
  }

  async countUserSources(userId: string): Promise<number> {
    const row = await this.db
      .prepare('SELECT COUNT(*) AS cnt FROM user_sources WHERE user_id = ?')
      .bind(userId)
      .first<{ cnt: number }>();
    return row?.cnt ?? 0;
  }

  async subscribeUserToSource(
    userId: string,
    input: {
      name: string;
      feedUrl: string;
      sourceType: SourceType;
      trustWeight: number;
      nowIso: string;
    },
  ): Promise<{ status: 'created'; source: SourceRecord } | { status: 'conflict' }> {
    let shared = await this.getSharedSourceByUrl(input.feedUrl);
    if (shared) {
      const existingSub = await this.getUserSourceById(userId, shared.id);
      if (existingSub) {
        return { status: 'conflict' };
      }
      const stmts: D1PreparedStatement[] = [
        this.db
          .prepare(
            `INSERT INTO user_sources (user_id, source_id, name, trust_weight, enabled, subscribed_at)
             VALUES (?, ?, ?, ?, 1, ?)`,
          )
          .bind(userId, shared.id, input.name, input.trustWeight, input.nowIso),
      ];
      if (shared.enabled === 0) {
        stmts.push(
          this.db
            .prepare('UPDATE sources SET enabled = 1 WHERE id = ? AND enabled = 0')
            .bind(shared.id),
        );
      }
      await this.db.batch(stmts);
      const subscribed = await this.getUserSourceById(userId, shared.id);
      return { status: 'created', source: subscribed! };
    }

    const sourceId = crypto.randomUUID();
    await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO sources (
             id, name, feed_url, source_type, trust_weight, etag,
             enabled, last_polled_at, next_check_at, consecutive_failures
           ) VALUES (?, ?, ?, ?, ?, NULL, 1, NULL, ?, 0)`,
        )
        .bind(sourceId, input.name, input.feedUrl, input.sourceType, input.trustWeight, input.nowIso),
      this.db
        .prepare(
          `INSERT INTO user_sources (user_id, source_id, name, trust_weight, enabled, subscribed_at)
           VALUES (?, ?, ?, ?, 1, ?)`,
        )
        .bind(userId, sourceId, input.name, input.trustWeight, input.nowIso),
    ]);
    shared = await this.getUserSourceById(userId, sourceId);
    return { status: 'created', source: shared! };
  }

  async updateUserSource(
    userId: string,
    sourceId: string,
    patch: { name?: string; trustWeight?: number; enabled?: boolean },
  ): Promise<SourceRecord | null> {
    const existing = await this.getUserSourceById(userId, sourceId);
    if (!existing) return null;

    const nextName = patch.name !== undefined ? patch.name : existing.name;
    const nextTrust = patch.trustWeight !== undefined ? patch.trustWeight : existing.trust_weight;
    const nextEnabled =
      patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled;

    await this.db
      .prepare(
        'UPDATE user_sources SET name = ?, trust_weight = ?, enabled = ? WHERE user_id = ? AND source_id = ?',
      )
      .bind(nextName, nextTrust, nextEnabled, userId, sourceId)
      .run();

    await this.syncSharedSourcePollingState(sourceId);
    return this.getUserSourceById(userId, sourceId);
  }

  async unsubscribeUserFromSource(userId: string, sourceId: string): Promise<boolean> {
    const res = await this.db
      .prepare('DELETE FROM user_sources WHERE user_id = ? AND source_id = ?')
      .bind(userId, sourceId)
      .run();
    const deleted = (res.meta.changes ?? 0) > 0;
    if (deleted) {
      await this.syncSharedSourcePollingState(sourceId);
    }
    return deleted;
  }

  /**
   * Keeps shared source polling active whenever at least one user has an enabled
   * subscription, and pauses polling for non-seeded custom feeds once nobody follows them.
   * Uses atomic EXISTS/NOT EXISTS predicates to avoid concurrent disable/enable races.
   */
  private async syncSharedSourcePollingState(sourceId: string): Promise<void> {
    const stmts: D1PreparedStatement[] = [
      this.db
        .prepare(
          `UPDATE sources
           SET enabled = 1
           WHERE id = ? AND enabled = 0
             AND EXISTS (
               SELECT 1 FROM user_sources WHERE source_id = ? AND enabled = 1
             )`,
        )
        .bind(sourceId, sourceId),
    ];
    if (!sourceId.startsWith('seed-')) {
      stmts.push(
        this.db
          .prepare(
            `UPDATE sources
             SET enabled = 0
             WHERE id = ? AND enabled = 1
               AND NOT EXISTS (
                 SELECT 1 FROM user_sources WHERE source_id = ? AND enabled = 1
               )`,
          )
          .bind(sourceId, sourceId),
      );
    }
    await this.db.batch(stmts);
  }

  async getSourceMentionById(id: string): Promise<SourceMentionRecord | null> {
    return this.db
      .prepare('SELECT * FROM source_mentions WHERE id = ?')
      .bind(id)
      .first<SourceMentionRecord>();
  }

  async setUserMentionDecision(
    userId: string,
    mentionId: string,
    status: 'approved' | 'dismissed',
    nowIso: string,
  ): Promise<SourceMentionRecord | null> {
    const existing = await this.db
      .prepare(
        `SELECT m.*
         FROM source_mentions m
         LEFT JOIN user_sources us ON us.user_id = ? AND us.source_id = m.source_id
         LEFT JOIN user_mention_decisions d ON d.user_id = ? AND d.mention_id = m.id
         WHERE m.id = ? AND (us.source_id IS NOT NULL OR d.mention_id IS NOT NULL)`,
      )
      .bind(userId, userId, mentionId)
      .first<SourceMentionRecord>();

    if (!existing) return null;

    await this.db
      .prepare(
        `INSERT INTO user_mention_decisions (user_id, mention_id, review_status, decided_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, mention_id) DO UPDATE SET
           review_status = excluded.review_status,
           decided_at = excluded.decided_at`,
      )
      .bind(userId, mentionId, status, nowIso)
      .run();

    return { ...existing, review_status: status };
  }

  async listInboxJoined(userId: string, status: ReviewStatus): Promise<InboxJoinedRow[]> {
    interface MentionWithSourceRow {
      id: string;
      source_id: string;
      title_id: string;
      season_id: string | null;
      item_guid: string;
      item_url: string;
      item_title: string;
      short_attribution: string;
      published_at: string | null;
      s_name: string;
      s_feed_url: string;
      s_source_type: SourceType;
      s_trust_weight: number;
      s_etag: string | null;
      s_enabled: number;
      s_last_polled_at: string | null;
      s_next_check_at: string;
      s_consecutive_failures: number;
    }

    const { results: mentionRows } =
      status === 'pending'
        ? await this.db
            .prepare(
              `SELECT
                 m.id, m.source_id, m.title_id, m.season_id, m.item_guid, m.item_url,
                 m.item_title, m.short_attribution, m.published_at,
                 us.name AS s_name, s.feed_url AS s_feed_url, s.source_type AS s_source_type,
                 us.trust_weight AS s_trust_weight, s.etag AS s_etag, us.enabled AS s_enabled,
                 s.last_polled_at AS s_last_polled_at, s.next_check_at AS s_next_check_at,
                 s.consecutive_failures AS s_consecutive_failures
               FROM user_sources us
               CROSS JOIN source_mentions m ON m.source_id = us.source_id
               JOIN sources s ON s.id = us.source_id
               LEFT JOIN user_mention_decisions d ON d.user_id = us.user_id AND d.mention_id = m.id
               WHERE us.user_id = ? AND us.enabled = 1 AND d.mention_id IS NULL
               ORDER BY COALESCE(m.published_at, '') DESC, m.id DESC
               LIMIT 200`,
            )
            .bind(userId)
            .all<MentionWithSourceRow>()
        : await this.db
            .prepare(
              `SELECT
                 m.id, m.source_id, m.title_id, m.season_id, m.item_guid, m.item_url,
                 m.item_title, m.short_attribution, m.published_at,
                 COALESCE(us.name, s.name) AS s_name, s.feed_url AS s_feed_url, s.source_type AS s_source_type,
                 COALESCE(us.trust_weight, s.trust_weight) AS s_trust_weight, s.etag AS s_etag,
                 COALESCE(us.enabled, 0) AS s_enabled,
                 s.last_polled_at AS s_last_polled_at, s.next_check_at AS s_next_check_at,
                 s.consecutive_failures AS s_consecutive_failures
               FROM user_mention_decisions d
               JOIN source_mentions m ON m.id = d.mention_id
               JOIN sources s ON s.id = m.source_id
               LEFT JOIN user_sources us ON us.user_id = d.user_id AND us.source_id = m.source_id
               WHERE d.user_id = ? AND d.review_status = ?
               ORDER BY COALESCE(m.published_at, '') DESC, m.id DESC
               LIMIT 200`,
            )
            .bind(userId, status)
            .all<MentionWithSourceRow>();

    if (mentionRows.length === 0) {
      return [];
    }

    const titleIds = [...new Set(mentionRows.map((m) => m.title_id))];

    const batchStmts: D1PreparedStatement[] = [];
    for (const chunk of chunkArray(titleIds)) {
      const placeholders = chunk.map(() => '?').join(', ');
      batchStmts.push(
        this.db.prepare(`SELECT * FROM titles WHERE id IN (${placeholders})`).bind(...chunk),
      );
    }
    const seasonsOffset = batchStmts.length;
    for (const chunk of chunkArray(titleIds)) {
      const placeholders = chunk.map(() => '?').join(', ');
      batchStmts.push(
        this.db
          .prepare(
            `SELECT * FROM seasons WHERE title_id IN (${placeholders}) ORDER BY title_id ASC, season_number DESC`,
          )
          .bind(...chunk),
      );
    }
    const availOffset = batchStmts.length;
    for (const chunk of chunkArray(titleIds)) {
      const placeholders = chunk.map(() => '?').join(', ');
      batchStmts.push(
        this.db
          .prepare(
            `SELECT a.*, p.canonical_name AS provider_name, p.is_addon AS provider_is_addon_int, p.logo_path AS provider_logo_path
             FROM availability a
             JOIN providers p ON p.id = a.provider_id
             WHERE a.title_id IN (${placeholders}) AND a.region = 'US'`,
          )
          .bind(...chunk),
      );
    }

    const batchResults = await this.db.batch(batchStmts);

    const titleMap = new Map<string, TitleRecord>();
    for (let i = 0; i < seasonsOffset; i++) {
      const res = batchResults[i] as D1Result<TitleRecord> | undefined;
      for (const t of res?.results ?? []) {
        titleMap.set(t.id, t);
      }
    }

    const seasonById = new Map<string, SeasonRecord>();
    const latestSeasonByTitleId = new Map<string, SeasonRecord>();
    for (let i = seasonsOffset; i < availOffset; i++) {
      const res = batchResults[i] as D1Result<SeasonRecord> | undefined;
      for (const s of res?.results ?? []) {
        seasonById.set(s.id, s);
        if (!latestSeasonByTitleId.has(s.title_id)) {
          latestSeasonByTitleId.set(s.title_id, s);
        }
      }
    }

    const missingSeasonIds = mentionRows
      .map((m) => m.season_id)
      .filter((id): id is string => id !== null && !seasonById.has(id));
    if (missingSeasonIds.length > 0) {
      for (const s of await this.getSeasonsByIds(missingSeasonIds)) {
        seasonById.set(s.id, s);
      }
    }

    const availByKey = new Map<string, AvailabilityWithProvider[]>();
    for (let i = availOffset; i < batchResults.length; i++) {
      const res = batchResults[i] as
        | D1Result<AvailabilityWithProvider & { provider_is_addon_int: number }>
        | undefined;
      for (const row of res?.results ?? []) {
        const key = `${row.title_id}|${row.season_id ?? ''}`;
        let list = availByKey.get(key);
        if (!list) {
          list = [];
          availByKey.set(key, list);
        }
        list.push({
          ...row,
          provider_is_addon: row.provider_is_addon_int === 1,
        });
      }
    }

    const rows: InboxJoinedRow[] = [];
    for (const row of mentionRows) {
      const title = titleMap.get(row.title_id);
      if (!title) continue;
      const mention: SourceMentionRecord = {
        id: row.id,
        source_id: row.source_id,
        title_id: row.title_id,
        season_id: row.season_id,
        item_guid: row.item_guid,
        item_url: row.item_url,
        item_title: row.item_title,
        short_attribution: row.short_attribution,
        published_at: row.published_at,
        review_status: status,
      };
      const source: SourceRecord = {
        id: row.source_id,
        name: row.s_name,
        feed_url: row.s_feed_url,
        source_type: row.s_source_type,
        trust_weight: row.s_trust_weight,
        etag: row.s_etag,
        enabled: row.s_enabled,
        last_polled_at: row.s_last_polled_at,
        next_check_at: row.s_next_check_at,
        consecutive_failures: row.s_consecutive_failures,
      };
      const season =
        mention.season_id !== null
          ? (seasonById.get(mention.season_id) ?? null)
          : title.media_type === 'series'
            ? (latestSeasonByTitleId.get(title.id) ?? null)
            : null;
      const availKey = `${title.id}|${title.media_type === 'series' ? (season?.id ?? '') : ''}`;
      const availability = availByKey.get(availKey) ?? [];
      rows.push({ mention, source, title, season, availability });
    }
    return rows;
  }

  // --- Watchlist View Preferences (Per-User) ---

  async getWatchlistViewPreferences(userId: string): Promise<WatchlistViewPreferences> {
    const row = await this.db
      .prepare(
        `SELECT group_by, sort_by, provider_filter, include_addons
         FROM watchlist_view_preferences
         WHERE user_id = ?`,
      )
      .bind(userId)
      .first<{
        group_by: GroupByOption;
        sort_by: SortOption;
        provider_filter: string;
        include_addons: number;
      }>();

    if (!row) {
      return { ...DEFAULT_WATCHLIST_VIEW_PREFERENCES };
    }

    return {
      groupBy: row.group_by,
      sort: row.sort_by,
      providerFilter: row.provider_filter,
      includeAddons: row.include_addons === 1,
    };
  }

  async saveWatchlistViewPreferences(
    userId: string,
    prefs: WatchlistViewPreferences,
    nowIso: string,
  ): Promise<WatchlistViewPreferences> {
    await this.db
      .prepare(
        `INSERT INTO watchlist_view_preferences (
           user_id, group_by, sort_by, provider_filter, include_addons, include_inactive, updated_at
         ) VALUES (?, ?, ?, ?, ?, 0, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           group_by = excluded.group_by,
           sort_by = excluded.sort_by,
           provider_filter = excluded.provider_filter,
           include_addons = excluded.include_addons,
           include_inactive = 0,
           updated_at = excluded.updated_at`,
      )
      .bind(
        userId,
        prefs.groupBy,
        prefs.sort,
        prefs.providerFilter,
        prefs.includeAddons ? 1 : 0,
        nowIso,
      )
      .run();

    return { ...prefs };
  }

  // --- Watchlist Share (Per-User) ---

  async getWatchlistShare(userId: string): Promise<WatchlistShareInfo | null> {
    const row = await this.db
      .prepare('SELECT share_token, created_at FROM watchlist_shares WHERE user_id = ?')
      .bind(userId)
      .first<{ share_token: string; created_at: string }>();

    if (!row) return null;
    return {
      token: row.share_token,
      sharePath: `/share/${row.share_token}`,
      createdAt: row.created_at,
    };
  }

  async getWatchlistShareByToken(token: string): Promise<WatchlistShareLookup | null> {
    const row = await this.db
      .prepare(
        `SELECT ws.user_id, ws.share_token, ws.created_at, u.display_name
         FROM watchlist_shares ws
         JOIN users u ON u.id = ws.user_id
         WHERE ws.share_token = ?`,
      )
      .bind(token)
      .first<{
        user_id: string;
        share_token: string;
        created_at: string;
        display_name: string;
      }>();

    if (!row) return null;
    return {
      userId: row.user_id,
      ownerDisplayName: row.display_name,
      token: row.share_token,
      sharePath: `/share/${row.share_token}`,
      createdAt: row.created_at,
    };
  }

  async getOrCreateWatchlistShare(
    userId: string,
    candidateToken: string,
    nowIso: string,
  ): Promise<WatchlistShareInfo> {
    await this.db
      .prepare(
        `INSERT OR IGNORE INTO watchlist_shares (user_id, share_token, created_at)
         VALUES (?, ?, ?)`,
      )
      .bind(userId, candidateToken, nowIso)
      .run();

    const saved = await this.getWatchlistShare(userId);
    if (!saved) {
      throw new Error('Failed to create or load watchlist share token');
    }
    return saved;
  }

  async rotateWatchlistShare(
    userId: string,
    newToken: string,
    nowIso: string,
  ): Promise<WatchlistShareInfo> {
    await this.db
      .prepare(
        `INSERT INTO watchlist_shares (user_id, share_token, created_at)
         VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           share_token = excluded.share_token,
           created_at = excluded.created_at`,
      )
      .bind(userId, newToken, nowIso)
      .run();

    const saved = await this.getWatchlistShare(userId);
    if (!saved) {
      throw new Error('Failed to rotate watchlist share token');
    }
    return saved;
  }

  async deleteWatchlistShare(userId: string): Promise<boolean> {
    const res = await this.db
      .prepare('DELETE FROM watchlist_shares WHERE user_id = ?')
      .bind(userId)
      .run();
    return (res.meta.changes ?? 0) > 0;
  }

  // --- Taste Preferences & Scoring Context (Per-User) ---

  async listPreferences(userId: string): Promise<TastePreferenceRecord[]> {
    const { results } = await this.db
      .prepare('SELECT * FROM taste_preferences WHERE user_id = ? ORDER BY created_at DESC')
      .bind(userId)
      .all<TastePreferenceRecord>();
    return results;
  }

  async listSeedPreferenceTitles(userId: string): Promise<Map<string, TitleRecord>> {
    const { results } = await this.db
      .prepare(
        `SELECT t.*
         FROM taste_preferences tp
         JOIN titles t ON t.id = tp.value
         WHERE tp.user_id = ? AND tp.pref_type = 'seed_title'`,
      )
      .bind(userId)
      .all<TitleRecord>();
    return new Map(results.map((t) => [t.id, t]));
  }

  async addPreference(
    userId: string,
    prefType: PrefType,
    value: string,
    nowIso: string,
  ): Promise<TastePreferenceRecord> {
    const existing = await this.db
      .prepare('SELECT * FROM taste_preferences WHERE user_id = ? AND pref_type = ? AND value = ?')
      .bind(userId, prefType, value)
      .first<TastePreferenceRecord>();
    if (existing) return existing;

    const id = crypto.randomUUID();
    await this.db
      .prepare(
        'INSERT INTO taste_preferences (id, user_id, pref_type, value, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .bind(id, userId, prefType, value, nowIso)
      .run();

    return (await this.db
      .prepare('SELECT * FROM taste_preferences WHERE id = ? AND user_id = ?')
      .bind(id, userId)
      .first<TastePreferenceRecord>())!;
  }

  async deletePreference(userId: string, id: string): Promise<boolean> {
    const res = await this.db
      .prepare('DELETE FROM taste_preferences WHERE id = ? AND user_id = ?')
      .bind(id, userId)
      .run();
    return (res.meta.changes ?? 0) > 0;
  }

  async getScoringContext(
    userId: string,
    targetTitleIds?: readonly string[],
  ): Promise<{
    positiveGenres: Set<string>;
    explicitAvoidGenres: Set<string>;
    dismissedGenreCounts: Map<string, number>;
    sourceTrustByTitleId: Map<string, { sourceName: string; trustWeight: number }>;
  }> {
    const trustQueryPromise = (async (): Promise<TitleSourceTrustRow[]> => {
      if (targetTitleIds !== undefined) {
        const uniqueIds = [...new Set(targetTitleIds)];
        if (uniqueIds.length === 0) return [];
        const stmts: D1PreparedStatement[] = [];
        for (const chunk of chunkArray(uniqueIds, 85)) {
          const placeholders = chunk.map(() => '?').join(', ');
          stmts.push(
            this.db
              .prepare(
                `SELECT m.title_id, us.name AS source_name, us.trust_weight
                 FROM source_mentions m
                 JOIN user_sources us ON us.user_id = ? AND us.source_id = m.source_id AND us.enabled = 1
                 LEFT JOIN user_mention_decisions d ON d.user_id = ? AND d.mention_id = m.id
                 WHERE m.title_id IN (${placeholders})
                   AND (d.review_status IS NULL OR d.review_status = 'approved')`,
              )
              .bind(userId, userId, ...chunk),
          );
        }
        const batches = await this.db.batch<TitleSourceTrustRow>(stmts);
        const rows: TitleSourceTrustRow[] = [];
        for (const b of batches) {
          for (const r of b.results) rows.push(r);
        }
        return rows;
      }

      const { results } = await this.db
        .prepare(
          `SELECT m.title_id, us.name AS source_name, us.trust_weight
           FROM user_sources us
           CROSS JOIN source_mentions m ON m.source_id = us.source_id
           LEFT JOIN user_mention_decisions d ON d.user_id = us.user_id AND d.mention_id = m.id
           WHERE us.user_id = ? AND us.enabled = 1
             AND (d.review_status IS NULL OR d.review_status = 'approved')`,
        )
        .bind(userId)
        .all<TitleSourceTrustRow>();
      return results;
    })();

    const [prefs, seedTitleRowsRes, highRatedRes, dismissedRowsRes, trustRows] =
      await Promise.all([
        this.listPreferences(userId),
        this.db
          .prepare(
            `SELECT t.genres_json
             FROM taste_preferences tp
             JOIN titles t ON t.id = tp.value
             WHERE tp.user_id = ? AND tp.pref_type = 'seed_title'`,
          )
          .bind(userId)
          .all<{ genres_json: string }>(),
        this.db
          .prepare(
            `SELECT t.genres_json
             FROM watchlist_items w
             JOIN titles t ON t.id = w.title_id
             WHERE w.user_id = ? AND w.user_rating >= 4`,
          )
          .bind(userId)
          .all<{ genres_json: string }>(),
        this.db
          .prepare(
            `SELECT t.genres_json
             FROM watchlist_items w
             JOIN titles t ON t.id = w.title_id
             WHERE w.user_id = ? AND w.state = 'dismissed'
             UNION ALL
             SELECT t.genres_json
             FROM user_mention_decisions d
             JOIN source_mentions m ON m.id = d.mention_id
             JOIN titles t ON t.id = m.title_id
             WHERE d.user_id = ? AND d.review_status = 'dismissed'`,
          )
          .bind(userId, userId)
          .all<{ genres_json: string }>(),
        trustQueryPromise,
      ]);

    const positiveGenres = new Set<string>();
    const explicitAvoidGenres = new Set<string>();

    for (const p of prefs) {
      if (p.pref_type === 'genre_like') {
        positiveGenres.add(p.value);
      } else if (p.pref_type === 'genre_avoid') {
        explicitAvoidGenres.add(p.value);
      }
    }

    for (const row of seedTitleRowsRes.results) {
      for (const g of parseGenresJson(row.genres_json)) {
        positiveGenres.add(g);
      }
    }

    for (const row of highRatedRes.results) {
      for (const g of parseGenresJson(row.genres_json)) {
        positiveGenres.add(g);
      }
    }

    const dismissedGenreCounts = new Map<string, number>();
    for (const row of dismissedRowsRes.results) {
      for (const g of parseGenresJson(row.genres_json)) {
        dismissedGenreCounts.set(g, (dismissedGenreCounts.get(g) ?? 0) + 1);
      }
    }

    const sourceTrustByTitleId = new Map<string, { sourceName: string; trustWeight: number }>();
    for (const row of trustRows) {
      const cur = sourceTrustByTitleId.get(row.title_id);
      if (!cur || row.trust_weight > cur.trustWeight) {
        sourceTrustByTitleId.set(row.title_id, {
          sourceName: row.source_name,
          trustWeight: row.trust_weight,
        });
      }
    }

    return {
      positiveGenres,
      explicitAvoidGenres,
      dismissedGenreCounts,
      sourceTrustByTitleId,
    };
  }
}

export function parseGenresJson(genresJson: string): string[] {
  try {
    const parsed: unknown = JSON.parse(genresJson);
    if (Array.isArray(parsed)) {
      return parsed.filter((x): x is string => typeof x === 'string');
    }
    return [];
  } catch {
    return [];
  }
}

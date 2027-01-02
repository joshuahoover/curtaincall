import { Hono, type Context } from 'hono';
import {
  createInstrumentedD1,
  DEFAULT_HTTP_D1_THRESHOLDS,
  DEFAULT_JOB_D1_THRESHOLDS,
} from '../db/instrumented-db';
import { parseGenresJson, Repository, type WatchlistJoinedRow } from '../db/repository';
import { deriveSeasonConfidence, getTodayNewYork } from '../domain/dates';
import { groupWatchlistItems, selectPreferredProviderId } from '../domain/grouping';
import {
  ApiErrorCode,
  ApiErrorEnvelope,
  AuthUser,
  GroupByOption,
  InboxItem,
  MediaType,
  MetadataAdapter,
  PrefType,
  ReviewStatus,
  SharedWatchlistItemView,
  SharedWatchlistResponse,
  SortOption,
  SourceAdapter,
  SourceType,
  TitlePreview,
  TMDB_GENRES,
  WatchlistItemView,
  WatchlistState,
  WatchlistViewMode,
} from '../domain/types';
import { Env } from '../worker-env';
import { computeDeterministicScore } from '../scoring/engine';
import { TmdbAdapter } from '../adapters/tmdb';
import { RssSourceAdapter } from '../adapters/rss';
import {
  hydrateAndSaveMovie,
  hydrateAndSaveSeries,
  runScheduledRefresh,
} from '../jobs/refresh';
import {
  AuthContextVariables,
  buildClearSessionCookie,
  buildSessionCookie,
  createAuthMiddleware,
  createCsrfMiddleware,
  DEFAULT_OWNER_EMAIL,
  defaultJwtVerifier,
  JwtVerifier,
  parseCookieValue,
  parseSessionCookie,
  resolveRequestUser,
  SESSION_TTL_SECONDS,
  toAuthUser,
} from './auth';
import {
  createCloudflareEmailSender,
  DEFAULT_EMAIL_FROM,
  type EmailSender,
} from './email';
import {
  deriveDefaultDisplayName,
  generateOtpCode,
  generateSessionToken,
  hashOtpCode,
  hashPassword,
  hashSessionToken,
  isValidEmail,
  isValidOtpCodeFormat,
  normalizeEmail,
  normalizeOtpCode,
  OTP_MAX_ATTEMPTS,
  OTP_MAX_REQUESTS_PER_HOUR,
  OTP_RESEND_COOLDOWN_SECONDS,
  OTP_TTL_SECONDS,
  PASSWORD_MAX_LENGTH,
  validatePassword,
  verifyOtpCode,
  verifyPassword,
} from './password';

export interface AppDependencies {
  createTmdb?: (env: Env) => MetadataAdapter;
  createRss?: () => SourceAdapter;
  createEmailSender?: (env: Env) => EmailSender | null;
  jwtVerifier?: JwtVerifier;
  now?: () => Date;
}

const MAX_SOURCES_PER_USER = 50;
const MAX_DISPLAY_NAME_LENGTH = 60;

const VALID_WATCHLIST_STATES = new Set<WatchlistState>([
  'queued',
  'watching',
  'completed',
  'dropped',
  'dismissed',
]);

const VALID_WATCHLIST_VIEWS = new Set<WatchlistViewMode>(['watchlist', 'watched']);

const VALID_SOURCE_TYPES = new Set<SourceType>([
  'podcast',
  'newsletter',
  'critic_rss',
  'web_page',
]);

const VALID_REVIEW_STATUSES = new Set<ReviewStatus>([
  'pending',
  'approved',
  'dismissed',
]);

const VALID_GROUP_BY_OPTIONS = new Set<GroupByOption>(['none', 'service', 'end_date']);
const VALID_SORT_OPTIONS = new Set<SortOption>(['custom', 'score', 'end_date', 'service']);

const CANONICAL_GENRE_SET = new Set<string>(TMDB_GENRES);

function apiError(error: string, code: ApiErrorCode): ApiErrorEnvelope {
  return { error, code };
}

function parseBoolParam(val: string | undefined, fallback = false): boolean {
  if (val === undefined) return fallback;
  return val === 'true' || val === '1';
}

const SHARE_TOKEN_REGEX = /^[A-Za-z0-9_-]{32,128}$/;

function generateShareToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function resolveSharedProvider(
  item: WatchlistItemView,
): { providerName: string | null; providerLogoPath: string | null } {
  if (item.providerOverrideName) {
    return {
      providerName: item.providerOverrideName,
      providerLogoPath: item.providerOverrideLogoPath ?? null,
    };
  }

  const active = item.availability.filter(
    (a) => a.syncStatus !== 'removed' && a.monetizationType !== 'rent_buy_excluded',
  );
  const preferred =
    active.find(
      (a) => a.monetizationType === 'subscription_base' || a.monetizationType === 'free_with_ads',
    ) ?? active[0];

  if (!preferred) {
    return { providerName: null, providerLogoPath: null };
  }
  return {
    providerName: preferred.providerName,
    providerLogoPath: preferred.providerLogoPath ?? null,
  };
}

function mapWatchlistJoinedRows(
  rows: WatchlistJoinedRow[],
  scoringCtx: Awaited<ReturnType<Repository['getScoringContext']>>,
): WatchlistItemView[] {
  return rows.map((row) => {
    const genres = parseGenresJson(row.title.genres_json);
    const score = computeDeterministicScore({
      genres,
      voteAverage: row.title.vote_average,
      voteCount: row.title.vote_count,
      positiveGenres: scoringCtx.positiveGenres,
      explicitAvoidGenres: scoringCtx.explicitAvoidGenres,
      dismissedGenreCounts: scoringCtx.dismissedGenreCounts,
      citingSource: scoringCtx.sourceTrustByTitleId.get(row.title.id) ?? null,
    });

    return {
      id: row.watchlist.id,
      titleId: row.title.id,
      tmdbId: row.title.tmdb_id,
      mediaType: row.title.media_type,
      name: row.title.name,
      releaseYear: row.title.release_year,
      releaseDate: row.title.release_date,
      overviewShort: row.title.overview_short,
      posterPath: row.title.poster_path,
      genres,
      voteAverage: row.title.vote_average,
      voteCount: row.title.vote_count,
      state: row.watchlist.state,
      userRating: row.watchlist.user_rating,
      providerOverrideId: row.watchlist.provider_override_id,
      providerOverrideName: row.providerOverrideName,
      providerOverrideLogoPath: row.providerOverrideLogoPath,
      notes: row.watchlist.notes,
      seasonId: row.season?.id ?? null,
      seasonNumber: row.season?.season_number ?? null,
      episodeCount: row.season?.episode_count ?? null,
      premiereDate: row.season?.premiere_date ?? null,
      finaleDate: row.season?.finale_date ?? null,
      dateConfidence: row.season?.date_confidence ?? null,
      partSummary: row.season?.part_summary ?? null,
      seasonStatus: row.season?.status ?? null,
      lastCheckedAt: row.season?.last_checked_at ?? row.title.last_checked_at,
      lastChangedAt: row.season?.last_changed_at ?? row.title.last_changed_at,
      availability: row.availability.map((a) => ({
        providerId: a.provider_id,
        providerName: a.provider_name,
        providerLogoPath: a.provider_logo_path ?? null,
        monetizationType: a.monetization_type,
        availabilityScope: a.availability_scope,
        syncStatus: a.sync_status,
        lastVerifiedAt: a.last_verified_at,
      })),
      score,
      addedAt: row.watchlist.added_at,
      updatedAt: row.watchlist.updated_at,
    };
  });
}

function toSharedWatchlistItems(items: WatchlistItemView[]): SharedWatchlistItemView[] {
  return items.map((item, idx) => {
    const { providerName, providerLogoPath } = resolveSharedProvider(item);
    return {
      rank: item.globalRank ?? idx + 1,
      tmdbId: item.tmdbId,
      mediaType: item.mediaType,
      name: item.name,
      releaseYear: item.releaseYear,
      posterPath: item.posterPath,
      genres: item.genres,
      state: item.state,
      userRating: item.userRating,
      notes: item.notes,
      seasonNumber: item.seasonNumber,
      seasonStatus: item.seasonStatus,
      finaleDate: item.finaleDate,
      dateConfidence: item.dateConfidence,
      providerName,
      providerLogoPath,
    };
  });
}

type AppEnv = {
  Bindings: Env;
  Variables: AuthContextVariables;
};

function getRepo(c: Context<AppEnv>): Repository {
  return new Repository(c.get('db'));
}

function getCurrentUser(c: Context<AppEnv>): AuthUser {
  return c.get('user');
}

export function createApp(deps: AppDependencies = {}): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const getTmdb = (env: Env) =>
    deps.createTmdb ? deps.createTmdb(env) : new TmdbAdapter(env.TMDB_READ_TOKEN);
  const getRss = () => (deps.createRss ? deps.createRss() : new RssSourceAdapter());
  const getEmailSender = (env: Env): EmailSender | null => {
    if (deps.createEmailSender) return deps.createEmailSender(env);
    if (!env.EMAIL) return null;
    const fromEmail = env.EMAIL_FROM?.trim() || DEFAULT_EMAIL_FROM;
    return createCloudflareEmailSender(env.EMAIL, fromEmail);
  };
  const getNow = () => (deps.now ? deps.now() : new Date());
  const jwtVerifier = deps.jwtVerifier ?? defaultJwtVerifier;

  // Request-scoped D1 performance instrumentation (zero extra queries; logs structured warning if budgets are breached)
  app.use('/api/*', async (c, next) => {
    const instrumented = createInstrumentedD1(c.env.DB);
    c.set('db', instrumented.db);
    try {
      await next();
    } finally {
      const thresholds =
        c.req.path === '/api/admin/refresh'
          ? DEFAULT_JOB_D1_THRESHOLDS
          : DEFAULT_HTTP_D1_THRESHOLDS;
      const logPath = c.req.path.startsWith('/api/shared/watchlist/')
        ? '/api/shared/watchlist/:token'
        : c.req.path;
      instrumented.warnIfExceeded(
        {
          method: c.req.method,
          path: logPath,
          status: c.res.status,
        },
        thresholds,
      );
    }
  });

  // CSRF protection on all mutating /api/* routes (including /api/auth/*)
  app.use('/api/*', createCsrfMiddleware());

  // Unauthenticated health probe
  app.get('/health', (c) => c.json({ ok: true }));

  // --- Public Auth Endpoints ---

  // GET /api/auth/me (returns { user: AuthUser | null, accessLoginEnabled } without 401 console noise)
  app.get('/api/auth/me', async (c) => {
    c.header('Cache-Control', 'no-store');
    const repo = getRepo(c);
    const resolved = await resolveRequestUser(c, repo, {
      verifier: jwtVerifier,
      nowIso: getNow().toISOString(),
    });
    const accessLoginEnabled = Boolean(
      c.env.CF_ACCESS_TEAM_DOMAIN?.trim() && c.env.CF_ACCESS_AUD?.trim(),
    );
    return c.json({ user: resolved?.user ?? null, accessLoginEnabled });
  });

  // GET /api/auth/access-login (Cloudflare Access One-time PIN owner sign-in / password bootstrap)
  app.get('/api/auth/access-login', async (c) => {
    c.header('Cache-Control', 'no-store');
    const teamDomain = c.env.CF_ACCESS_TEAM_DOMAIN?.trim();
    const aud = c.env.CF_ACCESS_AUD?.trim();
    if (!teamDomain || !aud) {
      return c.json(apiError('Cloudflare Access login is not configured', 'UNAUTHORIZED'), 401);
    }

    const jwt =
      c.req.header('Cf-Access-Jwt-Assertion')?.trim() ||
      parseCookieValue(c.req.header('Cookie'), 'CF_Authorization');
    if (!jwt) {
      return c.json(apiError('Missing Cloudflare Access JWT assertion', 'UNAUTHORIZED'), 401);
    }

    const claims = await jwtVerifier(jwt, teamDomain, aud);
    if (!claims) {
      return c.json(apiError('Invalid or expired Cloudflare Access JWT', 'UNAUTHORIZED'), 401);
    }

    const repo = getRepo(c);
    const ownerEmail = normalizeEmail(c.env.OWNER_EMAIL ?? DEFAULT_OWNER_EMAIL);
    const now = getNow();
    const nowIso = now.toISOString();

    let userRecord = await repo.getUserByEmail(claims.email);
    const isAllowedAdmin =
      claims.email === ownerEmail || (userRecord !== null && userRecord.role === 'admin');
    if (!isAllowedAdmin) {
      return c.json(
        apiError('Cloudflare Access login is restricted to site admins', 'FORBIDDEN'),
        403,
      );
    }

    if (!userRecord) {
      userRecord = await repo.createUser({
        email: claims.email,
        displayName: deriveDefaultDisplayName(claims.email),
        passwordHash: null,
        role: 'admin',
        nowIso,
      });
      await repo.seedDefaultSourcesForUser(userRecord.id, nowIso);
    }

    const expiresAt = new Date(now.getTime() + SESSION_TTL_SECONDS * 1000).toISOString();
    const rawToken = generateSessionToken();
    const tokenHash = await hashSessionToken(rawToken);
    await repo.createSession({
      userId: userRecord.id,
      tokenHash,
      expiresAt,
      nowIso,
    });

    c.header('Set-Cookie', buildSessionCookie(rawToken, c.req.url));
    const redirectTarget = userRecord.password_hash ? '/' : '/?tab=settings';
    return c.redirect(redirectTarget, 302);
  });

  // POST /api/auth/otp/request (send a 6-digit passwordless sign-in / sign-up code via Cloudflare Email Sending)
  app.post('/api/auth/otp/request', async (c) => {
    c.header('Cache-Control', 'no-store');
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json(apiError('Invalid JSON body', 'VALIDATION_ERROR'), 400);
    }

    const rawEmail = typeof body.email === 'string' ? body.email : '';
    const rawDisplayName = typeof body.display_name === 'string' ? body.display_name.trim() : '';

    const email = normalizeEmail(rawEmail);
    if (!isValidEmail(email)) {
      return c.json(apiError('Please enter a valid email address', 'VALIDATION_ERROR'), 400);
    }

    if (rawDisplayName.length > MAX_DISPLAY_NAME_LENGTH) {
      return c.json(
        apiError(`Display name must be ${MAX_DISPLAY_NAME_LENGTH} characters or fewer`, 'VALIDATION_ERROR'),
        400,
      );
    }

    const emailSender = getEmailSender(c.env);
    if (!emailSender) {
      return c.json(
        apiError('Email delivery is not configured on this server', 'INTERNAL_ERROR'),
        503,
      );
    }

    const repo = getRepo(c);
    const now = getNow();
    const nowIso = now.toISOString();

    const latest = await repo.getLatestEmailOtp(email);
    if (latest) {
      const elapsedSeconds = Math.floor((now.getTime() - Date.parse(latest.created_at)) / 1000);
      if (elapsedSeconds >= 0 && elapsedSeconds < OTP_RESEND_COOLDOWN_SECONDS) {
        const waitSeconds = OTP_RESEND_COOLDOWN_SECONDS - elapsedSeconds;
        return c.json(
          apiError(
            `Please wait ${waitSeconds} second${waitSeconds === 1 ? '' : 's'} before requesting another code.`,
            'VALIDATION_ERROR',
          ),
          429,
        );
      }
    }

    const oneHourAgoIso = new Date(now.getTime() - 60 * 60 * 1000).toISOString();
    const recentCount = await repo.countRecentEmailOtps(email, oneHourAgoIso);
    if (recentCount >= OTP_MAX_REQUESTS_PER_HOUR) {
      return c.json(
        apiError('Too many verification codes requested. Please try again later.', 'VALIDATION_ERROR'),
        429,
      );
    }

    const code = generateOtpCode();
    const codeHash = await hashOtpCode(email, code);
    const expiresAt = new Date(now.getTime() + OTP_TTL_SECONDS * 1000).toISOString();

    const otpRecord = await repo.createEmailOtp({
      email,
      codeHash,
      displayName: rawDisplayName || null,
      expiresAt,
      nowIso,
    });

    try {
      await emailSender({
        to: email,
        code,
        expiresInMinutes: Math.round(OTP_TTL_SECONDS / 60),
      });
    } catch (err) {
      await repo.deleteEmailOtpById(otpRecord.id);
      const errCode =
        err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : undefined;
      console.error(
        JSON.stringify({
          event: 'otp_email_send_failed',
          code: errCode ?? null,
          message: err instanceof Error ? err.message : 'Unknown email send error',
        }),
      );
      return c.json(
        apiError('Could not send verification email. Please try again.', 'UPSTREAM_ERROR'),
        502,
      );
    }

    return c.json({
      ok: true,
      email,
      expiresInSeconds: OTP_TTL_SECONDS,
      cooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
    });
  });

  // POST /api/auth/otp/verify (verify 6-digit code, create account if new, issue session cookie)
  app.post('/api/auth/otp/verify', async (c) => {
    c.header('Cache-Control', 'no-store');
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json(apiError('Invalid JSON body', 'VALIDATION_ERROR'), 400);
    }

    const rawEmail = typeof body.email === 'string' ? body.email : '';
    const rawCode = typeof body.code === 'string' ? body.code : '';
    const rawDisplayName = typeof body.display_name === 'string' ? body.display_name.trim() : '';

    const email = normalizeEmail(rawEmail);
    const code = normalizeOtpCode(rawCode);

    if (!isValidEmail(email)) {
      return c.json(apiError('Please enter a valid email address', 'VALIDATION_ERROR'), 400);
    }
    if (!isValidOtpCodeFormat(code)) {
      return c.json(apiError('Please enter the 6-digit code from your email', 'VALIDATION_ERROR'), 400);
    }
    if (rawDisplayName.length > MAX_DISPLAY_NAME_LENGTH) {
      return c.json(
        apiError(`Display name must be ${MAX_DISPLAY_NAME_LENGTH} characters or fewer`, 'VALIDATION_ERROR'),
        400,
      );
    }

    const repo = getRepo(c);
    const now = getNow();
    const nowIso = now.toISOString();

    const latest = await repo.getLatestEmailOtp(email);
    if (!latest || latest.expires_at <= nowIso) {
      return c.json(
        apiError('This code has expired or is invalid. Please request a new code.', 'UNAUTHORIZED'),
        401,
      );
    }

    const consumedAttempt = await repo.consumeEmailOtpAttempt(
      latest.id,
      OTP_MAX_ATTEMPTS,
      nowIso,
    );
    if (!consumedAttempt) {
      return c.json(
        apiError('Too many incorrect attempts. Please request a new code.', 'UNAUTHORIZED'),
        401,
      );
    }

    const valid = await verifyOtpCode(email, code, latest.code_hash);
    if (!valid) {
      const remaining = Math.max(0, OTP_MAX_ATTEMPTS - (latest.attempts + 1));
      const message =
        remaining === 0
          ? 'Too many incorrect attempts. Please request a new code.'
          : 'Invalid verification code. Please try again.';
      return c.json(apiError(message, 'UNAUTHORIZED'), 401);
    }

    // Atomically consume all pending OTP codes for this email so the code cannot be replayed
    const deletedCount = await repo.deleteEmailOtpsForEmail(email);
    if (deletedCount === 0) {
      return c.json(
        apiError('This code has already been used or expired. Please request a new code.', 'UNAUTHORIZED'),
        401,
      );
    }

    let userRecord = await repo.getUserByEmail(email);
    let isNewUser = false;
    if (!userRecord) {
      isNewUser = true;
      const ownerEmail = normalizeEmail(c.env.OWNER_EMAIL ?? DEFAULT_OWNER_EMAIL);
      const displayName = rawDisplayName || latest.display_name || deriveDefaultDisplayName(email);
      userRecord = await repo.createUser({
        email,
        displayName,
        passwordHash: null,
        role: email === ownerEmail ? 'admin' : 'member',
        nowIso,
      });
      await repo.seedDefaultSourcesForUser(userRecord.id, nowIso);
    }

    const expiresAt = new Date(now.getTime() + SESSION_TTL_SECONDS * 1000).toISOString();
    const rawToken = generateSessionToken();
    const tokenHash = await hashSessionToken(rawToken);
    await repo.createSession({
      userId: userRecord.id,
      tokenHash,
      expiresAt,
      nowIso,
    });

    c.header('Set-Cookie', buildSessionCookie(rawToken, c.req.url));
    return c.json({ user: toAuthUser(userRecord), isNewUser });
  });

  // POST /api/auth/signup (retired in favor of verified email code sign-in/sign-up)
  app.post('/api/auth/signup', (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json(
      apiError(
        'Password signup has been replaced by email verification codes. Use /api/auth/otp/request to sign in or create an account.',
        'VALIDATION_ERROR',
      ),
      410,
    );
  });

  // POST /api/auth/login
  app.post('/api/auth/login', async (c) => {
    c.header('Cache-Control', 'no-store');
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json(apiError('Invalid JSON body', 'VALIDATION_ERROR'), 400);
    }

    const rawEmail = typeof body.email === 'string' ? body.email : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const email = normalizeEmail(rawEmail);

    if (!isValidEmail(email) || password.length === 0) {
      return c.json(apiError('Email and password are required', 'VALIDATION_ERROR'), 400);
    }
    if (password.length > PASSWORD_MAX_LENGTH) {
      return c.json(apiError('Invalid email or password', 'UNAUTHORIZED'), 401);
    }

    const repo = getRepo(c);
    const userRecord = await repo.getUserByEmail(email);
    const expectedHash = userRecord?.password_hash ?? null;
    const valid = await verifyPassword(password, expectedHash);
    if (!userRecord || !expectedHash || !valid) {
      return c.json(apiError('Invalid email or password', 'UNAUTHORIZED'), 401);
    }

    const now = getNow();
    const nowIso = now.toISOString();
    const expiresAt = new Date(now.getTime() + SESSION_TTL_SECONDS * 1000).toISOString();

    const rawToken = generateSessionToken();
    const tokenHash = await hashSessionToken(rawToken);
    const session = await repo.createSessionIfPasswordHashMatches({
      userId: userRecord.id,
      expectedPasswordHash: expectedHash,
      tokenHash,
      expiresAt,
      nowIso,
    });
    if (!session) {
      return c.json(apiError('Invalid email or password', 'UNAUTHORIZED'), 401);
    }

    c.header('Set-Cookie', buildSessionCookie(rawToken, c.req.url));
    return c.json({ user: toAuthUser(userRecord) });
  });

  // POST /api/auth/logout
  app.post('/api/auth/logout', async (c) => {
    c.header('Cache-Control', 'no-store');
    const rawToken = parseSessionCookie(c.req.header('Cookie'));
    if (rawToken) {
      const repo = getRepo(c);
      const tokenHash = await hashSessionToken(rawToken);
      await repo.deleteSessionByTokenHash(tokenHash);
    }
    c.header('Set-Cookie', buildClearSessionCookie(c.req.url));
    return c.body(null, 204);
  });

  // --- Unauthenticated Read-Only Shared Watchlist Endpoint (Token-Gated) ---

  app.get('/api/shared/watchlist/:token', async (c) => {
    const token = c.req.param('token');
    c.header('Cache-Control', 'no-store');
    c.header('X-Robots-Tag', 'noindex, nofollow');

    if (!SHARE_TOKEN_REGEX.test(token)) {
      return c.json(apiError('Shared watchlist not found', 'NOT_FOUND'), 404);
    }

    const repo = getRepo(c);
    const share = await repo.getWatchlistShareByToken(token);
    if (!share) {
      return c.json(apiError('Shared watchlist not found', 'NOT_FOUND'), 404);
    }

    const [rows, customOrder] = await Promise.all([
      repo.listWatchlistJoined(share.userId, 'visible'),
      repo.getWatchlistOrder(share.userId),
    ]);

    const itemViews =
      rows.length > 0
        ? mapWatchlistJoinedRows(
            rows,
            await repo.getScoringContext(
              share.userId,
              rows.map((r) => r.title.id),
            ),
          )
        : [];
    const todayNy = getTodayNewYork(getNow());

    const activeViews = itemViews.filter(
      (item) => item.state === 'queued' || item.state === 'watching',
    );
    const watchedViews = itemViews.filter((item) => item.state === 'completed');

    const rankedWatchlist =
      groupWatchlistItems(activeViews, {
        groupBy: 'none',
        sort: 'custom',
        includeAddons: true,
        includeRentBuy: false,
        todayNy,
        customOrder,
      })[0]?.items ?? [];

    const rankedWatched =
      groupWatchlistItems(watchedViews, {
        groupBy: 'none',
        sort: 'custom',
        includeAddons: true,
        includeRentBuy: false,
        todayNy,
        customOrder,
      })[0]?.items ?? [];

    let updatedAt = share.createdAt;
    for (const item of [...rankedWatchlist, ...rankedWatched]) {
      if (item.updatedAt > updatedAt) {
        updatedAt = item.updatedAt;
      }
    }

    const payload: SharedWatchlistResponse = {
      ownerDisplayName: share.ownerDisplayName,
      watchlist: toSharedWatchlistItems(rankedWatchlist),
      watched: toSharedWatchlistItems(rankedWatched),
      updatedAt,
    };
    return c.json(payload);
  });

  // --- Authenticated API Middleware (All remaining /api/* routes) ---
  app.use('/api/*', createAuthMiddleware({ verifier: jwtVerifier, now: getNow }));

  // PATCH /api/auth/profile
  app.patch('/api/auth/profile', async (c) => {
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json(apiError('Invalid JSON body', 'VALIDATION_ERROR'), 400);
    }

    const displayName = typeof body.display_name === 'string' ? body.display_name.trim() : '';
    if (displayName.length === 0 || displayName.length > MAX_DISPLAY_NAME_LENGTH) {
      return c.json(
        apiError(
          `Display name must be between 1 and ${MAX_DISPLAY_NAME_LENGTH} characters`,
          'VALIDATION_ERROR',
        ),
        400,
      );
    }

    const repo = getRepo(c);
    const user = getCurrentUser(c);
    const updated = await repo.updateUserProfile(user.id, displayName, getNow().toISOString());
    if (!updated) {
      return c.json(apiError('User not found', 'NOT_FOUND'), 404);
    }
    return c.json({ user: toAuthUser(updated) });
  });

  // POST /api/auth/password (set initial password or change existing password)
  app.post('/api/auth/password', async (c) => {
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json(apiError('Invalid JSON body', 'VALIDATION_ERROR'), 400);
    }

    const newPassword = typeof body.new_password === 'string' ? body.new_password : '';
    const currentPassword = typeof body.current_password === 'string' ? body.current_password : '';
    const pwCheck = validatePassword(newPassword);
    if (!pwCheck.ok) {
      return c.json(apiError(pwCheck.error, 'VALIDATION_ERROR'), 400);
    }

    const repo = getRepo(c);
    const authUser = getCurrentUser(c);
    const record = await repo.getUserById(authUser.id);
    if (!record) {
      return c.json(apiError('User not found', 'NOT_FOUND'), 404);
    }

    if (record.password_hash !== null) {
      if (!currentPassword) {
        return c.json(apiError('Current password is required', 'VALIDATION_ERROR'), 400);
      }
      if (currentPassword.length > PASSWORD_MAX_LENGTH) {
        return c.json(apiError('Current password is incorrect', 'UNAUTHORIZED'), 401);
      }
      const valid = await verifyPassword(currentPassword, record.password_hash);
      if (!valid) {
        return c.json(apiError('Current password is incorrect', 'UNAUTHORIZED'), 401);
      }
    }

    const newHash = await hashPassword(newPassword);
    await repo.updateUserPassword(record.id, newHash, getNow().toISOString());
    await repo.deleteOtherUserSessions(record.id, c.get('sessionId'));
    await repo.deleteEmailOtpsForEmail(record.email);

    const refreshed = await repo.getUserById(record.id);
    return c.json({ user: toAuthUser(refreshed!) });
  });

  // GET /api/providers (shared streaming provider catalog)
  app.get('/api/providers', async (c) => {
    const repo = getRepo(c);
    const providers = await repo.listProviders();
    return c.json({
      providers: providers.map((p) => ({
        id: p.id,
        tmdbProviderId: p.tmdb_provider_id,
        canonicalName: p.canonical_name,
        isAddon: p.is_addon === 1,
        logoPath: p.logo_path ?? null,
      })),
    });
  });

  // GET /api/preferred-providers
  app.get('/api/preferred-providers', async (c) => {
    const repo = getRepo(c);
    const user = getCurrentUser(c);
    const preferred = await repo.listPreferredProviders(user.id);
    return c.json({
      preferredProviders: preferred.map((p) => ({
        id: p.id,
        tmdbProviderId: p.tmdb_provider_id,
        canonicalName: p.canonical_name,
        isAddon: p.is_addon === 1,
        logoPath: p.logo_path ?? null,
      })),
    });
  });

  // PUT /api/preferred-providers
  app.put('/api/preferred-providers', async (c) => {
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json(apiError('Invalid JSON body', 'VALIDATION_ERROR'), 400);
    }

    if (
      !Array.isArray(body.provider_ids) ||
      body.provider_ids.some((id) => typeof id !== 'string' || id.trim() === '')
    ) {
      return c.json(
        apiError('provider_ids must be an array of non-empty provider IDs', 'VALIDATION_ERROR'),
        400,
      );
    }

    const providerIds = body.provider_ids.map((id) => (id as string).trim());
    const repo = getRepo(c);
    const missingId = await repo.findMissingProviderId(providerIds);
    if (missingId !== null) {
      return c.json(apiError(`Unknown provider ID: ${missingId}`, 'VALIDATION_ERROR'), 400);
    }

    const user = getCurrentUser(c);
    const savedIds = await repo.savePreferredProviders(
      user.id,
      providerIds,
      getNow().toISOString(),
    );
    return c.json({ provider_ids: savedIds });
  });

  // GET /api/watchlist (pure DB read, zero external calls)
  app.get('/api/watchlist', async (c) => {
    const viewRaw = c.req.query('view') ?? 'watchlist';
    const groupByRaw = c.req.query('groupBy') ?? 'none';
    const sortRaw = c.req.query('sort') ?? 'custom';
    if (!VALID_WATCHLIST_VIEWS.has(viewRaw as WatchlistViewMode)) {
      return c.json(apiError('Invalid view parameter', 'VALIDATION_ERROR'), 400);
    }
    if (groupByRaw !== 'none' && groupByRaw !== 'service' && groupByRaw !== 'end_date') {
      return c.json(apiError('Invalid groupBy parameter', 'VALIDATION_ERROR'), 400);
    }
    if (
      sortRaw !== 'custom' &&
      sortRaw !== 'score' &&
      sortRaw !== 'end_date' &&
      sortRaw !== 'service'
    ) {
      return c.json(apiError('Invalid sort parameter', 'VALIDATION_ERROR'), 400);
    }

    const view: WatchlistViewMode = viewRaw as WatchlistViewMode;
    const groupBy: GroupByOption = groupByRaw;
    const sort: SortOption = sortRaw;
    const includeAddons = parseBoolParam(c.req.query('includeAddons'), false);
    const includeRentBuy = parseBoolParam(c.req.query('includeRentBuy'), false);

    const repo = getRepo(c);
    const user = getCurrentUser(c);
    const [rows, customOrder] = await Promise.all([
      repo.listWatchlistJoined(user.id, view === 'watched' ? 'watched' : 'active'),
      sort === 'custom' ? repo.getWatchlistOrder(user.id) : Promise.resolve(undefined),
    ]);

    const itemViews =
      rows.length > 0
        ? mapWatchlistJoinedRows(
            rows,
            await repo.getScoringContext(
              user.id,
              rows.map((r) => r.title.id),
            ),
          )
        : [];

    const groups = groupWatchlistItems(itemViews, {
      groupBy,
      sort,
      includeAddons,
      includeRentBuy,
      todayNy: getTodayNewYork(getNow()),
      customOrder,
    });

    return c.json({ groups });
  });

  // GET /api/titles/search?q=<query>
  app.get('/api/titles/search', async (c) => {
    const q = (c.req.query('q') ?? '').trim();
    if (q.length < 2) {
      return c.json(
        apiError('Query parameter q must be at least 2 characters', 'VALIDATION_ERROR'),
        400,
      );
    }

    const tmdb = getTmdb(c.env);
    const res = await tmdb.searchTitles(q);
    if (res.status === 'ok') return c.json({ results: res.data });
    if (res.status === 'ok_empty') return c.json({ results: [] });
    return c.json(apiError(res.error, 'UPSTREAM_ERROR'), 502);
  });

  // GET /api/titles/:mediaType/:tmdbId/preview (read-only preview without writing D1)
  app.get('/api/titles/:mediaType/:tmdbId/preview', async (c) => {
    const mediaType = c.req.param('mediaType');
    const tmdbId = Number(c.req.param('tmdbId'));
    if ((mediaType !== 'series' && mediaType !== 'movie') || !Number.isInteger(tmdbId) || tmdbId <= 0) {
      return c.json(apiError('Invalid mediaType or tmdbId', 'VALIDATION_ERROR'), 400);
    }

    const repo = getRepo(c);
    const knownProviders = await repo.listProviders();
    const tmdb = getTmdb(c.env);
    const todayNy = getTodayNewYork(getNow());

    if (mediaType === 'series') {
      const res = await tmdb.fetchSeriesWithLatestSeason(tmdbId, todayNy, knownProviders);
      if (res.status === 'ok_empty') {
        return c.json(apiError('Title not found on TMDB', 'NOT_FOUND'), 404);
      }
      if (res.status !== 'ok') {
        return c.json(apiError(res.error, 'UPSTREAM_ERROR'), 502);
      }

      let seasonPreview: TitlePreview['season'] = null;
      if (res.data.latestSeason) {
        const derived = deriveSeasonConfidence(
          res.data.latestSeason.episodeCount,
          res.data.latestSeason.episodes,
          todayNy,
        );
        seasonPreview = {
          seasonNumber: res.data.latestSeason.seasonNumber,
          episodeCount: res.data.latestSeason.episodeCount,
          premiereDate: derived.premiereDate,
          finaleDate: derived.finaleDate,
          dateConfidence: derived.dateConfidence,
          partSummary: derived.partSummary,
          status: derived.status,
        };
      }

      const preview: TitlePreview = {
        tmdbId: res.data.tmdbId,
        mediaType: 'series',
        name: res.data.name,
        releaseYear: res.data.releaseYear,
        releaseDate: res.data.releaseDate,
        overviewShort: res.data.overviewShort,
        genres: res.data.genres,
        voteAverage: res.data.voteAverage,
        voteCount: res.data.voteCount,
        season: seasonPreview,
        providers: res.data.providers,
      };
      return c.json({ preview });
    }

    const res = await tmdb.fetchMovie(tmdbId, knownProviders);
    if (res.status === 'ok_empty') {
      return c.json(apiError('Movie not found on TMDB', 'NOT_FOUND'), 404);
    }
    if (res.status !== 'ok') {
      return c.json(apiError(res.error, 'UPSTREAM_ERROR'), 502);
    }

    const preview: TitlePreview = {
      tmdbId: res.data.tmdbId,
      mediaType: 'movie',
      name: res.data.name,
      releaseYear: res.data.releaseYear,
      releaseDate: res.data.releaseDate,
      overviewShort: res.data.overviewShort,
      genres: res.data.genres,
      voteAverage: res.data.voteAverage,
      voteCount: res.data.voteCount,
      season: null,
      providers: res.data.providers,
    };
    return c.json({ preview });
  });

  // POST /api/watchlist
  app.post('/api/watchlist', async (c) => {
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json(apiError('Invalid JSON body', 'VALIDATION_ERROR'), 400);
    }

    const tmdbId = Number(body.tmdb_id);
    const mediaType = body.media_type;
    const notes = typeof body.notes === 'string' ? body.notes.trim() || null : null;

    if (
      !Number.isInteger(tmdbId) ||
      tmdbId <= 0 ||
      (mediaType !== 'series' && mediaType !== 'movie')
    ) {
      return c.json(
        apiError('tmdb_id (positive integer) and media_type (series|movie) are required', 'VALIDATION_ERROR'),
        400,
      );
    }

    const repo = getRepo(c);
    const user = getCurrentUser(c);
    const knownProviders = await repo.listProviders();
    const tmdb = getTmdb(c.env);
    const now = getNow();
    const nowIso = now.toISOString();
    const todayNy = getTodayNewYork(now);

    let titleId: string;
    let seasonId: string | null = null;

    if (mediaType === 'series') {
      const res = await tmdb.fetchSeriesWithLatestSeason(tmdbId, todayNy, knownProviders);
      if (res.status === 'ok_empty') {
        return c.json(apiError('Series not found on TMDB', 'NOT_FOUND'), 404);
      }
      if (res.status !== 'ok') {
        return c.json(apiError(res.error, 'UPSTREAM_ERROR'), 502);
      }
      const saved = await hydrateAndSaveSeries(repo, res.data, now, todayNy);
      titleId = saved.titleId;
      seasonId = saved.seasonId;
    } else {
      const res = await tmdb.fetchMovie(tmdbId, knownProviders);
      if (res.status === 'ok_empty') {
        return c.json(apiError('Movie not found on TMDB', 'NOT_FOUND'), 404);
      }
      if (res.status !== 'ok') {
        return c.json(apiError(res.error, 'UPSTREAM_ERROR'), 502);
      }
      const saved = await hydrateAndSaveMovie(repo, res.data, now, todayNy);
      titleId = saved.titleId;
    }

    const [preferredProviderIds, availability] = await Promise.all([
      repo.listPreferredProviderIds(user.id),
      repo.listAvailabilityForTarget(titleId, seasonId),
    ]);
    const providerOverrideId = selectPreferredProviderId(availability, preferredProviderIds);

    const result = await repo.addOrReactivateWatchlistItem(user.id, {
      titleId,
      seasonId,
      notes,
      providerOverrideId,
      nowIso,
    });

    if (result.status === 'conflict') {
      const message =
        result.item.state === 'completed'
          ? 'Title is already in your watched list'
          : 'Title is already on your watchlist';
      return c.json(apiError(message, 'CONFLICT'), 409);
    }

    return c.json({ item: result.item }, result.status === 'created' ? 201 : 200);
  });

  // PUT /api/watchlist/order
  app.put('/api/watchlist/order', async (c) => {
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json(apiError('Invalid JSON body', 'VALIDATION_ERROR'), 400);
    }

    if (
      !Array.isArray(body.item_ids) ||
      body.item_ids.some((id) => typeof id !== 'string' || id.trim() === '')
    ) {
      return c.json(
        apiError('item_ids must be an array of non-empty watchlist item IDs', 'VALIDATION_ERROR'),
        400,
      );
    }

    const itemIds = body.item_ids.map((id) => (id as string).trim());
    const repo = getRepo(c);
    const user = getCurrentUser(c);
    const missingId = await repo.findMissingWatchlistItemId(user.id, itemIds);
    if (missingId !== null) {
      return c.json(
        apiError(`Unknown watchlist item ID: ${missingId}`, 'VALIDATION_ERROR'),
        400,
      );
    }

    const savedIds = await repo.saveWatchlistOrder(user.id, itemIds, getNow().toISOString());

    return c.json({
      item_ids: savedIds,
    });
  });

  // GET /api/watchlist/preferences
  app.get('/api/watchlist/preferences', async (c) => {
    const repo = getRepo(c);
    const user = getCurrentUser(c);
    const preferences = await repo.getWatchlistViewPreferences(user.id);
    return c.json({ preferences });
  });

  // PUT /api/watchlist/preferences
  app.put('/api/watchlist/preferences', async (c) => {
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json(apiError('Invalid JSON body', 'VALIDATION_ERROR'), 400);
    }

    const repo = getRepo(c);
    const user = getCurrentUser(c);
    const current = await repo.getWatchlistViewPreferences(user.id);

    let groupBy = current.groupBy;
    if (body.groupBy !== undefined) {
      if (
        typeof body.groupBy !== 'string' ||
        !VALID_GROUP_BY_OPTIONS.has(body.groupBy as GroupByOption)
      ) {
        return c.json(apiError('Invalid groupBy preference', 'VALIDATION_ERROR'), 400);
      }
      groupBy = body.groupBy as GroupByOption;
    }

    let sort = current.sort;
    if (body.sort !== undefined) {
      if (typeof body.sort !== 'string' || !VALID_SORT_OPTIONS.has(body.sort as SortOption)) {
        return c.json(apiError('Invalid sort preference', 'VALIDATION_ERROR'), 400);
      }
      sort = body.sort as SortOption;
    }

    let providerFilter = current.providerFilter;
    if (body.providerFilter !== undefined) {
      if (typeof body.providerFilter !== 'string') {
        return c.json(
          apiError('providerFilter must be a string', 'VALIDATION_ERROR'),
          400,
        );
      }
      providerFilter = body.providerFilter;
    }

    let includeAddons = current.includeAddons;
    if (body.includeAddons !== undefined) {
      if (typeof body.includeAddons !== 'boolean') {
        return c.json(
          apiError('includeAddons must be a boolean', 'VALIDATION_ERROR'),
          400,
        );
      }
      includeAddons = body.includeAddons;
    }

    const preferences = await repo.saveWatchlistViewPreferences(
      user.id,
      { groupBy, sort, providerFilter, includeAddons },
      getNow().toISOString(),
    );

    return c.json({ preferences });
  });

  // POST /api/watchlist/share (idempotent by default; pass { rotate: true } to regenerate token)
  app.post('/api/watchlist/share', async (c) => {
    let rotate = false;
    const rawBody = await c.req.text();
    if (rawBody.trim().length > 0) {
      try {
        const body = JSON.parse(rawBody) as Record<string, unknown>;
        rotate = body.rotate === true;
      } catch {
        return c.json(apiError('Invalid JSON body', 'VALIDATION_ERROR'), 400);
      }
    }

    const repo = getRepo(c);
    const user = getCurrentUser(c);
    const share = rotate
      ? await repo.rotateWatchlistShare(user.id, generateShareToken(), getNow().toISOString())
      : await repo.getOrCreateWatchlistShare(user.id, generateShareToken(), getNow().toISOString());
    return c.json(share);
  });

  // DELETE /api/watchlist/share
  app.delete('/api/watchlist/share', async (c) => {
    const repo = getRepo(c);
    const user = getCurrentUser(c);
    await repo.deleteWatchlistShare(user.id);
    return c.body(null, 204);
  });

  // PATCH /api/watchlist/:id
  app.patch('/api/watchlist/:id', async (c) => {
    const id = c.req.param('id');
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json(apiError('Invalid JSON body', 'VALIDATION_ERROR'), 400);
    }

    let state: WatchlistState | undefined;
    if (body.state !== undefined) {
      if (typeof body.state !== 'string' || !VALID_WATCHLIST_STATES.has(body.state as WatchlistState)) {
        return c.json(apiError('Invalid watchlist state', 'VALIDATION_ERROR'), 400);
      }
      state = body.state as WatchlistState;
    }

    let userRating: number | null | undefined;
    if (body.user_rating !== undefined) {
      if (body.user_rating === null) {
        userRating = null;
      } else if (
        typeof body.user_rating === 'number' &&
        Number.isFinite(body.user_rating) &&
        Number.isInteger(body.user_rating * 2) &&
        body.user_rating >= 0.5 &&
        body.user_rating <= 5
      ) {
        userRating = body.user_rating;
      } else {
        return c.json(
          apiError('user_rating must be between 0.5 and 5 in 0.5 increments, or null', 'VALIDATION_ERROR'),
          400,
        );
      }
    }

    let notes: string | null | undefined;
    if (body.notes !== undefined) {
      if (body.notes !== null && typeof body.notes !== 'string') {
        return c.json(apiError('notes must be a string or null', 'VALIDATION_ERROR'), 400);
      }
      notes = typeof body.notes === 'string' ? body.notes : null;
    }

    const repo = getRepo(c);
    const user = getCurrentUser(c);
    let providerOverrideId: string | null | undefined;
    if (body.provider_override_id !== undefined) {
      if (body.provider_override_id === null || body.provider_override_id === '') {
        providerOverrideId = null;
      } else if (typeof body.provider_override_id === 'string') {
        const provider = await repo.getProviderById(body.provider_override_id);
        if (!provider) {
          return c.json(apiError('Unknown provider_override_id', 'VALIDATION_ERROR'), 400);
        }
        providerOverrideId = provider.id;
      } else {
        return c.json(apiError('Invalid provider_override_id', 'VALIDATION_ERROR'), 400);
      }
    }

    const updated = await repo.updateWatchlistItem(user.id, id, {
      state,
      userRating,
      notes,
      providerOverrideId,
      nowIso: getNow().toISOString(),
    });
    if (!updated) {
      return c.json(apiError('Watchlist item not found', 'NOT_FOUND'), 404);
    }
    return c.json({ item: updated });
  });

  // DELETE /api/watchlist/:id
  app.delete('/api/watchlist/:id', async (c) => {
    const repo = getRepo(c);
    const user = getCurrentUser(c);
    const deleted = await repo.deleteWatchlistItem(user.id, c.req.param('id'));
    if (!deleted) {
      return c.json(apiError('Watchlist item not found', 'NOT_FOUND'), 404);
    }
    return c.body(null, 204);
  });

  // GET /api/inbox?status=pending
  app.get('/api/inbox', async (c) => {
    const statusRaw = c.req.query('status') ?? 'pending';
    if (!VALID_REVIEW_STATUSES.has(statusRaw as ReviewStatus)) {
      return c.json(apiError('Invalid inbox status parameter', 'VALIDATION_ERROR'), 400);
    }

    const repo = getRepo(c);
    const user = getCurrentUser(c);
    const rows = await repo.listInboxJoined(user.id, statusRaw as ReviewStatus);
    if (rows.length === 0) {
      return c.json({ items: [] });
    }

    const scoringCtx = await repo.getScoringContext(
      user.id,
      rows.map((r) => r.title.id),
    );

    const items: InboxItem[] = rows.map((row) => {
      const genres = parseGenresJson(row.title.genres_json);
      const score = computeDeterministicScore({
        genres,
        voteAverage: row.title.vote_average,
        voteCount: row.title.vote_count,
        positiveGenres: scoringCtx.positiveGenres,
        explicitAvoidGenres: scoringCtx.explicitAvoidGenres,
        dismissedGenreCounts: scoringCtx.dismissedGenreCounts,
        citingSource:
          scoringCtx.sourceTrustByTitleId.get(row.title.id) ??
          (row.source.enabled === 1
            ? { sourceName: row.source.name, trustWeight: row.source.trust_weight }
            : null),
      });

      return {
        id: row.mention.id,
        sourceId: row.source.id,
        sourceName: row.source.name,
        sourceType: row.source.source_type,
        trustWeight: row.source.trust_weight,
        itemUrl: row.mention.item_url,
        itemTitle: row.mention.item_title,
        shortAttribution: row.mention.short_attribution,
        publishedAt: row.mention.published_at,
        reviewStatus: row.mention.review_status,
        title: {
          id: row.title.id,
          tmdbId: row.title.tmdb_id,
          mediaType: row.title.media_type,
          name: row.title.name,
          releaseYear: row.title.release_year,
          genres,
        },
        season: row.season
          ? {
              seasonNumber: row.season.season_number,
              finaleDate: row.season.finale_date,
              dateConfidence: row.season.date_confidence,
              partSummary: row.season.part_summary,
              status: row.season.status,
            }
          : null,
        availability: row.availability
          .filter((a) => a.sync_status !== 'removed')
          .map((a) => ({
            providerId: a.provider_id,
            providerName: a.provider_name,
            monetizationType: a.monetization_type,
            availabilityScope: a.availability_scope,
          })),
        score,
      };
    });

    return c.json({ items });
  });

  // POST /api/inbox/:id/decision
  app.post('/api/inbox/:id/decision', async (c) => {
    const id = c.req.param('id');
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json(apiError('Invalid JSON body', 'VALIDATION_ERROR'), 400);
    }

    const decision = body.decision;
    if (decision !== 'approved' && decision !== 'dismissed') {
      return c.json(
        apiError("decision must be 'approved' or 'dismissed'", 'VALIDATION_ERROR'),
        400,
      );
    }

    const repo = getRepo(c);
    const user = getCurrentUser(c);
    const nowIso = getNow().toISOString();
    const updated = await repo.setUserMentionDecision(user.id, id, decision, nowIso);
    if (!updated) {
      return c.json(apiError('Inbox mention not found', 'NOT_FOUND'), 404);
    }

    if (decision === 'approved') {
      const seasonId =
        updated.season_id ??
        (await repo.getLatestSeasonForTitle(updated.title_id))?.id ??
        null;
      const [preferredProviderIds, availability] = await Promise.all([
        repo.listPreferredProviderIds(user.id),
        repo.listAvailabilityForTarget(updated.title_id, seasonId),
      ]);
      const providerOverrideId = selectPreferredProviderId(availability, preferredProviderIds);
      await repo.addOrReactivateWatchlistItem(user.id, {
        titleId: updated.title_id,
        seasonId,
        notes: null,
        providerOverrideId,
        nowIso,
      });
    }

    return c.json({ mention: updated });
  });

  // GET /api/sources (user's subscriptions over shared ingestion sources)
  app.get('/api/sources', async (c) => {
    const repo = getRepo(c);
    const user = getCurrentUser(c);
    const sources = await repo.listUserSources(user.id);
    return c.json({ sources });
  });

  // POST /api/sources
  app.post('/api/sources', async (c) => {
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json(apiError('Invalid JSON body', 'VALIDATION_ERROR'), 400);
    }

    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const feedUrl = typeof body.feed_url === 'string' ? body.feed_url.trim() : '';
    const sourceType = body.source_type;
    const trustWeight =
      body.trust_weight === undefined ? 10 : Number(body.trust_weight);

    if (!name || !feedUrl) {
      return c.json(apiError('name and feed_url are required', 'VALIDATION_ERROR'), 400);
    }
    if (typeof sourceType !== 'string' || !VALID_SOURCE_TYPES.has(sourceType as SourceType)) {
      return c.json(apiError('Invalid source_type', 'VALIDATION_ERROR'), 400);
    }
    if (!Number.isInteger(trustWeight) || trustWeight < 0 || trustWeight > 20) {
      return c.json(apiError('trust_weight must be an integer 0..20', 'VALIDATION_ERROR'), 400);
    }

    const rss = getRss();
    const urlCheck = rss.validateFeedUrl(feedUrl);
    if (!urlCheck.ok) {
      return c.json(apiError(urlCheck.error, 'VALIDATION_ERROR'), 400);
    }

    const repo = getRepo(c);
    const user = getCurrentUser(c);
    const count = await repo.countUserSources(user.id);
    if (count >= MAX_SOURCES_PER_USER) {
      return c.json(
        apiError(`You can follow at most ${MAX_SOURCES_PER_USER} sources`, 'VALIDATION_ERROR'),
        400,
      );
    }

    const res = await repo.subscribeUserToSource(user.id, {
      name,
      feedUrl: urlCheck.url.toString(),
      sourceType: sourceType as SourceType,
      trustWeight,
      nowIso: getNow().toISOString(),
    });
    if (res.status === 'conflict') {
      return c.json(apiError('A source with this feed_url already exists', 'CONFLICT'), 409);
    }
    return c.json({ source: res.source }, 201);
  });

  // PATCH /api/sources/:id
  app.patch('/api/sources/:id', async (c) => {
    const id = c.req.param('id');
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json(apiError('Invalid JSON body', 'VALIDATION_ERROR'), 400);
    }

    let name: string | undefined;
    if (body.name !== undefined) {
      if (typeof body.name !== 'string' || !body.name.trim()) {
        return c.json(apiError('name must be a non-empty string', 'VALIDATION_ERROR'), 400);
      }
      name = body.name.trim();
    }

    let trustWeight: number | undefined;
    if (body.trust_weight !== undefined) {
      const n = Number(body.trust_weight);
      if (!Number.isInteger(n) || n < 0 || n > 20) {
        return c.json(apiError('trust_weight must be an integer 0..20', 'VALIDATION_ERROR'), 400);
      }
      trustWeight = n;
    }

    let enabled: boolean | undefined;
    if (body.enabled !== undefined) {
      if (typeof body.enabled !== 'boolean') {
        return c.json(apiError('enabled must be a boolean', 'VALIDATION_ERROR'), 400);
      }
      enabled = body.enabled;
    }

    const repo = getRepo(c);
    const user = getCurrentUser(c);
    const source = await repo.updateUserSource(user.id, id, { name, trustWeight, enabled });
    if (!source) {
      return c.json(apiError('Source not found', 'NOT_FOUND'), 404);
    }
    return c.json({ source });
  });

  // DELETE /api/sources/:id
  app.delete('/api/sources/:id', async (c) => {
    const repo = getRepo(c);
    const user = getCurrentUser(c);
    const deleted = await repo.unsubscribeUserFromSource(user.id, c.req.param('id'));
    if (!deleted) {
      return c.json(apiError('Source not found', 'NOT_FOUND'), 404);
    }
    return c.body(null, 204);
  });

  // GET /api/preferences
  app.get('/api/preferences', async (c) => {
    const repo = getRepo(c);
    const user = getCurrentUser(c);
    const [prefs, seedTitleMap] = await Promise.all([
      repo.listPreferences(user.id),
      repo.listSeedPreferenceTitles(user.id),
    ]);

    const seedTitles: Array<{
      id: string;
      titleId: string;
      name: string;
      mediaType: MediaType;
      genres: string[];
    }> = [];
    const genreLikes: Array<{ id: string; value: string }> = [];
    const genreAvoids: Array<{ id: string; value: string }> = [];

    for (const p of prefs) {
      if (p.pref_type === 'seed_title') {
        const title = seedTitleMap.get(p.value);
        if (title) {
          seedTitles.push({
            id: p.id,
            titleId: title.id,
            name: title.name,
            mediaType: title.media_type,
            genres: parseGenresJson(title.genres_json),
          });
        }
      } else if (p.pref_type === 'genre_like') {
        genreLikes.push({ id: p.id, value: p.value });
      } else if (p.pref_type === 'genre_avoid') {
        genreAvoids.push({ id: p.id, value: p.value });
      }
    }

    return c.json({
      seedTitles,
      genreLikes,
      genreAvoids,
      canonicalGenres: [...TMDB_GENRES],
    });
  });

  // POST /api/preferences
  app.post('/api/preferences', async (c) => {
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json(apiError('Invalid JSON body', 'VALIDATION_ERROR'), 400);
    }

    const prefType = body.pref_type as PrefType | undefined;
    if (prefType !== 'seed_title' && prefType !== 'genre_like' && prefType !== 'genre_avoid') {
      return c.json(apiError('Invalid pref_type', 'VALIDATION_ERROR'), 400);
    }

    const repo = getRepo(c);
    const user = getCurrentUser(c);
    const now = getNow();
    const nowIso = now.toISOString();

    if (prefType === 'genre_like' || prefType === 'genre_avoid') {
      const value = typeof body.value === 'string' ? body.value.trim() : '';
      if (!CANONICAL_GENRE_SET.has(value)) {
        return c.json(
          apiError('Genre must be one of the canonical TMDB genres', 'VALIDATION_ERROR'),
          400,
        );
      }
      const pref = await repo.addPreference(user.id, prefType, value, nowIso);
      return c.json({ preference: pref }, 201);
    }

    // prefType === 'seed_title': hydrate/upsert into titles so GET /api/watchlist stays pure-DB
    const tmdbId = Number(body.tmdb_id);
    const mediaType = body.media_type;
    if (
      !Number.isInteger(tmdbId) ||
      tmdbId <= 0 ||
      (mediaType !== 'series' && mediaType !== 'movie')
    ) {
      return c.json(
        apiError('seed_title requires tmdb_id and media_type (series|movie)', 'VALIDATION_ERROR'),
        400,
      );
    }

    let existingTitle = await repo.getTitleByTmdb(mediaType, tmdbId);
    if (!existingTitle) {
      const knownProviders = await repo.listProviders();
      const tmdb = getTmdb(c.env);
      const todayNy = getTodayNewYork(now);

      if (mediaType === 'series') {
        const res = await tmdb.fetchSeriesWithLatestSeason(tmdbId, todayNy, knownProviders);
        if (res.status !== 'ok') {
          return c.json(
            apiError(
              res.status === 'ok_empty' ? 'Series not found on TMDB' : res.error,
              res.status === 'ok_empty' ? 'NOT_FOUND' : 'UPSTREAM_ERROR',
            ),
            res.status === 'ok_empty' ? 404 : 502,
          );
        }
        const saved = await hydrateAndSaveSeries(repo, res.data, now, todayNy);
        existingTitle = await repo.getTitleById(saved.titleId);
      } else {
        const res = await tmdb.fetchMovie(tmdbId, knownProviders);
        if (res.status !== 'ok') {
          return c.json(
            apiError(
              res.status === 'ok_empty' ? 'Movie not found on TMDB' : res.error,
              res.status === 'ok_empty' ? 'NOT_FOUND' : 'UPSTREAM_ERROR',
            ),
            res.status === 'ok_empty' ? 404 : 502,
          );
        }
        const saved = await hydrateAndSaveMovie(repo, res.data, now, todayNy);
        existingTitle = await repo.getTitleById(saved.titleId);
      }
    }

    if (!existingTitle) {
      return c.json(apiError('Failed to persist seed title', 'INTERNAL_ERROR'), 500);
    }

    const pref = await repo.addPreference(user.id, 'seed_title', existingTitle.id, nowIso);
    return c.json({ preference: pref, title: existingTitle }, 201);
  });

  // DELETE /api/preferences/:id
  app.delete('/api/preferences/:id', async (c) => {
    const repo = getRepo(c);
    const user = getCurrentUser(c);
    const deleted = await repo.deletePreference(user.id, c.req.param('id'));
    if (!deleted) {
      return c.json(apiError('Preference not found', 'NOT_FOUND'), 404);
    }
    return c.body(null, 204);
  });

  // POST /api/admin/refresh (admin-only global TMDB + RSS refresh)
  app.post('/api/admin/refresh', async (c) => {
    const user = getCurrentUser(c);
    if (user.role !== 'admin') {
      return c.json(apiError('Admin access required', 'FORBIDDEN'), 403);
    }
    const repo = getRepo(c);
    const stats = await runScheduledRefresh(repo, getRss(), getTmdb(c.env), getNow());
    return c.json(stats);
  });

  return app;
}

import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { Context, MiddlewareHandler } from 'hono';
import { ApiErrorEnvelope, AuthUser, UserRecord } from '../domain/types';
import { Repository } from '../db/repository';
import { Env } from '../worker-env';
import { deriveDefaultDisplayName, hashSessionToken, normalizeEmail } from './password';

export const SESSION_COOKIE_NAME = 'curtaincall_session';
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days
export const DEFAULT_OWNER_EMAIL = 'owner@example.com';

export interface JwtClaims {
  email: string;
  sub?: string;
}

export type JwtVerifier = (
  token: string,
  teamDomain: string,
  audience: string,
) => Promise<JwtClaims | null>;

export interface AuthContextVariables {
  db: D1Database;
  user: AuthUser;
  sessionId: string | null;
}

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function getJwks(teamDomain: string) {
  const normalized = teamDomain.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  let jwks = jwksCache.get(normalized);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`https://${normalized}/cdn-cgi/access/certs`));
    jwksCache.set(normalized, jwks);
  }
  return { jwks, issuer: `https://${normalized}` };
}

export const defaultJwtVerifier: JwtVerifier = async (token, teamDomain, audience) => {
  const { jwks, issuer } = getJwks(teamDomain);
  try {
    const { payload } = await jwtVerify(token, jwks, {
      algorithms: ['RS256'],
      issuer,
      audience,
    });
    const email = typeof payload.email === 'string' ? normalizeEmail(payload.email) : '';
    if (!email) return null;
    return {
      email,
      sub: typeof payload.sub === 'string' ? payload.sub : undefined,
    };
  } catch {
    return null;
  }
};

export function toAuthUser(record: UserRecord): AuthUser {
  return {
    id: record.id,
    email: record.email,
    displayName: record.display_name,
    role: record.role,
    hasPassword: record.password_hash !== null && record.password_hash.length > 0,
    createdAt: record.created_at,
  };
}

export function isLocalhostRequest(reqUrl: string): boolean {
  try {
    const parsed = new URL(reqUrl);
    return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

export function isSecureRequest(reqUrl: string): boolean {
  try {
    return new URL(reqUrl).protocol === 'https:';
  } catch {
    return true;
  }
}

export function parseCookieValue(
  cookieHeader: string | undefined,
  cookieName: string,
): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    if (name === cookieName) {
      const value = part.slice(idx + 1).trim();
      return value.length > 0 ? value : null;
    }
  }
  return null;
}

export function parseSessionCookie(cookieHeader: string | undefined): string | null {
  return parseCookieValue(cookieHeader, SESSION_COOKIE_NAME);
}

export function buildSessionCookie(
  rawToken: string,
  reqUrl: string,
  maxAgeSeconds = SESSION_TTL_SECONDS,
): string {
  const attrs = [
    `${SESSION_COOKIE_NAME}=${rawToken}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isSecureRequest(reqUrl)) {
    attrs.push('Secure');
  }
  return attrs.join('; ');
}

export function buildClearSessionCookie(reqUrl: string): string {
  const attrs = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (isSecureRequest(reqUrl)) {
    attrs.push('Secure');
  }
  return attrs.join('; ');
}

function unauthorized(message: string): ApiErrorEnvelope {
  return { error: message, code: 'UNAUTHORIZED' };
}

/**
 * Enforces Origin + Content-Type: application/json CSRF checks on mutating /api/* requests.
 */
export function createCsrfMiddleware(): MiddlewareHandler<{
  Bindings: Env;
  Variables: AuthContextVariables;
}> {
  return async (c, next) => {
    const method = c.req.method.toUpperCase();
    const url = c.req.url;

    if (method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE') {
      const origin = c.req.header('Origin');
      if (origin) {
        let reqOrigin: string;
        try {
          reqOrigin = new URL(url).origin;
        } catch {
          return c.json(unauthorized('Invalid request origin'), 401);
        }
        if (origin !== reqOrigin) {
          return c.json(
            { error: 'Cross-origin mutation rejected', code: 'FORBIDDEN' } satisfies ApiErrorEnvelope,
            403,
          );
        }
      }

      if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
        const contentLen = c.req.header('Content-Length');
        const hasBody = contentLen !== undefined && contentLen !== '0';
        const contentType = c.req.header('Content-Type') ?? '';
        if (hasBody && !contentType.toLowerCase().includes('application/json')) {
          return c.json(
            {
              error: 'Mutating requests with a body must use Content-Type: application/json',
              code: 'VALIDATION_ERROR',
            } satisfies ApiErrorEnvelope,
            415,
          );
        }
      }
    }

    await next();
    return undefined;
  };
}

export interface ResolvedAuth {
  user: AuthUser;
  sessionId: string | null;
}

/**
 * Resolves the authenticated user from:
 * 1. HttpOnly session cookie (`curtaincall_session`)
 * 2. Optional Cloudflare Access RS256 JWT assertion (for seamless owner transition)
 * 3. Local-only dev bypass (strictly localhost / 127.0.0.1 when ALLOW_LOCAL_DEV_AUTH === 'true')
 */
export async function resolveRequestUser(
  c: Context<{ Bindings: Env; Variables: AuthContextVariables }>,
  repo: Repository,
  options: {
    verifier: JwtVerifier;
    nowIso: string;
  },
): Promise<ResolvedAuth | null> {
  // 1. Session cookie (primary multi-user auth mechanism)
  const rawToken = parseSessionCookie(c.req.header('Cookie'));
  if (rawToken) {
    const tokenHash = await hashSessionToken(rawToken);
    const sessionUser = await repo.getSessionWithUser(tokenHash, options.nowIso);
    if (sessionUser) {
      return {
        user: toAuthUser(sessionUser.user),
        sessionId: sessionUser.session.id,
      };
    }
  }

  // 2. Optional Cloudflare Access JWT fallback (when configured and header present)
  const teamDomain = c.env.CF_ACCESS_TEAM_DOMAIN?.trim();
  const aud = c.env.CF_ACCESS_AUD?.trim();
  const jwt = c.req.header('Cf-Access-Jwt-Assertion')?.trim();
  if (teamDomain && aud && jwt) {
    const claims = await options.verifier(jwt, teamDomain, aud);
    if (claims) {
      const ownerEmail = normalizeEmail(c.env.OWNER_EMAIL ?? DEFAULT_OWNER_EMAIL);
      let userRecord = await repo.getUserByEmail(claims.email);
      const isAllowedAdmin =
        claims.email === ownerEmail || (userRecord !== null && userRecord.role === 'admin');
      if (isAllowedAdmin) {
        if (!userRecord) {
          userRecord = await repo.createUser({
            email: claims.email,
            displayName: deriveDefaultDisplayName(claims.email),
            passwordHash: null,
            role: 'admin',
            nowIso: options.nowIso,
          });
          await repo.seedDefaultSourcesForUser(userRecord.id, options.nowIso);
        }
        return {
          user: toAuthUser(userRecord),
          sessionId: null,
        };
      }
    }
  }

  // 3. Local-only dev bypass (strictly localhost / 127.0.0.1)
  if (c.env.ALLOW_LOCAL_DEV_AUTH === 'true' && isLocalhostRequest(c.req.url)) {
    const ownerEmail = normalizeEmail(c.env.OWNER_EMAIL ?? DEFAULT_OWNER_EMAIL);
    const devEmailHeader = c.req.header('X-Dev-User-Email');
    const targetEmail = devEmailHeader ? normalizeEmail(devEmailHeader) : ownerEmail;
    let userRecord = await repo.getUserByEmail(targetEmail);
    if (!userRecord) {
      userRecord = await repo.createUser({
        email: targetEmail,
        displayName: deriveDefaultDisplayName(targetEmail),
        passwordHash: null,
        role: targetEmail === ownerEmail ? 'admin' : 'member',
        nowIso: options.nowIso,
      });
      await repo.seedDefaultSourcesForUser(userRecord.id, options.nowIso);
    }
    return {
      user: toAuthUser(userRecord),
      sessionId: null,
    };
  }

  return null;
}

/**
 * Enforces authentication on protected /api/* routes.
 */
export function createAuthMiddleware(options: {
  verifier?: JwtVerifier;
  now?: () => Date;
} = {}): MiddlewareHandler<{ Bindings: Env; Variables: AuthContextVariables }> {
  const verifier = options.verifier ?? defaultJwtVerifier;
  const getNow = options.now ?? (() => new Date());

  return async (c, next) => {
    const repo = new Repository(c.get('db'));
    const resolved = await resolveRequestUser(c, repo, {
      verifier,
      nowIso: getNow().toISOString(),
    });
    if (!resolved) {
      return c.json(unauthorized('Authentication required'), 401);
    }
    c.set('user', resolved.user);
    c.set('sessionId', resolved.sessionId);
    await next();
    return undefined;
  };
}

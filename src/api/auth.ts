import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { MiddlewareHandler } from 'hono';
import { ApiErrorEnvelope } from '../domain/types';
import { Env } from '../worker-env';

export type JwtVerifier = (
  token: string,
  teamDomain: string,
  audience: string,
) => Promise<boolean>;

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
    await jwtVerify(token, jwks, {
      algorithms: ['RS256'],
      issuer,
      audience,
    });
    return true;
  } catch {
    return false;
  }
};

function isLocalhostRequest(reqUrl: string): boolean {
  try {
    const parsed = new URL(reqUrl);
    return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

function unauthorized(message: string): ApiErrorEnvelope {
  return { error: message, code: 'UNAUTHORIZED' };
}

/**
 * Enforces Cloudflare Access RS256 JWT verification on all /api/* routes.
 * Fails closed when CF_ACCESS_TEAM_DOMAIN or CF_ACCESS_AUD is missing,
 * unless ALLOW_LOCAL_DEV_AUTH === 'true' on localhost / 127.0.0.1.
 * Also enforces Origin + Content-Type: application/json CSRF checks on mutating requests.
 */
export function createAuthMiddleware(
  verifier: JwtVerifier = defaultJwtVerifier,
): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    const method = c.req.method.toUpperCase();
    const url = c.req.url;

    // CSRF protection on mutating requests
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
            { error: 'Cross-origin mutation rejected', code: 'UNAUTHORIZED' } satisfies ApiErrorEnvelope,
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

    // Local-only dev bypass (strictly localhost / 127.0.0.1)
    if (c.env.ALLOW_LOCAL_DEV_AUTH === 'true' && isLocalhostRequest(url)) {
      await next();
      return undefined;
    }

    const teamDomain = c.env.CF_ACCESS_TEAM_DOMAIN?.trim();
    const aud = c.env.CF_ACCESS_AUD?.trim();
    if (!teamDomain || !aud) {
      return c.json(unauthorized('Authentication is not configured'), 401);
    }

    const jwt = c.req.header('Cf-Access-Jwt-Assertion')?.trim();
    if (!jwt) {
      return c.json(unauthorized('Missing Cloudflare Access JWT assertion'), 401);
    }

    const valid = await verifier(jwt, teamDomain, aud);
    if (!valid) {
      return c.json(unauthorized('Invalid or expired Cloudflare Access JWT'), 401);
    }

    await next();
    return undefined;
  };
}

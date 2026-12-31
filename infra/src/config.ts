import * as pulumi from '@pulumi/pulumi';

export interface InfraConfig {
  accountId: string;
  ownerEmail: string;
  d1DatabaseName: string;
  d1PrimaryLocationHint: string;
  zoneName: string;
  sharedZoneId: string;
  oneTimePinIdpId: string;
  accessHostnames: string[];
  alwaysUseHttps: 'on' | 'off';
  minTlsVersion: '1.0' | '1.1' | '1.2' | '1.3';
}

/**
 * Owner-only Access login path protected by Cloudflare Zero Trust Access (One-time PIN)
 * so the site owner can sign in from any browser/phone and set or recover their password
 * without requiring local CLI access, while all other paths remain open for public sign-up.
 */
export const OWNER_ACCESS_LOGIN_PATHS = ['/api/auth/access-login'] as const;

/**
 * Public share paths bypassed by Cloudflare Zero Trust Access so anyone with an
 * unguessable share link can view the shared watchlist and load static bundles.
 */
export const PUBLIC_SHARE_PATHS = [
  '/share/*',
  '/api/shared/watchlist/*',
  '/assets/*',
] as const;

/**
 * Public PWA manifest, service worker, and icon paths bypassed by Access so
 * browsers and OS home-screen installers can fetch them without an interactive
 * Zero Trust session. Keep in sync with `public/` and Vite's `sw.js` output.
 */
export const PWA_PUBLIC_PATHS = [
  '/site.webmanifest',
  '/sw.js',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
  '/apple-touch-icon.png',
  '/favicon.ico',
  '/favicon.svg',
  '/favicon-16x16.png',
  '/favicon-32x32.png',
] as const;

export function loadConfig(): InfraConfig {
  const cfg = new pulumi.Config();

  const alwaysUseHttps = cfg.get('alwaysUseHttps') ?? 'on';
  if (alwaysUseHttps !== 'on' && alwaysUseHttps !== 'off') {
    throw new Error(`Invalid alwaysUseHttps value: ${alwaysUseHttps}`);
  }

  const minTlsVersion = cfg.get('minTlsVersion') ?? '1.2';
  if (
    minTlsVersion !== '1.0' &&
    minTlsVersion !== '1.1' &&
    minTlsVersion !== '1.2' &&
    minTlsVersion !== '1.3'
  ) {
    throw new Error(`Invalid minTlsVersion value: ${minTlsVersion}`);
  }

  const accessHostnames = cfg.requireObject<string[]>('accessHostnames');
  if (accessHostnames.length === 0) {
    throw new Error('accessHostnames must contain at least one hostname');
  }

  return {
    accountId: cfg.require('accountId'),
    ownerEmail: cfg.require('ownerEmail'),
    d1DatabaseName: cfg.require('d1DatabaseName'),
    d1PrimaryLocationHint: cfg.get('d1PrimaryLocationHint') ?? 'enam',
    zoneName: cfg.require('zoneName'),
    sharedZoneId: cfg.require('sharedZoneId'),
    oneTimePinIdpId: cfg.require('oneTimePinIdpId'),
    accessHostnames,
    alwaysUseHttps,
    minTlsVersion,
  };
}

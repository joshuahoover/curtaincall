import * as cloudflare from '@pulumi/cloudflare';
import * as pulumi from '@pulumi/pulumi';
import {
  InfraConfig,
  OWNER_ACCESS_LOGIN_PATHS,
  PUBLIC_SHARE_PATHS,
  PWA_PUBLIC_PATHS,
} from './config';

export interface AccessResources {
  allowOwnerPolicy: cloudflare.ZeroTrustAccessPolicy;
  bypassPublicSharePolicy: cloudflare.ZeroTrustAccessPolicy;
  bypassPwaAssetsPolicy: cloudflare.ZeroTrustAccessPolicy;
  mainApp: cloudflare.ZeroTrustAccessApplication;
  publicShareApp: cloudflare.ZeroTrustAccessApplication;
  pwaPublicAssetsApp: cloudflare.ZeroTrustAccessApplication;
}

function buildPublicDestinations(
  hostnames: readonly string[],
  paths: readonly string[] = [''],
): cloudflare.types.input.ZeroTrustAccessApplicationDestination[] {
  const destinations: cloudflare.types.input.ZeroTrustAccessApplicationDestination[] = [];
  for (const hostname of hostnames) {
    for (const path of paths) {
      destinations.push({
        type: 'public',
        uri: `${hostname}${path}`,
      });
    }
  }
  return destinations;
}

/**
 * Manages CurtainCall's Cloudflare Zero Trust Access policies and self-hosted
 * applications across all production hostnames (`curtaincall.joshuahoover.com`,
 * `curtaincall.jhoover.workers.dev`, `curtaincall.us`, `www.curtaincall.us`).
 *
 * CurtainCall uses app-level multi-user session authentication with public sign-up
 * on all normal routes. The protected `CurtainCall` Access application (`mainApp`,
 * preserving its existing `aud` and `protect: true`) is scoped strictly to
 * `/api/auth/access-login` with `allowOwnerPolicy` so the site owner can sign in
 * via One-time PIN from any device to claim or recover their admin account without
 * CLI access.
 */
export function createAccessResources(
  cfg: InfraConfig,
  oneTimePinIdpId: pulumi.Input<string>,
): AccessResources {
  const allowOwnerPolicy = new cloudflare.ZeroTrustAccessPolicy(
    'curtaincall-policy-allow-owner',
    {
      accountId: cfg.accountId,
      name: `Allow ${cfg.ownerEmail}`,
      decision: 'allow',
      includes: [
        {
          email: {
            email: cfg.ownerEmail,
          },
        },
      ],
    },
  );

  const bypassPublicSharePolicy = new cloudflare.ZeroTrustAccessPolicy(
    'curtaincall-policy-bypass-share',
    {
      accountId: cfg.accountId,
      name: 'Bypass for shared watchlist',
      decision: 'bypass',
      includes: [
        {
          everyone: {},
        },
      ],
    },
  );

  const bypassPwaAssetsPolicy = new cloudflare.ZeroTrustAccessPolicy(
    'curtaincall-policy-bypass-pwa',
    {
      accountId: cfg.accountId,
      name: 'Bypass for PWA static assets',
      decision: 'bypass',
      includes: [
        {
          everyone: {},
        },
      ],
    },
  );

  const primaryHostname = cfg.accessHostnames[0];

  const mainApp = new cloudflare.ZeroTrustAccessApplication(
    'curtaincall-access-app',
    {
      accountId: cfg.accountId,
      type: 'self_hosted',
      name: 'CurtainCall',
      domain: `${primaryHostname}${OWNER_ACCESS_LOGIN_PATHS[0]}`,
      destinations: buildPublicDestinations(
        cfg.accessHostnames,
        OWNER_ACCESS_LOGIN_PATHS,
      ),
      allowedIdps: [oneTimePinIdpId],
      appLauncherVisible: true,
      autoRedirectToIdentity: true,
      sessionDuration: '24h',
      enableBindingCookie: false,
      httpOnlyCookieAttribute: true,
      optionsPreflightBypass: false,
      policies: [
        {
          id: allowOwnerPolicy.id,
          precedence: 1,
        },
      ],
    },
    {
      protect: true,
    },
  );

  const publicShareApp = new cloudflare.ZeroTrustAccessApplication(
    'curtaincall-access-public-share',
    {
      accountId: cfg.accountId,
      type: 'self_hosted',
      name: 'CurtainCall Public Share',
      domain: `${primaryHostname}${PUBLIC_SHARE_PATHS[0]}`,
      destinations: buildPublicDestinations(
        cfg.accessHostnames,
        PUBLIC_SHARE_PATHS,
      ),
      appLauncherVisible: false,
      autoRedirectToIdentity: false,
      sessionDuration: '24h',
      enableBindingCookie: false,
      httpOnlyCookieAttribute: true,
      optionsPreflightBypass: false,
      policies: [
        {
          id: bypassPublicSharePolicy.id,
          precedence: 1,
        },
      ],
    },
  );

  const pwaPublicAssetsApp = new cloudflare.ZeroTrustAccessApplication(
    'curtaincall-access-pwa-assets',
    {
      accountId: cfg.accountId,
      type: 'self_hosted',
      name: 'CurtainCall PWA Public Assets',
      domain: `${primaryHostname}${PWA_PUBLIC_PATHS[0]}`,
      destinations: buildPublicDestinations(
        cfg.accessHostnames,
        PWA_PUBLIC_PATHS,
      ),
      appLauncherVisible: false,
      autoRedirectToIdentity: false,
      sessionDuration: '24h',
      enableBindingCookie: false,
      httpOnlyCookieAttribute: true,
      optionsPreflightBypass: false,
      policies: [
        {
          id: bypassPwaAssetsPolicy.id,
          precedence: 1,
        },
      ],
    },
  );

  return {
    allowOwnerPolicy,
    bypassPublicSharePolicy,
    bypassPwaAssetsPolicy,
    mainApp,
    publicShareApp,
    pwaPublicAssetsApp,
  };
}

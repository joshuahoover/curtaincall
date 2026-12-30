import * as cloudflare from '@pulumi/cloudflare';
import { createAccessResources } from './access';
import { loadConfig } from './config';
import { createD1Database } from './d1';
import { createZoneResources } from './zone';

const cfg = loadConfig();

// Read-only lookups for account-shared resources (referenced, not owned, so
// CurtainCall's stack lifecycle cannot affect other sites on this account).
const sharedZone = cloudflare.getZoneOutput({
  zoneId: cfg.sharedZoneId,
});

const zeroTrustOrg = cloudflare.getZeroTrustOrganizationOutput({
  accountId: cfg.accountId,
});

const oneTimePinIdp = cloudflare.getZeroTrustAccessIdentityProviderOutput({
  accountId: cfg.accountId,
  identityProviderId: cfg.oneTimePinIdpId,
});

// Project-owned Cloudflare infrastructure
const d1Database = createD1Database(cfg);
const { zone: curtaincallZone } = createZoneResources(cfg);
const access = createAccessResources(cfg, oneTimePinIdp.id);

// Stack outputs (useful for verifying parity with wrangler.toml [vars] & bindings)
export const d1DatabaseId = d1Database.id;
export const d1DatabaseName = d1Database.name;

export const curtaincallZoneId = curtaincallZone.id;
export const curtaincallZoneName = curtaincallZone.name;
export const curtaincallZoneNameServers = curtaincallZone.nameServers;

export const sharedZoneName = sharedZone.name;

export const accessTeamDomain = zeroTrustOrg.authDomain;
export const accessMainAppId = access.mainApp.id;
export const accessMainAppAud = access.mainApp.aud;
export const accessPublicShareAppId = access.publicShareApp.id;
export const accessPwaAssetsAppId = access.pwaPublicAssetsApp.id;

import * as cloudflare from '@pulumi/cloudflare';
import { InfraConfig } from './config';

export interface ZoneResources {
  zone: cloudflare.Zone;
  settings: Record<string, cloudflare.ZoneSetting>;
}

/**
 * Manages the dedicated `curtaincall.us` Cloudflare zone and its explicit
 * security/performance settings.
 *
 * Note:
 * - Domain registration/renewal at Cloudflare Registrar cannot be provisioned
 *   through IaC and remains managed in the Cloudflare Registrar dashboard.
 * - The proxied `100::` AAAA DNS records for `curtaincall.us` and
 *   `www.curtaincall.us` are read-only and owned automatically by the Worker
 *   `custom_domain = true` routes in `wrangler.toml`.
 * - `tls_1_3` also controls 0-RTT; do not add a separate `0rtt` ZoneSetting.
 */
export function createZoneResources(cfg: InfraConfig): ZoneResources {
  const zone = new cloudflare.Zone(
    'curtaincall-zone',
    {
      account: {
        id: cfg.accountId,
      },
      name: cfg.zoneName,
      type: 'full',
    },
    {
      protect: true,
    },
  );

  const desiredSettings: Record<string, string> = {
    ssl: 'strict',
    always_use_https: cfg.alwaysUseHttps,
    min_tls_version: cfg.minTlsVersion,
    automatic_https_rewrites: 'on',
    tls_1_3: 'on',
    brotli: 'on',
    http3: 'on',
    ipv6: 'on',
    opportunistic_encryption: 'on',
    security_level: 'medium',
  };

  const settings: Record<string, cloudflare.ZoneSetting> = {};
  for (const [settingId, value] of Object.entries(desiredSettings)) {
    const resourceName = `curtaincall-zone-setting-${settingId.replace(/_/g, '-')}`;
    settings[settingId] = new cloudflare.ZoneSetting(resourceName, {
      zoneId: zone.id,
      settingId,
      value,
    });
  }

  return { zone, settings };
}

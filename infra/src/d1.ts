import * as cloudflare from '@pulumi/cloudflare';
import { InfraConfig } from './config';

/**
 * CurtainCall primary D1 database.
 *
 * Protected against accidental deletion and ignoring `primaryLocationHint`
 * drift on imported databases (location hint only applies at creation time).
 * Schema migrations remain managed by Wrangler (`migrations/*.sql`).
 */
export function createD1Database(cfg: InfraConfig): cloudflare.D1Database {
  return new cloudflare.D1Database(
    'curtaincall-db',
    {
      accountId: cfg.accountId,
      name: cfg.d1DatabaseName,
      primaryLocationHint: cfg.d1PrimaryLocationHint,
      readReplication: {
        mode: 'disabled',
      },
    },
    {
      protect: true,
      ignoreChanges: ['primaryLocationHint'],
    },
  );
}

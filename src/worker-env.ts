// Cloudflare Worker environment bindings (excluded from browser UI tsconfig)

export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
  EMAIL?: SendEmail;
  EMAIL_FROM?: string;
  TMDB_READ_TOKEN: string;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  ALLOW_LOCAL_DEV_AUTH?: string;
  OWNER_EMAIL?: string;
}

/// <reference types="@cloudflare/vitest-pool-workers/types" />
import type { D1Migration } from '@cloudflare/vitest-pool-workers';
import type { Env } from '../src/worker-env';

declare global {
  namespace Cloudflare {
    interface Env extends CurtainCallEnv {
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}

type CurtainCallEnv = Env;

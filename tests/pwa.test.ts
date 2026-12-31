import { describe, expect, it, vi } from 'vitest';
import {
  PWA_CACHE_PREFIX,
  PWA_PUBLIC_SHELL_ASSETS,
  isPwaBypassPath,
  normalizePrecacheUrls,
  renderServiceWorkerSource,
} from '../src/domain/pwa-sw';
import {
  PWA_UPDATE_CHECK_THROTTLE_MS,
  setupPwaServiceWorker,
  type ServiceWorkerContainerLike,
  type ServiceWorkerLike,
  type ServiceWorkerRegistrationLike,
  type ServiceWorkerStateLike,
} from '../src/domain/pwa-controller';

function createMockWorker(initialState: ServiceWorkerStateLike = 'installing') {
  const listeners = new Set<() => void>();
  const postMessage = vi.fn();
  const worker: ServiceWorkerLike = {
    state: initialState,
    postMessage,
    addEventListener(_type, listener) {
      listeners.add(listener);
    },
    removeEventListener(_type, listener) {
      listeners.delete(listener);
    },
  };
  return {
    worker,
    postMessage,
    setState(next: ServiceWorkerStateLike) {
      worker.state = next;
      for (const listener of [...listeners]) {
        listener();
      }
    },
  };
}

function createMockSwEnv(options?: {
  initialController?: ServiceWorkerLike | null;
  initialWaiting?: ServiceWorkerLike | null;
}) {
  const controllerChangeListeners = new Set<() => void>();
  const updateFoundListeners = new Set<() => void>();
  const update = vi.fn(async () => {});

  const registration: ServiceWorkerRegistrationLike = {
    waiting: options?.initialWaiting ?? null,
    installing: null,
    update,
    addEventListener(_type, listener) {
      updateFoundListeners.add(listener);
    },
    removeEventListener(_type, listener) {
      updateFoundListeners.delete(listener);
    },
  };

  const register = vi.fn(async () => registration);

  const container: ServiceWorkerContainerLike = {
    controller: options?.initialController ?? null,
    register,
    addEventListener(_type, listener) {
      controllerChangeListeners.add(listener);
    },
    removeEventListener(_type, listener) {
      controllerChangeListeners.delete(listener);
    },
  };

  return {
    container,
    registration,
    register,
    update,
    emitUpdateFound(installing: ServiceWorkerLike) {
      registration.installing = installing;
      for (const listener of [...updateFoundListeners]) {
        listener();
      }
    },
    emitControllerChange(nextController: ServiceWorkerLike) {
      container.controller = nextController;
      for (const listener of [...controllerChangeListeners]) {
        listener();
      }
    },
  };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('PWA service worker template', () => {
  it('bypasses API, health, Cloudflare Access, shared routes, manifest, and sw.js', () => {
    expect(isPwaBypassPath('/api')).toBe(true);
    expect(isPwaBypassPath('/api/watchlist')).toBe(true);
    expect(isPwaBypassPath('/api/shared/watchlist/secret-token')).toBe(true);
    expect(isPwaBypassPath('/health')).toBe(true);
    expect(isPwaBypassPath('/cdn-cgi/access/login')).toBe(true);
    expect(isPwaBypassPath('/share')).toBe(true);
    expect(isPwaBypassPath('/share/secret-token')).toBe(true);
    expect(isPwaBypassPath('/sw.js')).toBe(true);
    expect(isPwaBypassPath('/site.webmanifest')).toBe(true);

    expect(isPwaBypassPath('/')).toBe(false);
    expect(isPwaBypassPath('/assets/index-abc123.js')).toBe(false);
    expect(isPwaBypassPath('/icon-192.png')).toBe(false);
  });

  it('normalizes precache URLs without /index.html or bypassed paths', () => {
    const urls = normalizePrecacheUrls([
      '/index.html',
      'assets/index-abc.js',
      '/assets/index-abc.js',
      '/api/watchlist',
      '/share/token',
      '/sw.js',
      '/site.webmanifest',
      ...PWA_PUBLIC_SHELL_ASSETS,
    ]);

    expect(urls).toContain('/');
    expect(urls).toContain('/assets/index-abc.js');
    expect(urls).toContain('/icon-192.png');
    expect(urls).not.toContain('/index.html');
    expect(urls).not.toContain('/api/watchlist');
    expect(urls).not.toContain('/share/token');
    expect(urls).not.toContain('/sw.js');
    expect(urls).not.toContain('/site.webmanifest');
  });

  it('renders a valid Tier 1 service worker with Access-safe guards and explicit SKIP_WAITING', () => {
    const source = renderServiceWorkerSource({
      version: 'abc123def456',
      precacheUrls: ['/assets/app-123.js', ...PWA_PUBLIC_SHELL_ASSETS],
    });

    expect(source).toContain(`const SW_VERSION = "abc123def456";`);
    expect(source).toContain(`const CACHE_NAME = "${PWA_CACHE_PREFIX}abc123def456";`);
    expect(source).toContain(`credentials: 'same-origin'`);
    expect(source).toContain(`if (response.redirected) return false;`);
    expect(source).toContain(`if (response.type !== 'basic') return false;`);
    expect(source).toContain(`event.data.type === 'GET_VERSION'`);
    expect(source).toContain(`event.data.type === 'SKIP_WAITING'`);

    // Must not call skipWaiting inside install so active sessions wait for user reload
    const installBlock = source.slice(
      source.indexOf(`self.addEventListener('install'`),
      source.indexOf(`self.addEventListener('activate'`),
    );
    expect(installBlock).not.toContain('skipWaiting');
  });
});

describe('PWA service worker update controller', () => {
  it('does not reload or show an update banner on first install', async () => {
    const env = createMockSwEnv({ initialController: null });
    const firstWorker = createMockWorker('installing');
    const onUpdateAvailable = vi.fn();
    const onReload = vi.fn();

    const handle = setupPwaServiceWorker(env.container, {
      onUpdateAvailable,
      onReload,
      getCurrentAppVersion: () => 'v1',
      queryWorkerVersion: async () => 'v1',
    });

    await flushMicrotasks();
    expect(env.register).toHaveBeenCalledWith('/sw.js', {
      scope: '/',
      updateViaCache: 'none',
    });

    env.emitUpdateFound(firstWorker.worker);
    firstWorker.setState('installed');
    env.emitControllerChange(firstWorker.worker);
    await flushMicrotasks();

    expect(onUpdateAvailable).not.toHaveBeenCalled();
    expect(onReload).not.toHaveBeenCalled();
    handle.cleanup();
  });

  it('silently promotes a waiting SW on cold open when its version matches the running page', async () => {
    const oldController = createMockWorker('activated');
    const newWaiting = createMockWorker('installed');
    const env = createMockSwEnv({
      initialController: oldController.worker,
      initialWaiting: newWaiting.worker,
    });
    const onUpdateAvailable = vi.fn();
    const onReload = vi.fn();

    const handle = setupPwaServiceWorker(env.container, {
      onUpdateAvailable,
      onReload,
      getCurrentAppVersion: () => 'v2',
      queryWorkerVersion: async () => 'v2',
    });

    await flushMicrotasks();

    expect(onUpdateAvailable).not.toHaveBeenCalled();
    expect(newWaiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });

    env.emitControllerChange(newWaiting.worker);
    expect(onReload).not.toHaveBeenCalled();
    handle.cleanup();
  });

  it('shows update banner when a newer version deploys while the app is open, then reloads on user action', async () => {
    const oldController = createMockWorker('activated');
    const newWorker = createMockWorker('installing');
    const env = createMockSwEnv({ initialController: oldController.worker });
    const onUpdateAvailable = vi.fn();
    const onReload = vi.fn();

    const handle = setupPwaServiceWorker(env.container, {
      onUpdateAvailable,
      onReload,
      getCurrentAppVersion: () => 'v1',
      queryWorkerVersion: async () => 'v2',
    });

    await flushMicrotasks();

    env.emitUpdateFound(newWorker.worker);
    newWorker.setState('installed');
    await flushMicrotasks();

    // Waiting worker stays parked until user clicks Reload (or reopens the app later)
    expect(onUpdateAvailable).toHaveBeenCalledTimes(1);
    expect(newWorker.postMessage).not.toHaveBeenCalled();
    expect(onReload).not.toHaveBeenCalled();

    handle.applyUpdate();
    expect(newWorker.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });

    env.emitControllerChange(newWorker.worker);
    env.emitControllerChange(newWorker.worker);
    expect(onReload).toHaveBeenCalledTimes(1);
    handle.cleanup();
  });

  it('throttles routine update checks and allows forced checks on reconnect', async () => {
    let clock = 1_000_000;
    const env = createMockSwEnv();

    const handle = setupPwaServiceWorker(env.container, {
      onUpdateAvailable: vi.fn(),
      onReload: vi.fn(),
      getCurrentAppVersion: () => 'v1',
      queryWorkerVersion: async () => 'v1',
      now: () => clock,
    });

    await flushMicrotasks();
    expect(env.update).not.toHaveBeenCalled();

    // Within throttle window -> skipped
    clock += 60_000;
    handle.checkForUpdate(false);
    expect(env.update).not.toHaveBeenCalled();

    // Forced check (e.g. reconnect) -> runs immediately
    handle.checkForUpdate(true);
    expect(env.update).toHaveBeenCalledTimes(1);

    // Past throttle window -> runs again
    clock += PWA_UPDATE_CHECK_THROTTLE_MS + 1;
    handle.checkForUpdate(false);
    expect(env.update).toHaveBeenCalledTimes(2);

    handle.cleanup();
  });
});

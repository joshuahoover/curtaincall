export const PWA_UPDATE_CHECK_THROTTLE_MS = 5 * 60 * 1000;
export const PWA_PERIODIC_UPDATE_CHECK_MS = 60 * 60 * 1000;

export type ServiceWorkerStateLike =
  | 'parsed'
  | 'installing'
  | 'installed'
  | 'activating'
  | 'activated'
  | 'redundant';

export interface ServiceWorkerLike {
  state: ServiceWorkerStateLike;
  postMessage(message: unknown, transfer?: unknown[]): void;
  addEventListener(type: 'statechange', listener: () => void): void;
  removeEventListener(type: 'statechange', listener: () => void): void;
}

export interface ServiceWorkerRegistrationLike {
  waiting: ServiceWorkerLike | null;
  installing: ServiceWorkerLike | null;
  update(): Promise<void>;
  addEventListener(type: 'updatefound', listener: () => void): void;
  removeEventListener(type: 'updatefound', listener: () => void): void;
}

export interface ServiceWorkerContainerLike {
  controller: ServiceWorkerLike | null;
  register(
    scriptURL: string,
    options?: { scope?: string; updateViaCache?: 'imports' | 'all' | 'none' },
  ): Promise<ServiceWorkerRegistrationLike>;
  addEventListener(type: 'controllerchange', listener: () => void): void;
  removeEventListener(type: 'controllerchange', listener: () => void): void;
}

export interface PwaControllerCallbacks {
  onUpdateAvailable: (waitingWorker: ServiceWorkerLike) => void;
  onReload: () => void;
  getCurrentAppVersion: () => string | null;
  queryWorkerVersion: (worker: ServiceWorkerLike) => Promise<string | null>;
  now?: () => number;
}

export interface PwaControllerHandle {
  applyUpdate: () => void;
  checkForUpdate: (force?: boolean) => void;
  cleanup: () => void;
}

/**
 * Coordinates Tier 1 Service Worker registration and update behavior:
 * - On cold open after a deploy, network-first navigation already loads the latest app
 *   version; if the newly waiting SW matches the running app-version meta tag, it is
 *   silently activated without showing a banner or reloading.
 * - If a newer version is deployed while the app is open, the waiting SW stays parked
 *   and `onUpdateAvailable` fires so the user can reload via the banner—or ignore it and
 *   receive the new version silently on next open.
 */
export function setupPwaServiceWorker(
  swContainer: ServiceWorkerContainerLike,
  callbacks: PwaControllerCallbacks,
): PwaControllerHandle {
  const getNow = callbacks.now ?? (() => Date.now());

  let disposed = false;
  let hadController = Boolean(swContainer.controller);
  let suppressNextReload = false;
  let hasReloaded = false;
  let lastCheckAt = 0;
  let registration: ServiceWorkerRegistrationLike | null = null;
  let waitingWorker: ServiceWorkerLike | null = null;
  let trackedInstalling: ServiceWorkerLike | null = null;
  let installingListener: (() => void) | null = null;

  const detachInstallingListener = () => {
    if (trackedInstalling && installingListener) {
      trackedInstalling.removeEventListener('statechange', installingListener);
    }
    trackedInstalling = null;
    installingListener = null;
  };

  const handleWaitingWorker = async (worker: ServiceWorkerLike) => {
    if (disposed) return;
    waitingWorker = worker;

    const currentVersion = callbacks.getCurrentAppVersion();
    if (currentVersion) {
      const workerVersion = await callbacks.queryWorkerVersion(worker);
      if (disposed) return;
      if (workerVersion && workerVersion === currentVersion) {
        // The page is already running this exact build (fresh cold open).
        // Promote the waiting SW silently without triggering a reload or banner.
        suppressNextReload = true;
        worker.postMessage({ type: 'SKIP_WAITING' });
        return;
      }
    }

    callbacks.onUpdateAvailable(worker);
  };

  const onUpdateFound = () => {
    if (!registration || disposed) return;
    const installing = registration.installing;
    if (!installing) return;

    detachInstallingListener();
    trackedInstalling = installing;
    installingListener = () => {
      if (disposed) return;
      if (installing.state === 'installed' && swContainer.controller) {
        void handleWaitingWorker(installing);
      }
    };
    installing.addEventListener('statechange', installingListener);
  };

  const onControllerChange = () => {
    if (disposed) return;
    if (!hadController) {
      hadController = true;
      return;
    }
    if (suppressNextReload) {
      suppressNextReload = false;
      return;
    }
    if (hasReloaded) return;
    hasReloaded = true;
    callbacks.onReload();
  };

  swContainer.addEventListener('controllerchange', onControllerChange);

  const checkForUpdate = (force = false) => {
    if (disposed || !registration) return;
    const now = getNow();
    if (!force && now - lastCheckAt < PWA_UPDATE_CHECK_THROTTLE_MS) return;
    lastCheckAt = now;
    void registration.update().catch(() => {
      // Offline or transient network error — will retry later
    });
  };

  void swContainer
    .register('/sw.js', { scope: '/', updateViaCache: 'none' })
    .then((reg) => {
      if (disposed) return;
      registration = reg;
      lastCheckAt = getNow();
      reg.addEventListener('updatefound', onUpdateFound);
      if (reg.waiting && swContainer.controller) {
        void handleWaitingWorker(reg.waiting);
      }
    })
    .catch(() => {
      // Service worker registration failed (e.g. blocked by browser privacy mode)
    });

  const applyUpdate = () => {
    if (disposed) return;
    const target = waitingWorker ?? registration?.waiting ?? null;
    if (!target) {
      if (!hasReloaded) {
        hasReloaded = true;
        callbacks.onReload();
      }
      return;
    }
    suppressNextReload = false;
    target.postMessage({ type: 'SKIP_WAITING' });
  };

  const cleanup = () => {
    disposed = true;
    detachInstallingListener();
    swContainer.removeEventListener('controllerchange', onControllerChange);
    registration?.removeEventListener('updatefound', onUpdateFound);
  };

  return { applyUpdate, checkForUpdate, cleanup };
}

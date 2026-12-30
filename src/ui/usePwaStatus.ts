/// <reference types="vite/client" />
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  PWA_PERIODIC_UPDATE_CHECK_MS,
  setupPwaServiceWorker,
  type PwaControllerHandle,
  type ServiceWorkerContainerLike,
  type ServiceWorkerLike,
} from '../domain/pwa-controller';

const VERSION_QUERY_TIMEOUT_MS = 1000;

function getDocumentAppVersion(): string | null {
  if (typeof document === 'undefined') return null;
  const content = document
    .querySelector('meta[name="app-version"]')
    ?.getAttribute('content')
    ?.trim();
  return content || null;
}

function queryServiceWorkerVersion(worker: ServiceWorkerLike): Promise<string | null> {
  if (typeof MessageChannel === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      channel.port1.onmessage = null;
      channel.port1.close();
      resolve(value);
    };

    const timer = window.setTimeout(() => finish(null), VERSION_QUERY_TIMEOUT_MS);
    channel.port1.onmessage = (event: MessageEvent) => {
      const version =
        event.data && typeof event.data === 'object' && typeof event.data.version === 'string'
          ? event.data.version
          : null;
      finish(version);
    };

    try {
      worker.postMessage({ type: 'GET_VERSION' }, [channel.port2]);
    } catch {
      finish(null);
    }
  });
}

export interface UsePwaStatusOptions {
  enabled: boolean;
  onReconnect?: () => void;
}

export interface PwaStatus {
  isOffline: boolean;
  updateAvailable: boolean;
  applyUpdate: () => void;
  dismissUpdate: () => void;
}

export function usePwaStatus({ enabled, onReconnect }: UsePwaStatusOptions): PwaStatus {
  const [isOffline, setIsOffline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? !navigator.onLine : false,
  );
  const [updateAvailable, setUpdateAvailable] = useState(false);

  const controllerRef = useRef<PwaControllerHandle | null>(null);
  const wasOfflineRef = useRef(isOffline);
  const onReconnectRef = useRef(onReconnect);

  useEffect(() => {
    onReconnectRef.current = onReconnect;
  }, [onReconnect]);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;

    const handleOffline = () => {
      wasOfflineRef.current = true;
      setIsOffline(true);
    };

    const handleOnline = () => {
      const reconnected = wasOfflineRef.current;
      wasOfflineRef.current = false;
      setIsOffline(false);
      if (reconnected) {
        onReconnectRef.current?.();
      }
      controllerRef.current?.checkForUpdate(true);
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);

    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled || !import.meta.env.PROD) return;
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;

    const handle = setupPwaServiceWorker(
      navigator.serviceWorker as unknown as ServiceWorkerContainerLike,
      {
        onUpdateAvailable: () => setUpdateAvailable(true),
        onReload: () => window.location.reload(),
        getCurrentAppVersion: getDocumentAppVersion,
        queryWorkerVersion: queryServiceWorkerVersion,
      },
    );
    controllerRef.current = handle;

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        handle.checkForUpdate(false);
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        handle.checkForUpdate(false);
      }
    }, PWA_PERIODIC_UPDATE_CHECK_MS);

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.clearInterval(intervalId);
      handle.cleanup();
      controllerRef.current = null;
    };
  }, [enabled]);

  const applyUpdate = useCallback(() => {
    controllerRef.current?.applyUpdate();
  }, []);

  const dismissUpdate = useCallback(() => {
    setUpdateAvailable(false);
  }, []);

  return {
    isOffline,
    updateAvailable,
    applyUpdate,
    dismissUpdate,
  };
}

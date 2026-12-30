import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { MAX_SUBREQUESTS_PER_RUN, type AuthUser } from '../domain/types';
import { api, type ProviderDto } from './api';
import { AuthView } from './AuthView';
import { WatchlistView } from './WatchlistView';
import { InboxView } from './InboxView';
import { SettingsView } from './SettingsView';
import { QuickAddModal } from './QuickAddModal';
import { BrandMark } from './BrandMark';
import { SharedWatchlistView } from './SharedWatchlistView';
import { usePwaStatus } from './usePwaStatus';

export { BrandMark };

type Tab = 'watchlist' | 'watched' | 'inbox' | 'settings';

function getInitialTabFromSearch(): Tab {
  if (typeof window === 'undefined') return 'watchlist';
  const param = new URLSearchParams(window.location.search).get('tab');
  if (param === 'watched' || param === 'inbox' || param === 'settings' || param === 'watchlist') {
    return param;
  }
  return 'watchlist';
}

function getSharedTokenFromPath(): string | null {
  if (typeof window === 'undefined') return null;
  const match = window.location.pathname.match(/^\/share\/([^/]+)\/?$/);
  if (!match || !match[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

export function App() {
  const sharedToken = getSharedTokenFromPath();
  const [authLoading, setAuthLoading] = useState(!sharedToken);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [accessLoginEnabled, setAccessLoginEnabled] = useState(false);
  const [tab, setTab] = useState<Tab>(getInitialTabFromSearch);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [refreshSignal, setRefreshSignal] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchFocusTick, setSearchFocusTick] = useState(0);
  const [navMenuOpen, setNavMenuOpen] = useState(false);
  const [cachedProviders, setCachedProviders] = useState<ProviderDto[]>([]);
  const [cachedProvidersSignal, setCachedProvidersSignal] = useState<number | null>(null);

  const bumpRefresh = useCallback(() => setRefreshSignal((n) => n + 1), []);
  const { isOffline, updateAvailable, applyUpdate, dismissUpdate } = usePwaStatus({
    enabled: !sharedToken,
    onReconnect: bumpRefresh,
  });

  useEffect(() => {
    if (sharedToken) return;
    let active = true;
    void api
      .getCurrentUser()
      .then((res) => {
        if (!active) return;
        setUser(res.user);
        setAccessLoginEnabled(Boolean(res.accessLoginEnabled));
      })
      .catch(() => {
        if (!active) return;
        setUser(null);
      })
      .finally(() => {
        if (active) setAuthLoading(false);
      });
    return () => {
      active = false;
    };
  }, [sharedToken]);

  const handleAuthenticated = useCallback((authenticatedUser: AuthUser) => {
    setUser(authenticatedUser);
    setAuthLoading(false);
    setBanner(null);
    setCachedProviders([]);
    setCachedProvidersSignal(null);
    setRefreshSignal((n) => n + 1);
  }, []);

  const handleSignOut = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      // Clear local session state even if network request fails
    }
    setUser(null);
    setTab('watchlist');
    setBanner(null);
    setSearchOpen(false);
    setSearchQuery('');
    setQuickAddOpen(false);
    setCachedProviders([]);
    setCachedProvidersSignal(null);
  }, []);

  const navMenuId = useId();
  const headerRef = useRef<HTMLElement | null>(null);
  const headerInnerRef = useRef<HTMLDivElement | null>(null);
  const navMenuRef = useRef<HTMLUListElement | null>(null);
  const lastMeasuredWidthRef = useRef<number>(0);

  const handleProvidersLoaded = useCallback((providers: ProviderDto[], signal: number) => {
    setCachedProviders(providers);
    setCachedProvidersSignal(signal);
  }, []);

  const syncHeaderLayout = useCallback((forceMeasure = false) => {
    const header = headerRef.current;
    const inner = headerInnerRef.current;
    const menu = navMenuRef.current;
    if (!header || !inner || !menu) return;

    const currentWidth = header.clientWidth;
    const wasWide = header.classList.contains('is-wide');
    if (!forceMeasure && !wasWide && currentWidth <= lastMeasuredWidthRef.current) {
      return;
    }

    const wasPopoverOpen =
      !wasWide &&
      menu.hasAttribute('popover') &&
      (() => {
        try {
          return menu.matches(':popover-open');
        } catch {
          return false;
        }
      })();

    header.classList.add('is-measuring');
    header.classList.add('is-wide');
    menu.removeAttribute('popover');

    const fitsInline = inner.scrollWidth <= inner.clientWidth + 1;

    if (fitsInline) {
      header.classList.add('is-wide');
      menu.removeAttribute('popover');
      setNavMenuOpen(false);
    } else {
      header.classList.remove('is-wide');
      menu.setAttribute('popover', 'auto');
      if (wasPopoverOpen && typeof menu.showPopover === 'function') {
        try {
          menu.showPopover();
        } catch {
          // Ignore if popover cannot be re-opened synchronously
        }
      }
    }

    lastMeasuredWidthRef.current = currentWidth;
    window.requestAnimationFrame(() => {
      header.classList.remove('is-measuring');
    });
  }, []);

  useLayoutEffect(() => {
    if (sharedToken || !user) return;
    const header = headerRef.current;
    const menu = navMenuRef.current;
    if (!header || !menu) return;

    syncHeaderLayout(true);

    const onToggle = (e: Event) => {
      const toggleEvent = e as Event & { newState?: string };
      setNavMenuOpen(toggleEvent.newState === 'open');
    };
    menu.addEventListener('toggle', onToggle);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        syncHeaderLayout(false);
      });
      observer.observe(header);
    } else {
      const onResize = () => syncHeaderLayout(true);
      window.addEventListener('resize', onResize);
      return () => {
        menu.removeEventListener('toggle', onToggle);
        window.removeEventListener('resize', onResize);
      };
    }

    return () => {
      menu.removeEventListener('toggle', onToggle);
      observer?.disconnect();
    };
  }, [sharedToken, user, syncHeaderLayout]);

  if (sharedToken) {
    return <SharedWatchlistView token={sharedToken} />;
  }

  if (authLoading) {
    return (
      <div className="app-frame">
        <header className="site-header shared-header">
          <div className="site-header-inner">
            <div className="brand shared-brand">
              <BrandMark />
              <h1 className="brand-name">CurtainCall</h1>
            </div>
          </div>
        </header>
        <div className="app-shell">
          <main className="main-content">
            <p className="card-meta">Loading CurtainCall…</p>
          </main>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <AuthView
        onAuthenticated={handleAuthenticated}
        accessLoginEnabled={accessLoginEnabled}
      />
    );
  }

  const closeNavPopover = () => {
    const menu = navMenuRef.current;
    if (menu && menu.hasAttribute('popover') && typeof menu.hidePopover === 'function') {
      try {
        if (menu.matches(':popover-open')) {
          menu.hidePopover();
        }
      } catch {
        // Ignore if already closed
      }
    }
  };

  const selectTab = (next: Tab) => {
    if (next !== tab) {
      setSearchOpen(false);
      setSearchQuery('');
    }
    setTab(next);
    closeNavPopover();
  };

  const isListTab = tab === 'watchlist' || tab === 'watched';
  const searchButtonLabel = tab === 'watched' ? 'Search watched' : 'Search watchlist';

  const handleToggleSearch = () => {
    closeNavPopover();
    if (!isListTab) {
      setTab('watchlist');
      setSearchOpen(true);
      setSearchFocusTick((n) => n + 1);
      return;
    }
    if (searchOpen) {
      setSearchOpen(false);
      setSearchQuery('');
    } else {
      setSearchOpen(true);
      setSearchFocusTick((n) => n + 1);
    }
  };

  const handleCloseSearch = () => {
    setSearchOpen(false);
    setSearchQuery('');
  };

  const handleManualRefresh = async () => {
    setRefreshing(true);
    setBanner(null);
    try {
      const stats = await api.triggerRefresh();
      setBanner(
        `Refreshed ${stats.mediaRefreshed} media items, polled ${stats.feedsPolled} feeds, found ${stats.mentionsCreated} new mentions (${stats.subrequestsUsed}/${MAX_SUBREQUESTS_PER_RUN} subrequests).`,
      );
      bumpRefresh();
    } catch (err) {
      setBanner(err instanceof Error ? err.message : 'Refresh failed');
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="app-frame">
      <header className="site-header" ref={headerRef}>
        <div className="site-header-inner" ref={headerInnerRef}>
          <h1 className="brand">
            <button
              type="button"
              className="brand-btn"
              onClick={() => selectTab('watchlist')}
            >
              <BrandMark />
              <span className="brand-name">CurtainCall</span>
            </button>
          </h1>

          <div className="site-header-right">
            <nav className="site-nav" aria-label="Main navigation">
              <button
                type="button"
                className="top-icon-btn nav-menu-btn"
                popoverTarget={navMenuId}
                popoverTargetAction="toggle"
                aria-controls={navMenuId}
                aria-expanded={navMenuOpen}
                aria-label="Navigation menu"
                title="Menu"
              >
                <svg
                  viewBox="0 0 24 24"
                  width="20"
                  height="20"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="4" cy="6" r="1" fill="currentColor" stroke="none" />
                  <path d="M9 6h11" />
                  <circle cx="4" cy="12" r="1" fill="currentColor" stroke="none" />
                  <path d="M9 12h11" />
                  <circle cx="4" cy="18" r="1" fill="currentColor" stroke="none" />
                  <path d="M9 18h11" />
                </svg>
              </button>

              <ul id={navMenuId} className="site-nav-list" ref={navMenuRef}>
                <li>
                  <button
                    type="button"
                    className="nav-tab"
                    aria-current={tab === 'watchlist' ? 'page' : undefined}
                    onClick={() => selectTab('watchlist')}
                  >
                    Watchlist
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    className="nav-tab"
                    aria-current={tab === 'watched' ? 'page' : undefined}
                    onClick={() => selectTab('watched')}
                  >
                    Watched
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    className="nav-tab"
                    aria-current={tab === 'inbox' ? 'page' : undefined}
                    onClick={() => selectTab('inbox')}
                  >
                    Inbox
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    className="nav-tab"
                    aria-current={tab === 'settings' ? 'page' : undefined}
                    onClick={() => selectTab('settings')}
                  >
                    Settings
                  </button>
                </li>
              </ul>
            </nav>

            <div className="header-actions">
              <button
                type="button"
                className="top-icon-btn top-icon-btn-accent"
                aria-label="+ Quick Add"
                title="Quick Add title"
                onClick={() => setQuickAddOpen(true)}
              >
                <svg
                  viewBox="0 0 24 24"
                  width="20"
                  height="20"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  aria-hidden="true"
                >
                  <path d="M12 5v14M5 12h14" />
                </svg>
              </button>
              {user.role === 'admin' && (
                <button
                  type="button"
                  className={`top-icon-btn${refreshing ? ' is-spinning' : ''}`}
                  disabled={refreshing}
                  aria-label="Refresh Now"
                  title={refreshing ? 'Refreshing…' : 'Refresh Now'}
                  onClick={() => void handleManualRefresh()}
                >
                  <svg
                    viewBox="0 0 24 24"
                    width="18"
                    height="18"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                    <path d="M21 3v6h-6" />
                  </svg>
                </button>
              )}
              <button
                type="button"
                className={`top-icon-btn${isListTab && (searchOpen || searchQuery) ? ' is-active' : ''}`}
                aria-label={searchButtonLabel}
                aria-pressed={isListTab && searchOpen}
                title={searchButtonLabel}
                onClick={handleToggleSearch}
              >
                <svg
                  viewBox="0 0 24 24"
                  width="19"
                  height="19"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="11" cy="11" r="7" />
                  <path d="m20 20-3.5-3.5" />
                </svg>
              </button>
            </div>
          </div>
        </div>
      </header>

      <div className="app-shell">
        <main className="main-content">
          {isOffline && (
            <div className="status-banner warning" role="status">
              <span>You&apos;re offline. Reconnect to load or update your watchlist.</span>
            </div>
          )}

          {updateAvailable && (
            <div className="status-banner info banner-dismissible" role="status">
              <span>A new version of CurtainCall is available.</span>
              <div className="banner-actions">
                <button type="button" className="btn btn-sm btn-primary" onClick={applyUpdate}>
                  Reload
                </button>
                <button
                  type="button"
                  className="btn-icon-subtle banner-close-btn"
                  aria-label="Dismiss update message"
                  onClick={dismissUpdate}
                >
                  <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
                    <path
                      d="M4 4l8 8M12 4l-8 8"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                    />
                  </svg>
                </button>
              </div>
            </div>
          )}

          {banner && (
            <div className="status-banner info banner-dismissible" role="status">
              <span>{banner}</span>
              <button
                type="button"
                className="btn-icon-subtle banner-close-btn"
                aria-label="Dismiss status message"
                onClick={() => setBanner(null)}
              >
                <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
                  <path
                    d="M4 4l8 8M12 4l-8 8"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            </div>
          )}

          {(tab === 'watchlist' || tab === 'watched') && (
            <WatchlistView
              key={`${user.id}-${tab}`}
              mode={tab}
              refreshSignal={refreshSignal}
              onOpenQuickAdd={() => setQuickAddOpen(true)}
              onGoToWatchlist={() => selectTab('watchlist')}
              cachedProviders={cachedProviders}
              cachedProvidersSignal={cachedProvidersSignal}
              onProvidersLoaded={handleProvidersLoaded}
              searchOpen={searchOpen}
              searchQuery={searchQuery}
              searchFocusTick={searchFocusTick}
              onSearchQueryChange={setSearchQuery}
              onCloseSearch={handleCloseSearch}
            />
          )}

          {tab === 'inbox' && (
            <InboxView refreshSignal={refreshSignal} onApproved={bumpRefresh} />
          )}

          {tab === 'settings' && (
            <SettingsView
              user={user}
              onUserUpdated={setUser}
              onSignOut={() => void handleSignOut()}
              onPreferencesChanged={bumpRefresh}
            />
          )}
        </main>

        <QuickAddModal
          open={quickAddOpen}
          onClose={() => setQuickAddOpen(false)}
          onAdded={bumpRefresh}
        />

        <footer className="app-footer">
          <span>
            This product uses the TMDB API but is not endorsed or certified by TMDB.
          </span>
          <span>US streaming watch provider data powered by JustWatch via TMDB.</span>
        </footer>
      </div>
    </div>
  );
}

import { useState } from 'react';
import { api } from './api';
import { WatchlistView } from './WatchlistView';
import { InboxView } from './InboxView';
import { SettingsView } from './SettingsView';
import { QuickAddModal } from './QuickAddModal';
import { SharedWatchlistView } from './SharedWatchlistView';

type Tab = 'watchlist' | 'inbox' | 'settings';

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
  const [tab, setTab] = useState<Tab>('watchlist');
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [refreshSignal, setRefreshSignal] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);

  if (sharedToken) {
    return <SharedWatchlistView token={sharedToken} />;
  }

  const bumpRefresh = () => setRefreshSignal((n) => n + 1);

  const handleManualRefresh = async () => {
    setRefreshing(true);
    setBanner(null);
    try {
      const stats = await api.triggerRefresh();
      setBanner(
        `Refreshed ${stats.mediaRefreshed} media items, polled ${stats.feedsPolled} feeds, found ${stats.mentionsCreated} new mentions (${stats.subrequestsUsed}/25 subrequests).`,
      );
      bumpRefresh();
    } catch (err) {
      setBanner(err instanceof Error ? err.message : 'Refresh failed');
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="brand">
          <h1>CurtainCall</h1>
          <span className="brand-tag">US Streaming &amp; Season Completion Watchlist</span>
        </div>

        <nav className="nav-tabs" aria-label="Main navigation">
          <button
            type="button"
            className={`nav-tab ${tab === 'watchlist' ? 'active' : ''}`}
            onClick={() => setTab('watchlist')}
          >
            Watchlist
          </button>
          <button
            type="button"
            className={`nav-tab ${tab === 'inbox' ? 'active' : ''}`}
            onClick={() => setTab('inbox')}
          >
            Inbox
          </button>
          <button
            type="button"
            className={`nav-tab ${tab === 'settings' ? 'active' : ''}`}
            onClick={() => setTab('settings')}
          >
            Settings
          </button>
        </nav>

        <div className="header-actions">
          <button
            type="button"
            className="btn"
            disabled={refreshing}
            onClick={() => void handleManualRefresh()}
          >
            {refreshing ? 'Refreshing…' : 'Refresh Now'}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setQuickAddOpen(true)}
          >
            + Quick Add
          </button>
        </div>
      </header>

      <main className="main-content">
        {banner && (
          <div className="status-banner info" role="status">
            {banner}
          </div>
        )}

        {tab === 'watchlist' && (
          <WatchlistView
            refreshSignal={refreshSignal}
            onOpenQuickAdd={() => setQuickAddOpen(true)}
          />
        )}

        {tab === 'inbox' && (
          <InboxView refreshSignal={refreshSignal} onApproved={bumpRefresh} />
        )}

        {tab === 'settings' && <SettingsView onPreferencesChanged={bumpRefresh} />}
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
  );
}

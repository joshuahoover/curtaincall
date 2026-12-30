import { FormEvent, useCallback, useEffect, useId, useMemo, useState } from 'react';
import type { AuthUser, SearchResult, SourceRecord, SourceType } from '../domain/types';
import { api, PreferencesResponse, ProviderDto } from './api';
import { useTitleSearch } from './useTitleSearch';

interface SettingsViewProps {
  user: AuthUser;
  onUserUpdated: (user: AuthUser) => void;
  onSignOut: () => void;
  onPreferencesChanged: () => void;
}

export function SettingsView({
  user,
  onUserUpdated,
  onSignOut,
  onPreferencesChanged,
}: SettingsViewProps) {
  const [prefs, setPrefs] = useState<PreferencesResponse | null>(null);
  const [sources, setSources] = useState<SourceRecord[]>([]);
  const [providers, setProviders] = useState<ProviderDto[]>([]);
  const [preferredProviders, setPreferredProviders] = useState<ProviderDto[]>([]);
  const [selectedProviderId, setSelectedProviderId] = useState('');
  const [savingProviders, setSavingProviders] = useState(false);
  const [providerStatus, setProviderStatus] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const seedSearchInputId = useId();
  const preferredServiceSelectId = useId();

  // Account settings state
  const [displayNameInput, setDisplayNameInput] = useState(user.displayName);
  const [savingProfile, setSavingProfile] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);
  const [accountMessage, setAccountMessage] = useState<string | null>(null);
  const [accountError, setAccountError] = useState<string | null>(null);

  useEffect(() => {
    setDisplayNameInput(user.displayName);
  }, [user.displayName]);

  const {
    query: seedQuery,
    setQuery: setSeedQuery,
    results: seedResults,
    searching: seedSearching,
    hasSearched: seedHasSearched,
    searchedQuery: seedSearchedQuery,
    error: seedError,
    searchNow: runSeedSearch,
    reset: resetSeedSearch,
  } = useTitleSearch({ limit: 5 });

  // Genre preference controls
  const [selectedLikeGenre, setSelectedLikeGenre] = useState('');
  const [selectedAvoidGenre, setSelectedAvoidGenre] = useState('');

  // New RSS source form
  const [sourceName, setSourceName] = useState('');
  const [feedUrl, setFeedUrl] = useState('');
  const [sourceType, setSourceType] = useState<SourceType>('podcast');
  const [trustWeight, setTrustWeight] = useState(12);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [prefRes, srcRes, provRes, preferredRes] = await Promise.all([
        api.getPreferences(),
        api.getSources(),
        api.getProviders(),
        api.getPreferredProviders(),
      ]);
      setPrefs(prefRes);
      setSources(srcRes.sources);
      setProviders(provRes.providers);
      setPreferredProviders(preferredRes.preferredProviders);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load settings');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const availableProviders = useMemo(() => {
    const selectedIds = new Set(preferredProviders.map((p) => p.id));
    return providers.filter((p) => !selectedIds.has(p.id));
  }, [providers, preferredProviders]);

  const savePreferredOrder = async (
    nextList: ProviderDto[],
    previousList: ProviderDto[],
    announcement: string,
  ) => {
    setError(null);
    setPreferredProviders(nextList);
    setSavingProviders(true);
    try {
      await api.savePreferredProviders(nextList.map((p) => p.id));
      setProviderStatus(announcement);
    } catch (err) {
      setPreferredProviders(previousList);
      setError(err instanceof Error ? err.message : 'Failed to save preferred services');
    } finally {
      setSavingProviders(false);
    }
  };

  const handleAddPreferredProvider = async () => {
    if (!selectedProviderId) return;
    const provider = providers.find((p) => p.id === selectedProviderId);
    if (!provider) return;
    const previousList = preferredProviders;
    const nextList = [...preferredProviders, provider];
    setSelectedProviderId('');
    await savePreferredOrder(
      nextList,
      previousList,
      `Added ${provider.canonicalName} at priority ${nextList.length}.`,
    );
  };

  const handleMovePreferredProvider = async (index: number, delta: -1 | 1) => {
    const targetIndex = index + delta;
    if (targetIndex < 0 || targetIndex >= preferredProviders.length) return;
    const previousList = preferredProviders;
    const nextList = [...preferredProviders];
    const [moved] = nextList.splice(index, 1);
    nextList.splice(targetIndex, 0, moved!);
    await savePreferredOrder(
      nextList,
      previousList,
      `Moved ${moved!.canonicalName} to priority ${targetIndex + 1} of ${nextList.length}.`,
    );
  };

  const handleRemovePreferredProvider = async (providerId: string) => {
    const removed = preferredProviders.find((p) => p.id === providerId);
    if (!removed) return;
    const previousList = preferredProviders;
    const nextList = preferredProviders.filter((p) => p.id !== providerId);
    await savePreferredOrder(
      nextList,
      previousList,
      `Removed ${removed.canonicalName} from preferred services.`,
    );
  };

  const handleSeedSearch = async (e: FormEvent) => {
    e.preventDefault();
    if (seedQuery.trim().length < 2) return;
    setError(null);
    await runSeedSearch();
  };

  const handleAddSeed = async (item: SearchResult) => {
    setError(null);
    try {
      await api.addSeedTitlePreference(item.tmdbId, item.mediaType);
      resetSeedSearch();
      await loadAll();
      onPreferencesChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add seed title');
    }
  };

  const handleAddGenre = async (prefType: 'genre_like' | 'genre_avoid', value: string) => {
    if (!value) return;
    setError(null);
    try {
      await api.addGenrePreference(prefType, value);
      if (prefType === 'genre_like') setSelectedLikeGenre('');
      else setSelectedAvoidGenre('');
      await loadAll();
      onPreferencesChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add genre');
    }
  };

  const handleDeletePref = async (id: string) => {
    setError(null);
    try {
      await api.deletePreference(id);
      await loadAll();
      onPreferencesChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove preference');
    }
  };

  const handleCreateSource = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api.createSource({
        name: sourceName.trim(),
        feed_url: feedUrl.trim(),
        source_type: sourceType,
        trust_weight: trustWeight,
      });
      setSourceName('');
      setFeedUrl('');
      setTrustWeight(12);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add RSS source');
    }
  };

  const handleToggleSource = async (source: SourceRecord) => {
    setError(null);
    try {
      await api.updateSource(source.id, { enabled: source.enabled !== 1 });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update source');
    }
  };

  const handleDeleteSource = async (id: string) => {
    setError(null);
    try {
      await api.deleteSource(id);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete source');
    }
  };

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = displayNameInput.trim();
    if (!trimmed) return;
    setAccountError(null);
    setAccountMessage(null);
    setSavingProfile(true);
    try {
      const res = await api.updateProfile(trimmed);
      onUserUpdated(res.user);
      setAccountMessage('Display name updated.');
    } catch (err) {
      setAccountError(err instanceof Error ? err.message : 'Failed to update display name');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSavePassword = async (e: FormEvent) => {
    e.preventDefault();
    setAccountError(null);
    setAccountMessage(null);
    setSavingPassword(true);
    try {
      const res = await api.updatePassword({
        current_password: user.hasPassword ? currentPassword : undefined,
        new_password: newPassword,
      });
      onUserUpdated(res.user);
      setCurrentPassword('');
      setNewPassword('');
      setAccountMessage(user.hasPassword ? 'Password updated.' : 'Password set.');
    } catch (err) {
      setAccountError(err instanceof Error ? err.message : 'Failed to update password');
    } finally {
      setSavingPassword(false);
    }
  };

  if (loading) {
    return <p className="card-meta">Loading settings…</p>;
  }

  return (
    <section className="settings-grid" aria-label="Settings">
      <div className="view-subheader">
        <span className="view-subheader-summary">Settings &amp; Sources</span>
      </div>

      {(error ?? seedError) && (
        <div className="status-banner error" role="alert">
          {error ?? seedError}
        </div>
      )}

      <div className="panel">
        <div className="account-panel-header">
          <div>
            <h2>Account</h2>
            <p className="card-meta" style={{ marginTop: 0 }}>
              Signed in as <strong>{user.email}</strong>
              {user.role === 'admin' && (
                <>
                  {' '}
                  <span className="badge badge-info">Admin</span>
                </>
              )}
            </p>
          </div>
          <button type="button" className="btn" onClick={onSignOut}>
            Sign out
          </button>
        </div>

        {accountError && (
          <div className="status-banner error" role="alert">
            {accountError}
          </div>
        )}
        {accountMessage && (
          <div className="status-banner info" role="status">
            {accountMessage}
          </div>
        )}

        <form className="account-form-section" onSubmit={(e) => void handleSaveProfile(e)}>
          <div className="form-row">
            <label htmlFor="settings-display-name" className="account-inline-label">
              Display name
            </label>
            <input
              id="settings-display-name"
              name="name"
              type="text"
              autoComplete="name"
              maxLength={60}
              required
              value={displayNameInput}
              onChange={(e) => setDisplayNameInput(e.target.value)}
            />
            <button
              type="submit"
              className="btn btn-primary"
              disabled={savingProfile || displayNameInput.trim() === user.displayName}
            >
              {savingProfile ? 'Saving…' : 'Save Name'}
            </button>
          </div>
        </form>

        <form className="account-form-section" onSubmit={(e) => void handleSavePassword(e)}>
          <h3 className="account-subheading">
            {user.hasPassword ? 'Change password' : 'Set a password'}
          </h3>
          {!user.hasPassword && (
            <p className="card-meta" style={{ marginTop: 0 }}>
              Set a password so you can sign in directly from any device.
            </p>
          )}
          <div className="form-row">
            {user.hasPassword && (
              <>
                <label htmlFor="settings-current-password" className="visually-hidden">
                  Current password
                </label>
                <input
                  id="settings-current-password"
                  name="current-password"
                  type="password"
                  autoComplete="current-password"
                  placeholder="Current password"
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                />
              </>
            )}
            <label htmlFor="settings-new-password" className="visually-hidden">
              New password
            </label>
            <input
              id="settings-new-password"
              name="new-password"
              type="password"
              autoComplete="new-password"
              placeholder="New password (8+ characters)"
              minLength={8}
              maxLength={128}
              required
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />
            <button type="submit" className="btn btn-primary" disabled={savingPassword}>
              {savingPassword
                ? 'Saving…'
                : user.hasPassword
                  ? 'Update Password'
                  : 'Set Password'}
            </button>
          </div>
        </form>
      </div>

      <div className="panel">
        <h2>Preferred Streaming Services</h2>
        <p className="card-meta" style={{ marginTop: 0 }}>
          When adding a title to your watchlist, CurtainCall selects the first available service
          from this ordered list. If none match, it falls back to automatic selection as before.
          Existing watchlist items are not changed.
        </p>

        <div className="form-row">
          <label htmlFor={preferredServiceSelectId} className="visually-hidden">
            Select a preferred streaming service
          </label>
          <select
            id={preferredServiceSelectId}
            value={selectedProviderId}
            disabled={savingProviders || availableProviders.length === 0}
            onChange={(e) => setSelectedProviderId(e.target.value)}
          >
            <option value="">
              {availableProviders.length === 0
                ? 'All services added'
                : 'Choose a streaming service…'}
            </option>
            {availableProviders.map((p) => (
              <option key={p.id} value={p.id}>
                {p.canonicalName}
                {p.isAddon ? ' (Add-on)' : ''}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={!selectedProviderId || savingProviders}
            onClick={() => void handleAddPreferredProvider()}
          >
            + Add Service
          </button>
        </div>

        <p className="visually-hidden" role="status" aria-live="polite">
          {providerStatus}
        </p>

        {preferredProviders.length === 0 ? (
          <p className="card-meta">No preferred services configured yet.</p>
        ) : (
          <ol className="source-list" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {preferredProviders.map((p, idx) => (
              <li className="source-row" key={p.id}>
                <div className="preferred-service-main">
                  <span className="preferred-rank" aria-hidden="true">
                    {idx + 1}.
                  </span>
                  <strong>{p.canonicalName}</strong>
                  {p.isAddon && <span className="badge">Add-on</span>}
                </div>
                <div className="header-actions">
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={savingProviders || idx === 0}
                    aria-label={`Move ${p.canonicalName} up`}
                    onClick={() => void handleMovePreferredProvider(idx, -1)}
                  >
                    ↑ Up
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={savingProviders || idx === preferredProviders.length - 1}
                    aria-label={`Move ${p.canonicalName} down`}
                    onClick={() => void handleMovePreferredProvider(idx, 1)}
                  >
                    ↓ Down
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    disabled={savingProviders}
                    aria-label={`Remove ${p.canonicalName}`}
                    onClick={() => void handleRemovePreferredProvider(p.id)}
                  >
                    Remove
                  </button>
                </div>
              </li>
            ))}
          </ol>
        )}
      </div>

      <div className="panel">
        <h2>Taste Profile — Seed Titles</h2>
        <p className="card-meta" style={{ marginTop: 0 }}>
          Add favorite series or movies so CurtainCall boosts titles sharing their genres.
        </p>
        <form className="form-row" onSubmit={(e) => void handleSeedSearch(e)}>
          <label htmlFor={seedSearchInputId} className="visually-hidden">
            Search a favorite series or movie
          </label>
          <input
            id={seedSearchInputId}
            type="search"
            style={{ flex: 1 }}
            placeholder="Start typing a favorite series or movie…"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            enterKeyHint="search"
            value={seedQuery}
            onChange={(e) => setSeedQuery(e.target.value)}
            minLength={2}
          />
          <button type="submit" className="btn" disabled={seedSearching}>
            {seedSearching ? 'Finding…' : 'Find'}
          </button>
        </form>

        {seedResults.length > 0 && (
          <div className="source-list" style={{ marginBottom: 12 }}>
            {seedResults.map((r) => (
              <div className="search-result-item" key={`${r.mediaType}-${r.tmdbId}`}>
                <span>
                  <strong>{r.name}</strong>{' '}
                  <span className="card-meta">
                    ({r.mediaType}
                    {r.releaseYear ? ` · ${r.releaseYear}` : ''})
                  </span>
                </span>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => void handleAddSeed(r)}
                >
                  Add seed
                </button>
              </div>
            ))}
          </div>
        )}

        {!seedSearching && seedHasSearched && seedResults.length === 0 && !seedError && (
          <p className="card-meta" role="status">
            No matching titles found for &ldquo;{seedSearchedQuery}&rdquo;.
          </p>
        )}

        <div className="chip-list">
          {prefs?.seedTitles.length === 0 ? (
            <span className="card-meta">No seed titles configured yet.</span>
          ) : (
            prefs?.seedTitles.map((st) => (
              <span className="chip" key={st.id}>
                {st.name}
                <button
                  type="button"
                  aria-label={`Remove ${st.name}`}
                  onClick={() => void handleDeletePref(st.id)}
                >
                  ×
                </button>
              </span>
            ))
          )}
        </div>
      </div>

      <div className="panel">
        <h2>Taste Profile — Canonical TMDB Genres</h2>
        <div className="form-row">
          <select
            aria-label="Select genre to like"
            value={selectedLikeGenre}
            onChange={(e) => setSelectedLikeGenre(e.target.value)}
          >
            <option value="">Choose genre to boost…</option>
            {prefs?.canonicalGenres.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!selectedLikeGenre}
            onClick={() => void handleAddGenre('genre_like', selectedLikeGenre)}
          >
            + Like
          </button>

          <select
            aria-label="Select genre to avoid"
            value={selectedAvoidGenre}
            onChange={(e) => setSelectedAvoidGenre(e.target.value)}
          >
            <option value="">Choose genre to avoid…</option>
            {prefs?.canonicalGenres.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!selectedAvoidGenre}
            onClick={() => void handleAddGenre('genre_avoid', selectedAvoidGenre)}
          >
            + Avoid
          </button>
        </div>

        <div className="chip-list" style={{ marginBottom: 8 }}>
          {prefs?.genreLikes.map((g) => (
            <span className="chip badge-ok" key={g.id}>
              Like: {g.value}
              <button
                type="button"
                aria-label={`Remove liked genre ${g.value}`}
                onClick={() => void handleDeletePref(g.id)}
              >
                ×
              </button>
            </span>
          ))}
          {prefs?.genreAvoids.map((g) => (
            <span className="chip badge-warn" key={g.id}>
              Avoid: {g.value}
              <button
                type="button"
                aria-label={`Remove avoided genre ${g.value}`}
                onClick={() => void handleDeletePref(g.id)}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      </div>

      <div className="panel">
        <h2>Configured Sources (RSS / Atom &amp; Web URLs)</h2>
        <p className="card-meta" style={{ marginTop: 0 }}>
          Add HTTPS podcast, newsletter, critic RSS/Atom feeds, or web page URLs. Quoted or
          highlighted titles in feeds and pages appear in your Inbox for review.
        </p>

        <form className="form-row" onSubmit={(e) => void handleCreateSource(e)}>
          <input
            type="text"
            placeholder="Source name (e.g. The Watch)"
            aria-label="Source name"
            value={sourceName}
            onChange={(e) => setSourceName(e.target.value)}
            required
          />
          <input
            type="url"
            style={{ flex: 1, minWidth: 220 }}
            placeholder={
              sourceType === 'web_page'
                ? 'https://example.com/best-shows'
                : 'https://example.com/feed.xml'
            }
            aria-label="Source URL"
            value={feedUrl}
            onChange={(e) => setFeedUrl(e.target.value)}
            required
          />
          <select
            aria-label="Source type"
            value={sourceType}
            onChange={(e) => setSourceType(e.target.value as SourceType)}
          >
            <option value="podcast">Podcast</option>
            <option value="newsletter">Newsletter</option>
            <option value="critic_rss">Critic RSS</option>
            <option value="web_page">Web Page (URL)</option>
          </select>
          <input
            type="number"
            min={0}
            max={20}
            style={{ width: 72 }}
            aria-label="Trust weight (0 to 20)"
            title="Trust weight (0–20)"
            value={trustWeight}
            onChange={(e) => setTrustWeight(Number(e.target.value))}
          />
          <button type="submit" className="btn btn-primary">
            Add Source
          </button>
        </form>

        {sources.length === 0 ? (
          <div className="empty-state">
            <h3>No sources configured yet</h3>
            <p>Add your first podcast, review feed, or web page URL above to start populating the Inbox.</p>
          </div>
        ) : (
          <div className="source-list">
            {sources.map((s) => (
              <div className="source-row" key={s.id}>
                <div>
                  <strong>{s.name}</strong>{' '}
                  <span className="badge">{s.source_type}</span>{' '}
                  <span className="badge badge-info">Trust +{s.trust_weight}</span>
                  <div className="card-meta">{s.feed_url}</div>
                </div>
                <div className="header-actions">
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void handleToggleSource(s)}
                  >
                    {s.enabled === 1 ? 'Disable' : 'Enable'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    onClick={() => void handleDeleteSource(s.id)}
                  >
                    Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

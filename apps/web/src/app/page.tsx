'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { WCAG_22_AA_CATALOG, type WcagPrinciple } from '@a11yscope/shared';
import LiveAuthModal from '../components/LiveAuthModal';
import { getApiUrl } from '../lib/api-url';

const API_URL = getApiUrl();
const ALL_CRITERIA_IDS = WCAG_22_AA_CATALOG.map((c) => c.id);
const PRINCIPLES: WcagPrinciple[] = ['Perceivable', 'Operable', 'Understandable', 'Robust'];

interface ScanSummary {
  id: string;
  status: string;
  targetUrl: string;
  score: number | null;
  pagesScanned: number;
  statesExplored: number;
  totalRawIssues: number;
  startedAt: string;
}

interface AuthProfileSummary {
  id: string;
  name: string;
  roleLabel: string;
  authMode: string;
  expiresAt?: string | null;
}

function getAuthExpiryLabel(profile: AuthProfileSummary): { text: string; expired: boolean } {
  if (profile.authMode === 'login_script') {
    return { text: 'Auto-Login (No Cookie Expiry)', expired: false };
  }
  if (!profile.expiresAt) {
    return { text: 'Session Cookie (Depends on Target App)', expired: false };
  }
  const diffMs = new Date(profile.expiresAt).getTime() - Date.now();
  if (diffMs <= 0) {
    return { text: 'Expired', expired: true };
  }
  const mins = Math.round(diffMs / 60_000);
  if (mins < 60) return { text: `Expires in ~${mins}m`, expired: false };
  const hours = Math.round(mins / 60);
  if (hours < 48) return { text: `Expires in ~${hours}h`, expired: false };
  const days = Math.round(hours / 24);
  return { text: `Expires in ~${days}d`, expired: false };
}

const DEFAULT_MODEL_BY_PROVIDER: Record<string, string> = {
  none: '',
  gemini: 'gemini-2.5-flash',
  openai: 'gpt-4o-mini',
  anthropic: 'claude-3-5-sonnet-latest',
};

export default function DashboardPage() {
  const router = useRouter();
  const [scans, setScans] = useState<ScanSummary[]>([]);
  const [authProfiles, setAuthProfiles] = useState<AuthProfileSummary[]>([]);

  // Launcher state (true empty placeholders where user types custom values)
  const [targetUrl, setTargetUrl] = useState('');
  const [maxPages, setMaxPages] = useState('');
  const [maxStatesPerPage, setMaxStatesPerPage] = useState('');
  const [screenReaderMode, setScreenReaderMode] = useState<'virtual_sr' | 'real_nvda' | 'both'>('virtual_sr');
  const [safeModeEnabled, setSafeModeEnabled] = useState(true);
  const [includeBestPractices, setIncludeBestPractices] = useState(false);

  // AI settings
  const [aiProvider, setAiProvider] = useState<'none' | 'gemini' | 'openai' | 'anthropic'>('none');
  const [aiModel, setAiModel] = useState('');
  const [aiApiKey, setAiApiKey] = useState('');

  // Auth profile & inline storageState / form login
  const [selectedAuthProfileId, setSelectedAuthProfileId] = useState('');
  const [authSubTab, setAuthSubTab] = useState<'live' | 'form' | 'json'>('live');
  const [showLiveAuthModal, setShowLiveAuthModal] = useState(false);
  const [inlineStorageStateJson, setInlineStorageStateJson] = useState('');
  const [formLoginUrl, setFormLoginUrl] = useState('');
  const [formUsername, setFormUsername] = useState('');
  const [formPassword, setFormPassword] = useState('');
  const [formPostLoginPattern, setFormPostLoginPattern] = useState('');
  const [formProfileName, setFormProfileName] = useState('');
  const [formRoleLabel, setFormRoleLabel] = useState('');
  const [showNewProfileForm, setShowNewProfileForm] = useState(false);
  const [newProfileName, setNewProfileName] = useState('');
  const [newProfileRole, setNewProfileRole] = useState('');

  // WCAG 2.2 Criteria selector (all 55 selected by default)
  const [selectedCriteria, setSelectedCriteria] = useState<string[]>(ALL_CRITERIA_IDS);
  const [showCriteriaPicker, setShowCriteriaPicker] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [maxStoredScans, setMaxStoredScans] = useState(20);

  const criteriaByPrinciple = useMemo(() => {
    const grouped: Record<WcagPrinciple, typeof WCAG_22_AA_CATALOG> = {
      Perceivable: [],
      Operable: [],
      Understandable: [],
      Robust: [],
    };
    for (const c of WCAG_22_AA_CATALOG) {
      grouped[c.principle].push(c);
    }
    return grouped;
  }, []);

  async function loadDashboardData() {
    try {
      const [scansRes, authRes, healthRes] = await Promise.all([
        fetch(`${API_URL}/api/scans`),
        fetch(`${API_URL}/api/auth-profiles`),
        fetch(`${API_URL}/health`),
      ]);
      if (scansRes.ok) setScans(await scansRes.json());
      if (authRes.ok) setAuthProfiles(await authRes.json());
      if (healthRes.ok) {
        const health = (await healthRes.json()) as { maxStoredScans?: number };
        if (typeof health.maxStoredScans === 'number' && health.maxStoredScans > 0) {
          setMaxStoredScans(health.maxStoredScans);
        }
      }
    } catch {
      // API may not be reachable yet
    }
  }

  useEffect(() => {
    loadDashboardData();
    const timer = setInterval(loadDashboardData, 4000);
    return () => clearInterval(timer);
  }, []);

  function toggleCriterion(id: string) {
    setSelectedCriteria((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  function applyCriteriaPreset(preset: 'all' | 'level_a' | 'level_aa' | 'wcag22_new' | 'keyboard_focus' | 'none') {
    if (preset === 'all') setSelectedCriteria(ALL_CRITERIA_IDS);
    else if (preset === 'level_a') setSelectedCriteria(WCAG_22_AA_CATALOG.filter((c) => c.level === 'A').map((c) => c.id));
    else if (preset === 'level_aa') setSelectedCriteria(WCAG_22_AA_CATALOG.filter((c) => c.level === 'AA').map((c) => c.id));
    else if (preset === 'wcag22_new') setSelectedCriteria(WCAG_22_AA_CATALOG.filter((c) => c.newIn22).map((c) => c.id));
    else if (preset === 'keyboard_focus') {
      setSelectedCriteria(['2.1.1', '2.1.2', '2.1.4', '2.4.1', '2.4.3', '2.4.7', '2.4.11', '2.5.3', '2.5.8', '3.2.1', '3.2.2', '4.1.2', '4.1.3']);
    } else setSelectedCriteria([]);
  }

  async function handleSaveAuthProfile() {
    if (!newProfileName.trim() || !inlineStorageStateJson.trim()) {
      setStatusMessage('Provide both a Profile Name and storageState JSON to save.');
      return;
    }
    const res = await fetch(`${API_URL}/api/auth-profiles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetUrl: targetUrl.trim() || 'https://app.example.com',
        name: newProfileName.trim(),
        roleLabel: newProfileRole.trim() || 'Authenticated User',
        authMode: 'storage_state',
        storageStateJson: inlineStorageStateJson.trim(),
      }),
    });
    if (res.ok) {
      const created = (await res.json()) as AuthProfileSummary;
      setSelectedAuthProfileId(created.id);
      setInlineStorageStateJson('');
      setNewProfileName('');
      setNewProfileRole('');
      setShowNewProfileForm(false);
      setStatusMessage(`Saved encrypted auth profile "${created.name}".`);
      await loadDashboardData();
    }
  }

  async function handleSaveFormAuthProfile() {
    if (!formLoginUrl.trim() || !formUsername.trim() || !formPassword.trim()) {
      setStatusMessage('Provide Login URL, Username, and Password to save a Form Login profile.');
      return;
    }
    const res = await fetch(`${API_URL}/api/auth-profiles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetUrl: targetUrl.trim() || formLoginUrl.trim(),
        name: formProfileName.trim() || new URL(formLoginUrl.trim()).hostname,
        roleLabel: formRoleLabel.trim() || 'Staging QA User',
        authMode: 'login_script',
        username: formUsername,
        password: formPassword,
        loginConfig: {
          loginUrl: formLoginUrl.trim(),
          postLoginUrlPattern: formPostLoginPattern.trim() || undefined,
        },
      }),
    });
    if (res.ok) {
      const created = (await res.json()) as AuthProfileSummary;
      setSelectedAuthProfileId(created.id);
      setFormPassword('');
      setStatusMessage(`Saved encrypted Form Login profile "${created.name}".`);
      await loadDashboardData();
    }
  }

  async function handleDeleteAuthProfile(profileId: string) {
    const res = await fetch(`${API_URL}/api/auth-profiles/${profileId}`, { method: 'DELETE' });
    if (res.ok) {
      setAuthProfiles((prev) => prev.filter((p) => p.id !== profileId));
      if (selectedAuthProfileId === profileId) {
        setSelectedAuthProfileId('');
      }
      setStatusMessage('Removed saved auth session.');
    }
  }

  async function handleDeleteScan(scanId: string) {
    if (!window.confirm('Delete this scan report and its screenshots permanently?')) return;
    const res = await fetch(`${API_URL}/api/scans/${scanId}`, { method: 'DELETE' });
    if (res.ok) {
      setScans((prev) => prev.filter((s) => s.id !== scanId));
      setStatusMessage(`Deleted report ${scanId}.`);
    }
  }

  async function handleStartScan(e: React.FormEvent) {
    e.preventDefault();
    if (!targetUrl.trim()) {
      setStatusMessage('Please enter a target website URL.');
      return;
    }
    if (selectedCriteria.length === 0) {
      setStatusMessage('Select at least one WCAG 2.2 criterion (or click "All 55 (Default)").');
      return;
    }
    setSubmitting(true);
    setStatusMessage(null);
    const parsedMaxPages = maxPages.trim()
      ? Math.max(1, Math.min(50, Number.parseInt(maxPages, 10) || 3))
      : 3;
    const parsedMaxStates = maxStatesPerPage.trim()
      ? Math.max(0, Math.min(25, Number.parseInt(maxStatesPerPage, 10) || 8))
      : 8;
    try {
      const res = await fetch(`${API_URL}/api/scans`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetUrl: targetUrl.trim(),
          maxPages: parsedMaxPages,
          maxInteractiveStatesPerPage: parsedMaxStates,
          includeBestPractices,
          selectedWcagCriteria: selectedCriteria,
          screenReaderMode,
          safeModeEnabled,
          aiProvider,
          aiModel: aiModel.trim() || undefined,
          aiApiKey: aiApiKey.trim() || undefined,
          redactPii: true,
          authProfileId: selectedAuthProfileId || undefined,
          inlineStorageStateJson: !selectedAuthProfileId && inlineStorageStateJson.trim()
            ? inlineStorageStateJson.trim()
            : undefined,
        }),
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(errBody?.error || 'Failed to queue scan');
      }
      const data = (await res.json()) as { scanId: string };
      setStatusMessage(`Scan ${data.scanId} queued! Opening live progress logs...`);
      router.push(`/scans/${data.scanId}`);
    } catch (err) {
      setStatusMessage(`Error: ${(err as Error).message}`);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-8">
      <section aria-labelledby="launcher-heading" className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 id="launcher-heading" className="text-2xl font-bold text-slate-900">
              Launch Authenticated WCAG 2.2 AA &amp; NVDA Audit
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Scans DOM rules, keyboard navigation, dropdowns/modals, focus visibility (2.4.7 / 2.4.11), 400% reflow, Virtual SR / NVDA speech, and optional Vision AI.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                setMaxPages('20');
                setMaxStatesPerPage('8');
                setSafeModeEnabled(true);
                applyCriteriaPreset('all');
              }}
              className="rounded-lg border border-blue-300 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-800 hover:bg-blue-100"
            >
              Preset: Full App Auto-Crawl (20 Templates)
            </button>
            <button
              type="button"
              onClick={() => {
                setMaxPages('1');
                setMaxStatesPerPage('5');
                applyCriteriaPreset('all');
              }}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              Preset: Quick 1-Page
            </button>
            <button
              type="button"
              onClick={() => {
                setMaxPages('5');
                setMaxStatesPerPage('10');
                setSafeModeEnabled(true);
                applyCriteriaPreset('all');
              }}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              Preset: Multi-Page Safe Crawl
            </button>
            <button
              type="button"
              onClick={() => {
                setMaxPages('3');
                applyCriteriaPreset('keyboard_focus');
              }}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              Preset: Keyboard &amp; Focus Only
            </button>
          </div>
        </div>

        <form onSubmit={handleStartScan} className="mt-6 grid grid-cols-1 gap-5 md:grid-cols-2">
          <div className="md:col-span-2">
            <label htmlFor="target-url" className="block text-sm font-semibold text-slate-800">
              Target Website or Authenticated App URL
            </label>
            <input
              id="target-url"
              type="url"
              required
              value={targetUrl}
              onChange={(e) => setTargetUrl(e.target.value)}
              placeholder="https://app.yourcompany.com/dashboard"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm placeholder:text-slate-400"
            />
          </div>

          <div>
            <label htmlFor="max-pages" className="block text-sm font-semibold text-slate-800">
              Max Pages to Crawl
            </label>
            <input
              id="max-pages"
              type="text"
              inputMode="numeric"
              value={maxPages}
              onChange={(e) => setMaxPages(e.target.value.replace(/[^0-9]/g, ''))}
              placeholder="3 (default, max 50)"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm placeholder:text-slate-400"
            />
          </div>

          <div>
            <label htmlFor="max-states" className="block text-sm font-semibold text-slate-800">
              Interactive States per Page (Dropdowns / Tabs / Modals)
            </label>
            <input
              id="max-states"
              type="text"
              inputMode="numeric"
              value={maxStatesPerPage}
              onChange={(e) => setMaxStatesPerPage(e.target.value.replace(/[^0-9]/g, ''))}
              placeholder="8 (default, max 25)"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm placeholder:text-slate-400"
            />
          </div>

          <div>
            <label htmlFor="sr-mode" className="block text-sm font-semibold text-slate-800">
              Screen Reader / NVDA Mode
            </label>
            <select
              id="sr-mode"
              value={screenReaderMode}
              onChange={(e) => setScreenReaderMode(e.target.value as 'virtual_sr' | 'real_nvda' | 'both')}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="virtual_sr">Virtual Screen Reader + AXTree (Linux/macOS)</option>
              <option value="real_nvda">Real Windows NVDA (@guidepup/playwright)</option>
              <option value="both">Dual Mode (Virtual SR + Windows NVDA)</option>
            </select>
          </div>

          <div>
            <label htmlFor="ai-provider" className="block text-sm font-semibold text-slate-800">
              AI Auditor Engine (Tier 4 Vision &amp; Semantics, PII Redacted)
            </label>
            <select
              id="ai-provider"
              value={aiProvider}
              onChange={(e) => setAiProvider(e.target.value as 'none' | 'gemini' | 'openai' | 'anthropic')}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="none">Deterministic Only (No AI API calls)</option>
              <option value="gemini">Google Gemini (Default: gemini-2.5-flash)</option>
              <option value="openai">OpenAI (Default: gpt-4o-mini)</option>
              <option value="anthropic">Anthropic Claude (Default: claude-3-5-sonnet-latest)</option>
            </select>
          </div>

          {aiProvider !== 'none' && (
            <>
              <div>
                <label htmlFor="ai-model" className="block text-sm font-semibold text-slate-800">
                  AI Model Name (Optional Override)
                </label>
                <input
                  id="ai-model"
                  type="text"
                  value={aiModel}
                  onChange={(e) => setAiModel(e.target.value)}
                  placeholder={DEFAULT_MODEL_BY_PROVIDER[aiProvider]}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm placeholder:text-slate-400"
                />
              </div>

              <div>
                <label htmlFor="ai-key" className="block text-sm font-semibold text-slate-800">
                  BYOK AI API Key (Optional)
                </label>
                <input
                  id="ai-key"
                  type="password"
                  value={aiApiKey}
                  onChange={(e) => setAiApiKey(e.target.value)}
                  placeholder="Leave blank to use server .env API key"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm placeholder:text-slate-400"
                />
              </div>
            </>
          )}

          {/* Authenticated Session Picker (Extension-Free) */}
          <div className="md:col-span-2 rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="auth-profile" className="text-sm font-semibold text-slate-800">
                Authenticated Website Session (No Browser Extension Needed)
              </label>
              <button
                type="button"
                onClick={() => setShowLiveAuthModal(true)}
                className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
              >
                + Connect App via Live Browser (SSO / MFA)
              </button>
            </div>

            {authProfiles.length > 0 && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    id="auth-profile"
                    value={selectedAuthProfileId}
                    onChange={(e) => setSelectedAuthProfileId(e.target.value)}
                    className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="">Public / Configure New Session Below</option>
                    {authProfiles.map((p) => {
                      const exp = getAuthExpiryLabel(p);
                      return (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.roleLabel} · {exp.text})
                        </option>
                      );
                    })}
                  </select>
                  {selectedAuthProfileId && (
                    <button
                      type="button"
                      onClick={() => handleDeleteAuthProfile(selectedAuthProfileId)}
                      className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs font-semibold text-red-800 hover:bg-red-100"
                    >
                      Remove Selected Session
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap gap-2">
                  {authProfiles.map((p) => {
                    const exp = getAuthExpiryLabel(p);
                    return (
                      <div
                        key={p.id}
                        className={`flex items-center gap-2 rounded-lg border px-2.5 py-1 text-xs ${
                          exp.expired ? 'border-red-200 bg-red-50 text-red-900' : 'border-slate-200 bg-white text-slate-700'
                        }`}
                      >
                        <span className="font-semibold">{p.name}</span>
                        <span className={exp.expired ? 'font-bold text-red-700' : 'text-slate-500'}>
                          ({exp.text})
                        </span>
                        <button
                          type="button"
                          aria-label={`Remove auth session ${p.name}`}
                          onClick={() => handleDeleteAuthProfile(p.id)}
                          className="font-bold text-red-700 hover:underline"
                        >
                          Remove
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {!selectedAuthProfileId && (
              <div className="space-y-3">
                <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setAuthSubTab('live')}
                    className={`rounded px-2.5 py-1 font-semibold ${authSubTab === 'live' ? 'bg-blue-700 text-white' : 'bg-white text-slate-700'}`}
                  >
                    Live Cloud Browser (SSO / MFA)
                  </button>
                  <button
                    type="button"
                    onClick={() => setAuthSubTab('form')}
                    className={`rounded px-2.5 py-1 font-semibold ${authSubTab === 'form' ? 'bg-blue-700 text-white' : 'bg-white text-slate-700'}`}
                  >
                    Staging Form Login (Auto-Detect)
                  </button>
                  <button
                    type="button"
                    onClick={() => setAuthSubTab('json')}
                    className={`rounded px-2.5 py-1 font-semibold ${authSubTab === 'json' ? 'bg-blue-700 text-white' : 'bg-white text-slate-700'}`}
                  >
                    CLI / storageState JSON
                  </button>
                </div>

                {authSubTab === 'live' && (
                  <p className="text-xs text-slate-600">
                    Click <strong>+ Connect App via Live Browser</strong> above to sign into any SSO, Okta, Google, or MFA-protected app right inside A11yScope—no browser extension or CLI required.
                  </p>
                )}

                {authSubTab === 'form' && (
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <input
                      type="url"
                      value={formLoginUrl}
                      onChange={(e) => setFormLoginUrl(e.target.value)}
                      placeholder="Login URL (e.g. https://staging.app.com/login)"
                      className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
                    />
                    <input
                      type="text"
                      value={formPostLoginPattern}
                      onChange={(e) => setFormPostLoginPattern(e.target.value)}
                      placeholder="Post-login URL keyword (optional, e.g. dashboard)"
                      className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
                    />
                    <input
                      type="text"
                      value={formUsername}
                      onChange={(e) => setFormUsername(e.target.value)}
                      placeholder="Test account email / username"
                      className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
                    />
                    <input
                      type="password"
                      value={formPassword}
                      onChange={(e) => setFormPassword(e.target.value)}
                      placeholder="Test account password (AES-256 encrypted)"
                      className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
                    />
                    <input
                      type="text"
                      value={formProfileName}
                      onChange={(e) => setFormProfileName(e.target.value)}
                      placeholder="Profile name (e.g. Staging QA)"
                      className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
                    />
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={formRoleLabel}
                        onChange={(e) => setFormRoleLabel(e.target.value)}
                        placeholder="Role (e.g. Standard User)"
                        className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
                      />
                      <button
                        type="button"
                        onClick={handleSaveFormAuthProfile}
                        className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-900"
                      >
                        Save Form Login
                      </button>
                    </div>
                  </div>
                )}

                {authSubTab === 'json' && (
                  <div className="space-y-2">
                    <textarea
                      id="storage-state"
                      rows={2}
                      value={inlineStorageStateJson}
                      onChange={(e) => setInlineStorageStateJson(e.target.value)}
                      placeholder='Optional: paste Playwright storageState JSON captured via "npm run scan:cli -- login --url ..."'
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs placeholder:text-slate-400"
                    />
                    <button
                      type="button"
                      onClick={() => setShowNewProfileForm((v) => !v)}
                      className="text-xs font-semibold text-blue-700 underline"
                    >
                      {showNewProfileForm ? 'Hide Save Profile Form' : '+ Save JSON as Reusable Profile'}
                    </button>
                    {showNewProfileForm && (
                      <div className="grid grid-cols-1 gap-3 pt-1 md:grid-cols-3">
                        <input
                          type="text"
                          value={newProfileName}
                          onChange={(e) => setNewProfileName(e.target.value)}
                          placeholder="Profile name (e.g. Staging Admin)"
                          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
                        />
                        <input
                          type="text"
                          value={newProfileRole}
                          onChange={(e) => setNewProfileRole(e.target.value)}
                          placeholder="Role label (e.g. Admin)"
                          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
                        />
                        <button
                          type="button"
                          onClick={handleSaveAuthProfile}
                          className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-900"
                        >
                          Encrypt &amp; Save Profile
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Toggles: Best Practices (OFF by default) & Safe-Mode */}
          <div className="md:col-span-2 flex flex-col gap-3 rounded-lg border border-slate-200 p-4">
            <div className="flex items-center justify-between gap-4">
              <div>
                <label htmlFor="best-practices-toggle" className="text-sm font-semibold text-slate-800">
                  Include Best Practices (non-WCAG advisory rules)
                </label>
                <p className="text-xs text-slate-500">
                  Turned OFF by default so reports strictly reflect official WCAG 2.2 Level A &amp; AA criteria.
                </p>
              </div>
              <input
                id="best-practices-toggle"
                type="checkbox"
                checked={includeBestPractices}
                onChange={(e) => setIncludeBestPractices(e.target.checked)}
                className="h-5 w-5 rounded border-slate-300"
              />
            </div>

            <div className="flex items-center justify-between gap-4 border-t border-slate-100 pt-3">
              <div>
                <label htmlFor="safe-mode" className="text-sm font-semibold text-slate-800">
                  Safe-Mode Guardrails (Authenticated Apps)
                </label>
                <p className="text-xs text-slate-500">
                  Blocks DELETE/PATCH/PUT requests and destructive buttons (delete, remove, checkout, logout).
                </p>
              </div>
              <input
                id="safe-mode"
                type="checkbox"
                checked={safeModeEnabled}
                onChange={(e) => setSafeModeEnabled(e.target.checked)}
                className="h-5 w-5 rounded border-slate-300"
              />
            </div>
          </div>

          {/* WCAG 2.2 Criteria Picker */}
          <div className="md:col-span-2 rounded-lg border border-slate-200 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <span className="text-sm font-semibold text-slate-800">
                  WCAG 2.2 Criteria Scope:{' '}
                  <strong className="text-blue-700">{selectedCriteria.length} / 55 selected</strong>
                </span>
                <p className="text-xs text-slate-500">
                  All 55 Level A &amp; AA criteria are selected by default. Customize below to run targeted audits.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCriteriaPicker((v) => !v)}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100"
              >
                {showCriteriaPicker ? 'Hide WCAG Criteria' : 'Customize WCAG Criteria'}
              </button>
            </div>

            {showCriteriaPicker && (
              <div className="mt-4 space-y-4 border-t border-slate-200 pt-4">
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => applyCriteriaPreset('all')} className="rounded bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-800">
                    All 55 (Default)
                  </button>
                  <button type="button" onClick={() => applyCriteriaPreset('level_a')} className="rounded bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700">
                    Level A Only (31)
                  </button>
                  <button type="button" onClick={() => applyCriteriaPreset('level_aa')} className="rounded bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700">
                    Level AA Only (24)
                  </button>
                  <button type="button" onClick={() => applyCriteriaPreset('wcag22_new')} className="rounded bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700">
                    New in WCAG 2.2 (6)
                  </button>
                  <button type="button" onClick={() => applyCriteriaPreset('keyboard_focus')} className="rounded bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700">
                    Keyboard &amp; Focus
                  </button>
                  <button type="button" onClick={() => applyCriteriaPreset('none')} className="rounded bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-800">
                    Clear All
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {PRINCIPLES.map((principle) => (
                    <fieldset key={principle} className="rounded-lg border border-slate-200 p-3">
                      <legend className="px-1 text-xs font-bold uppercase text-slate-700">
                        {principle}
                      </legend>
                      <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
                        {criteriaByPrinciple[principle].map((c) => (
                          <label key={c.id} className="flex items-start gap-2 text-xs text-slate-700">
                            <input
                              type="checkbox"
                              checked={selectedCriteria.includes(c.id)}
                              onChange={() => toggleCriterion(c.id)}
                              className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300"
                            />
                            <span>
                              <strong>{c.id}</strong> {c.name}{' '}
                              <span className="text-slate-500">({c.level}{c.newIn22 ? ', 2.2' : ''})</span>
                            </span>
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  ))}
                </div>
              </div>
            )}
          </div>

          {scans.length >= maxStoredScans && (
            <div
              role="alert"
              className="md:col-span-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
            >
              <strong>Storage cap reached ({scans.length}/{maxStoredScans} scans).</strong>{' '}
              Delete an unnecessary scan in <em>Recent Accessibility Audits</em> below to launch a new audit.
            </div>
          )}

          <div className="md:col-span-2 flex flex-wrap items-center gap-4">
            <button
              type="submit"
              disabled={submitting || scans.length >= maxStoredScans}
              className="rounded-lg bg-blue-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
            >
              {submitting ? 'Queuing Scan...' : `Run WCAG 2.2 Audit (${selectedCriteria.length} Criteria)`}
            </button>
            {statusMessage && (
              <p role="status" aria-live="polite" className="text-sm font-medium text-blue-800">
                {statusMessage}
              </p>
            )}
          </div>
        </form>
      </section>

      <section aria-labelledby="history-heading" className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="history-heading" className="text-lg font-bold text-slate-900">
            Recent Accessibility Audits
          </h2>
          <span
            className={`rounded-full px-3 py-1 text-xs font-semibold ${
              scans.length >= maxStoredScans
                ? 'bg-amber-100 text-amber-900'
                : 'bg-slate-100 text-slate-700'
            }`}
          >
            Stored: {scans.length} / {maxStoredScans}
          </span>
        </div>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-slate-600">
                <th className="py-2 pr-4">Target</th>
                <th className="py-2 pr-4">Status</th>
                <th className="py-2 pr-4">Score</th>
                <th className="py-2 pr-4">Pages / States</th>
                <th className="py-2 pr-4">Actions</th>
              </tr>
            </thead>
            <tbody>
              {scans.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-slate-500">
                    No scans yet. Enter any URL above and launch your first audit.
                  </td>
                </tr>
              ) : (
                scans.map((scan) => (
                  <tr key={scan.id} className="border-b border-slate-100">
                    <td className="py-3 pr-4 font-medium text-slate-900">{scan.targetUrl}</td>
                    <td className="py-3 pr-4">
                      <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-semibold uppercase">
                        {scan.status}
                      </span>
                    </td>
                    <td className="py-3 pr-4 font-bold text-blue-700">
                      {scan.score !== null ? `${scan.score}/100` : '—'}
                    </td>
                    <td className="py-3 pr-4 text-slate-600">
                      {scan.pagesScanned} pages / {scan.statesExplored} states
                    </td>
                    <td className="py-3 pr-4">
                      <div className="flex items-center gap-3">
                        <Link href={`/scans/${scan.id}`} className="font-semibold text-blue-700 underline">
                          View Report
                        </Link>
                        <button
                          type="button"
                          onClick={() => handleDeleteScan(scan.id)}
                          className="text-xs font-semibold text-red-700 hover:underline"
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
      <LiveAuthModal
        isOpen={showLiveAuthModal}
        defaultUrl={targetUrl}
        onClose={() => setShowLiveAuthModal(false)}
        onCaptured={(profile) => {
          setSelectedAuthProfileId(profile.id);
          setStatusMessage(`Captured & encrypted live session "${profile.name}"! Ready to scan.`);
          void loadDashboardData();
        }}
      />
    </div>
  );
}

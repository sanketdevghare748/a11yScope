'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { WCAG_22_AA_CATALOG, type WcagPrinciple } from '@a11yscope/shared';
import LiveAuthModal from '../components/LiveAuthModal';
import { getApiUrl } from '../lib/api-url';
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  ChevronDownIcon,
  GlobeIcon,
  KeyIcon,
  LockIcon,
  PlayIcon,
  SearchIcon,
  ShieldCheckIcon,
  SparklesIcon,
  TrashIcon,
  XIcon,
} from '../components/Icons';
import { ConfirmDialog, ScanStatusBadge, getScoreColors } from '../components/UiPrimitives';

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
  completedAt?: string | null;
  authProfile?: { name: string; roleLabel: string } | null;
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
    return { text: 'Auto-Login', expired: false };
  }
  if (!profile.expiresAt) {
    return { text: 'Session Cookie', expired: false };
  }
  const diffMs = new Date(profile.expiresAt).getTime() - Date.now();
  if (diffMs <= 0) {
    return { text: 'Expired', expired: true };
  }
  const mins = Math.round(diffMs / 60_000);
  if (mins < 60) return { text: `~${mins}m left`, expired: false };
  const hours = Math.round(mins / 60);
  if (hours < 48) return { text: `~${hours}h left`, expired: false };
  const days = Math.round(hours / 24);
  return { text: `~${days}d left`, expired: false };
}

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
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
  const [maxStoredScans, setMaxStoredScans] = useState(20);

  // Audit Studio state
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

  // Auth Vault state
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

  // WCAG scope picker
  const [selectedCriteria, setSelectedCriteria] = useState<string[]>(ALL_CRITERIA_IDS);
  const [showCriteriaPicker, setShowCriteriaPicker] = useState(false);

  // History filters & feedback
  const [historySearch, setHistorySearch] = useState('');
  const [historyStatusFilter, setHistoryStatusFilter] = useState<'all' | 'completed' | 'running' | 'failed'>('all');
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ScanSummary | null>(null);
  const [deletingScan, setDeletingScan] = useState(false);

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
    const api = getApiUrl();
    try {
      const [scansRes, authRes, healthRes] = await Promise.all([
        fetch(`${api}/api/scans`),
        fetch(`${api}/api/auth-profiles`),
        fetch(`${api}/health`),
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
    void loadDashboardData();
    const timer = setInterval(() => {
      void loadDashboardData();
    }, 4000);
    return () => clearInterval(timer);
  }, []);

  const kpis = useMemo(() => {
    const completed = scans.filter((s) => s.status === 'completed' && typeof s.score === 'number');
    const avgScore =
      completed.length > 0
        ? Math.round(completed.reduce((acc, s) => acc + (s.score || 0), 0) / completed.length)
        : null;
    const activeCount = scans.filter((s) => s.status === 'running' || s.status === 'queued').length;
    const quotaPct = Math.min(100, Math.round((scans.length / Math.max(1, maxStoredScans)) * 100));
    return { avgScore, activeCount, quotaPct };
  }, [scans, maxStoredScans]);

  const filteredScans = useMemo(() => {
    return scans.filter((scan) => {
      if (historyStatusFilter === 'running' && scan.status !== 'running' && scan.status !== 'queued') return false;
      if (historyStatusFilter === 'completed' && scan.status !== 'completed') return false;
      if (historyStatusFilter === 'failed' && scan.status !== 'failed') return false;
      if (historySearch.trim()) {
        const q = historySearch.trim().toLowerCase();
        const matchesUrl = scan.targetUrl.toLowerCase().includes(q);
        const matchesAuth = scan.authProfile?.name.toLowerCase().includes(q);
        if (!matchesUrl && !matchesAuth) return false;
      }
      return true;
    });
  }, [scans, historySearch, historyStatusFilter]);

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
      setNotice({ kind: 'error', text: 'Provide both a Profile Name and storageState JSON to save.' });
      return;
    }
    const res = await fetch(`${getApiUrl()}/api/auth-profiles`, {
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
      setNotice({ kind: 'info', text: `Encrypted and saved session "${created.name}".` });
      await loadDashboardData();
    } else {
      setNotice({ kind: 'error', text: 'Failed to save storageState session.' });
    }
  }

  async function handleSaveFormAuthProfile() {
    if (!formLoginUrl.trim() || !formUsername.trim() || !formPassword.trim()) {
      setNotice({ kind: 'error', text: 'Provide Login URL, Username, and Password to save a Form Login profile.' });
      return;
    }
    try {
      const parsedName = formProfileName.trim() || new URL(formLoginUrl.trim()).hostname;
      const res = await fetch(`${getApiUrl()}/api/auth-profiles`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetUrl: targetUrl.trim() || formLoginUrl.trim(),
          name: parsedName,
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
        setNotice({ kind: 'info', text: `Encrypted and saved auto-login profile "${created.name}".` });
        await loadDashboardData();
      } else {
        setNotice({ kind: 'error', text: 'Could not save form login profile.' });
      }
    } catch {
      setNotice({ kind: 'error', text: 'Enter a valid Login URL (including https://).' });
    }
  }

  async function handleDeleteAuthProfile(profileId: string) {
    const res = await fetch(`${getApiUrl()}/api/auth-profiles/${profileId}`, { method: 'DELETE' });
    if (res.ok) {
      setAuthProfiles((prev) => prev.filter((p) => p.id !== profileId));
      if (selectedAuthProfileId === profileId) {
        setSelectedAuthProfileId('');
      }
      setNotice({ kind: 'info', text: 'Removed saved auth session.' });
    }
  }

  async function confirmDeleteScan() {
    if (!deleteTarget) return;
    setDeletingScan(true);
    try {
      const res = await fetch(`${getApiUrl()}/api/scans/${deleteTarget.id}`, { method: 'DELETE' });
      if (res.ok) {
        setScans((prev) => prev.filter((s) => s.id !== deleteTarget.id));
        setNotice({ kind: 'info', text: `Deleted audit for ${deleteTarget.targetUrl}.` });
      } else {
        setNotice({ kind: 'error', text: 'Failed to delete scan report.' });
      }
    } finally {
      setDeletingScan(false);
      setDeleteTarget(null);
    }
  }

  async function handleStartScan(e: React.FormEvent) {
    e.preventDefault();
    if (!targetUrl.trim()) {
      setNotice({ kind: 'error', text: 'Please enter a target website URL.' });
      return;
    }
    if (selectedCriteria.length === 0) {
      setNotice({ kind: 'error', text: 'Select at least one WCAG 2.2 criterion (or choose All 55).' });
      return;
    }
    setSubmitting(true);
    setNotice(null);
    const parsedMaxPages = maxPages.trim()
      ? Math.max(1, Math.min(50, Number.parseInt(maxPages, 10) || 3))
      : 3;
    const parsedMaxStates = maxStatesPerPage.trim()
      ? Math.max(0, Math.min(25, Number.parseInt(maxStatesPerPage, 10) || 8))
      : 8;

    try {
      const res = await fetch(`${getApiUrl()}/api/scans`, {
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
      router.push(`/scans/${data.scanId}`);
    } catch (err) {
      setNotice({ kind: 'error', text: (err as Error).message });
    } finally {
      setSubmitting(false);
    }
  }

  const quotaFull = scans.length >= maxStoredScans;
  const quotaBarColor = quotaFull
    ? 'bg-red-600'
    : kpis.quotaPct >= 80
      ? 'bg-amber-500'
      : 'bg-blue-600';

  return (
    <div className="space-y-8">
      {/* Page Title & Workspace Summary KPIs */}
      <section aria-label="Workspace Overview" className="space-y-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">
              Accessibility Compliance Workspace
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Launch authenticated multi-page WCAG 2.2 AA, keyboard focus, interactive state, and NVDA/AXTree audits.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setMaxPages('1');
                setMaxStatesPerPage('5');
                applyCriteriaPreset('all');
              }}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-2xs hover:bg-slate-50"
            >
              Quick 1-Page
            </button>
            <button
              type="button"
              onClick={() => {
                setMaxPages('5');
                setMaxStatesPerPage('10');
                setSafeModeEnabled(true);
                applyCriteriaPreset('all');
              }}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-2xs hover:bg-slate-50"
            >
              Multi-Page Safe Crawl
            </button>
            <button
              type="button"
              onClick={() => {
                setMaxPages('20');
                setMaxStatesPerPage('8');
                setSafeModeEnabled(true);
                applyCriteriaPreset('all');
              }}
              className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-800 hover:bg-blue-100"
            >
              Full App (20 Templates)
            </button>
            <button
              type="button"
              onClick={() => {
                setMaxPages('3');
                applyCriteriaPreset('keyboard_focus');
              }}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-2xs hover:bg-slate-50"
            >
              Keyboard &amp; Focus
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
              <span>REPORT STORAGE QUOTA</span>
              <span className="tabular-nums text-slate-700">{kpis.quotaPct}%</span>
            </div>
            <div className="mt-2 flex items-baseline gap-1.5">
              <span className="text-2xl font-bold tabular-nums text-slate-900">{scans.length}</span>
              <span className="text-sm font-medium text-slate-500">/ {maxStoredScans} audits</span>
            </div>
            <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
              <div className={`h-full rounded-full transition-all ${quotaBarColor}`} style={{ width: `${kpis.quotaPct}%` }} />
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs">
            <div className="text-xs font-semibold text-slate-500">AVERAGE READINESS SCORE</div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className={`text-2xl font-bold tabular-nums ${getScoreColors(kpis.avgScore).text}`}>
                {kpis.avgScore !== null ? `${kpis.avgScore}/100` : '—'}
              </span>
              <span className="text-xs font-medium text-slate-500">
                {getScoreColors(kpis.avgScore).label}
              </span>
            </div>
            <p className="mt-2 text-xs text-slate-500">Across completed audits in workspace</p>
          </div>

          <div className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs">
            <div className="text-xs font-semibold text-slate-500">ACTIVE WORKER QUEUE</div>
            <div className="mt-2 flex items-center gap-2">
              <span className="text-2xl font-bold tabular-nums text-slate-900">{kpis.activeCount}</span>
              {kpis.activeCount > 0 ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2 py-0.5 text-xs font-semibold text-blue-700">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-blue-600" />
                  Scanning now
                </span>
              ) : (
                <span className="text-xs text-slate-500">Idle &amp; ready</span>
              )}
            </div>
            <p className="mt-2 text-xs text-slate-500">Isolated headless Chromium per job</p>
          </div>

          <div className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs">
            <div className="text-xs font-semibold text-slate-500">ENCRYPTED AUTH VAULT</div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-2xl font-bold tabular-nums text-slate-900">{authProfiles.length}</span>
              <span className="text-xs font-medium text-slate-500">saved session(s)</span>
            </div>
            <p className="mt-2 text-xs text-slate-500">AES-256-GCM cookies &amp; auto-login</p>
          </div>
        </div>
      </section>

      {notice && (
        <div
          role={notice.kind === 'error' ? 'alert' : 'status'}
          aria-live="polite"
          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm font-medium ${
            notice.kind === 'error'
              ? 'border-red-200 bg-red-50 text-red-900'
              : 'border-blue-200 bg-blue-50 text-blue-900'
          }`}
        >
          <span className="flex items-center gap-2">
            {notice.kind === 'error' ? (
              <AlertTriangleIcon className="h-4 w-4 shrink-0" />
            ) : (
              <CheckCircleIcon className="h-4 w-4 shrink-0" />
            )}
            {notice.text}
          </span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="Dismiss message"
            className="rounded p-1 hover:bg-black/5"
          >
            <XIcon className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Main Split Workspace: Left Audit Studio (7 cols) + Right Auth Vault (5 cols) */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Audit Configuration Studio */}
        <section
          aria-labelledby="launcher-heading"
          className="rounded-2xl border border-slate-200/90 bg-white p-6 shadow-xs lg:col-span-7"
        >
          <div className="flex items-center justify-between border-b border-slate-100 pb-4">
            <div className="flex items-center gap-2.5">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-50 text-blue-700">
                <PlayIcon className="h-4 w-4" />
              </span>
              <div>
                <h2 id="launcher-heading" className="text-base font-bold text-slate-950">
                  New Audit Configuration
                </h2>
                <p className="text-xs text-slate-500">Configure target URL, crawl depth, engines &amp; WCAG criteria</p>
              </div>
            </div>
            {selectedAuthProfileId && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800">
                <LockIcon className="h-3.5 w-3.5" />
                Auth Session Attached
              </span>
            )}
          </div>

          <form onSubmit={handleStartScan} className="mt-5 space-y-5">
            <div>
              <label htmlFor="target-url" className="block text-xs font-semibold uppercase tracking-wide text-slate-700">
                Target Website or App URL
              </label>
              <div className="relative mt-1.5">
                <GlobeIcon className="pointer-events-none absolute left-3.5 top-2.5 h-4 w-4 text-slate-400" />
                <input
                  id="target-url"
                  type="url"
                  required
                  value={targetUrl}
                  onChange={(e) => setTargetUrl(e.target.value)}
                  placeholder="https://app.yourcompany.com/dashboard"
                  className="w-full rounded-xl border border-slate-300 py-2.5 pl-10 pr-3.5 text-sm shadow-2xs placeholder:text-slate-400 focus:border-blue-600"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="max-pages" className="block text-xs font-semibold text-slate-700">
                  Max Pages to Crawl
                </label>
                <input
                  id="max-pages"
                  type="text"
                  inputMode="numeric"
                  value={maxPages}
                  onChange={(e) => setMaxPages(e.target.value.replace(/[^0-9]/g, ''))}
                  placeholder="3 (default, max 50)"
                  className="mt-1.5 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm shadow-2xs placeholder:text-slate-400"
                />
              </div>

              <div>
                <label htmlFor="max-states" className="block text-xs font-semibold text-slate-700">
                  Interactive States / Page
                </label>
                <input
                  id="max-states"
                  type="text"
                  inputMode="numeric"
                  value={maxStatesPerPage}
                  onChange={(e) => setMaxStatesPerPage(e.target.value.replace(/[^0-9]/g, ''))}
                  placeholder="8 (default, max 25)"
                  className="mt-1.5 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm shadow-2xs placeholder:text-slate-400"
                />
              </div>

              <div>
                <label htmlFor="sr-mode" className="block text-xs font-semibold text-slate-700">
                  Screen Reader / NVDA Mode
                </label>
                <select
                  id="sr-mode"
                  value={screenReaderMode}
                  onChange={(e) => setScreenReaderMode(e.target.value as 'virtual_sr' | 'real_nvda' | 'both')}
                  className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm shadow-2xs"
                >
                  <option value="virtual_sr">Virtual SR + AXTree (Linux/Docker)</option>
                  <option value="real_nvda">Real Windows NVDA (Guidepup)</option>
                  <option value="both">Dual Mode (Virtual SR + NVDA)</option>
                </select>
              </div>

              <div>
                <label htmlFor="ai-provider" className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                  <SparklesIcon className="h-3.5 w-3.5 text-indigo-600" />
                  Multimodal AI Auditor (Tier 4)
                </label>
                <select
                  id="ai-provider"
                  value={aiProvider}
                  onChange={(e) => setAiProvider(e.target.value as 'none' | 'gemini' | 'openai' | 'anthropic')}
                  className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm shadow-2xs"
                >
                  <option value="none">Deterministic Only (No AI calls)</option>
                  <option value="gemini">Google Gemini (gemini-2.5-flash)</option>
                  <option value="openai">OpenAI (gpt-4o-mini)</option>
                  <option value="anthropic">Anthropic Claude (3.5 Sonnet)</option>
                </select>
              </div>
            </div>

            {aiProvider !== 'none' && (
              <div className="grid grid-cols-1 gap-4 rounded-xl border border-indigo-100 bg-indigo-50/50 p-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="ai-model" className="block text-xs font-semibold text-slate-700">
                    Model Override (Optional)
                  </label>
                  <input
                    id="ai-model"
                    type="text"
                    value={aiModel}
                    onChange={(e) => setAiModel(e.target.value)}
                    placeholder={DEFAULT_MODEL_BY_PROVIDER[aiProvider]}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs placeholder:text-slate-400"
                  />
                </div>
                <div>
                  <label htmlFor="ai-key" className="block text-xs font-semibold text-slate-700">
                    BYOK API Key (Optional)
                  </label>
                  <input
                    id="ai-key"
                    type="password"
                    value={aiApiKey}
                    onChange={(e) => setAiApiKey(e.target.value)}
                    placeholder="Blank = use server .env key"
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs placeholder:text-slate-400"
                  />
                </div>
              </div>
            )}

            {/* Guardrails */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label
                htmlFor="safe-mode"
                className="flex cursor-pointer items-start justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 transition-colors hover:bg-slate-100/70"
              >
                <div>
                  <div className="text-xs font-bold text-slate-900">Safe-Mode Guardrails</div>
                  <p className="mt-0.5 text-[11px] leading-snug text-slate-600">
                    Blocks DELETE/PATCH/PUT and destructive buttons like logout/checkout.
                  </p>
                </div>
                <input
                  id="safe-mode"
                  type="checkbox"
                  checked={safeModeEnabled}
                  onChange={(e) => setSafeModeEnabled(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 accent-blue-700"
                />
              </label>

              <label
                htmlFor="best-practices-toggle"
                className="flex cursor-pointer items-start justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 transition-colors hover:bg-slate-100/70"
              >
                <div>
                  <div className="text-xs font-bold text-slate-900">Best Practices Advisory</div>
                  <p className="mt-0.5 text-[11px] leading-snug text-slate-600">
                    Include non-WCAG rules (disabled by default for strict AA compliance).
                  </p>
                </div>
                <input
                  id="best-practices-toggle"
                  type="checkbox"
                  checked={includeBestPractices}
                  onChange={(e) => setIncludeBestPractices(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 accent-blue-700"
                />
              </label>
            </div>

            {/* WCAG Criteria Expandable Panel */}
            <div className="rounded-xl border border-slate-200 bg-white">
              <button
                type="button"
                aria-expanded={showCriteriaPicker}
                onClick={() => setShowCriteriaPicker((v) => !v)}
                className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-semibold text-slate-800 hover:bg-slate-50"
              >
                <span>
                  WCAG 2.2 Criteria Scope:{' '}
                  <span className="ml-1 rounded-full bg-blue-50 px-2 py-0.5 font-bold text-blue-700">
                    {selectedCriteria.length} / 55 selected
                  </span>
                </span>
                <ChevronDownIcon
                  className={`h-4 w-4 text-slate-500 transition-transform ${showCriteriaPicker ? 'rotate-180' : ''}`}
                />
              </button>

              {showCriteriaPicker && (
                <div className="space-y-4 border-t border-slate-200 p-4">
                  <div className="flex flex-wrap gap-1.5">
                    <button type="button" onClick={() => applyCriteriaPreset('all')} className="rounded-lg bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-800 hover:bg-blue-100">
                      All 55
                    </button>
                    <button type="button" onClick={() => applyCriteriaPreset('level_a')} className="rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-200">
                      Level A (31)
                    </button>
                    <button type="button" onClick={() => applyCriteriaPreset('level_aa')} className="rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-200">
                      Level AA (24)
                    </button>
                    <button type="button" onClick={() => applyCriteriaPreset('wcag22_new')} className="rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-200">
                      New in 2.2 (6)
                    </button>
                    <button type="button" onClick={() => applyCriteriaPreset('keyboard_focus')} className="rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-200">
                      Keyboard &amp; Focus
                    </button>
                    <button type="button" onClick={() => applyCriteriaPreset('none')} className="rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-200">
                      Clear
                    </button>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {PRINCIPLES.map((principle) => (
                      <fieldset key={principle} className="rounded-xl border border-slate-200 p-3">
                        <legend className="px-1 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                          {principle}
                        </legend>
                        <div className="max-h-40 space-y-1.5 overflow-y-auto pr-1">
                          {criteriaByPrinciple[principle].map((c) => (
                            <label key={c.id} className="flex cursor-pointer items-start gap-2 text-xs text-slate-700">
                              <input
                                type="checkbox"
                                checked={selectedCriteria.includes(c.id)}
                                onChange={() => toggleCriterion(c.id)}
                                className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 accent-blue-700"
                              />
                              <span>
                                <strong>{c.id}</strong> {c.name}{' '}
                                <span className="text-slate-500">({c.level})</span>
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

            {quotaFull && (
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950"
              >
                <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                <span>
                  <strong>Storage cap reached ({scans.length}/{maxStoredScans} audits).</strong>{' '}
                  Delete an unnecessary scan in <em>Recent Accessibility Audits</em> below before starting a new audit.
                </span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <span className="text-xs text-slate-500">
                Runs DOM + Keyboard + Interactive States + AXTree/NVDA
              </span>
              <button
                type="submit"
                disabled={submitting || quotaFull}
                className="inline-flex items-center gap-2 rounded-xl bg-blue-700 px-6 py-2.5 text-sm font-semibold text-white shadow-sm shadow-blue-700/20 transition-colors hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-55"
              >
                <ShieldCheckIcon className="h-4 w-4" />
                {submitting ? 'Queuing Audit...' : `Launch Audit (${selectedCriteria.length} Criteria)`}
              </button>
            </div>
          </form>
        </section>

        {/* Right: Encrypted Authentication Vault */}
        <section
          aria-labelledby="vault-heading"
          className="flex flex-col rounded-2xl border border-slate-200/90 bg-white p-6 shadow-xs lg:col-span-5"
        >
          <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-4">
            <div className="flex items-center gap-2.5">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-900 text-white">
                <KeyIcon className="h-4 w-4" />
              </span>
              <div>
                <h2 id="vault-heading" className="text-base font-bold text-slate-950">
                  Authentication Vault
                </h2>
                <p className="text-xs text-slate-500">Extension-free SSO, MFA, or staging login sessions</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowLiveAuthModal(true)}
              className="shrink-0 rounded-xl bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white shadow-2xs hover:bg-slate-800"
            >
              + Live Browser Login
            </button>
          </div>

          <div className="mt-4 flex-1 space-y-4">
            {/* Saved Sessions Selector List */}
            <div>
              <div className="mb-2 flex items-center justify-between text-xs font-semibold text-slate-700">
                <span>Saved Sessions ({authProfiles.length})</span>
                {selectedAuthProfileId && (
                  <button
                    type="button"
                    onClick={() => setSelectedAuthProfileId('')}
                    className="text-blue-700 hover:underline"
                  >
                    Use Public / No Auth
                  </button>
                )}
              </div>

              {authProfiles.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-4 text-center text-xs text-slate-500">
                  No saved sessions yet. Public pages will be scanned, or connect an authenticated app below.
                </div>
              ) : (
                <div className="max-h-52 space-y-2 overflow-y-auto pr-1">
                  {authProfiles.map((p) => {
                    const exp = getAuthExpiryLabel(p);
                    const selected = selectedAuthProfileId === p.id;
                    return (
                      <div
                        key={p.id}
                        className={`flex items-center justify-between gap-2 rounded-xl border p-2.5 transition-colors ${
                          selected
                            ? 'border-blue-600 bg-blue-50/60'
                            : exp.expired
                              ? 'border-red-200 bg-red-50/40'
                              : 'border-slate-200 bg-white hover:border-slate-300'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedAuthProfileId(selected ? '' : p.id)}
                          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                        >
                          <span
                            className={`h-3.5 w-3.5 shrink-0 rounded-full border-2 ${
                              selected ? 'border-blue-700 bg-blue-700' : 'border-slate-300 bg-white'
                            }`}
                          />
                          <div className="min-w-0">
                            <div className="truncate text-xs font-bold text-slate-900">{p.name}</div>
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                              <span>{p.roleLabel}</span>
                              <span>·</span>
                              <span className={exp.expired ? 'font-semibold text-red-700' : 'text-emerald-700'}>
                                {exp.text}
                              </span>
                            </div>
                          </div>
                        </button>
                        <button
                          type="button"
                          aria-label={`Remove auth session ${p.name}`}
                          onClick={() => handleDeleteAuthProfile(p.id)}
                          className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-700"
                        >
                          <TrashIcon className="h-4 w-4" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Session Creation Tabs */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-3">
              <div className="grid grid-cols-3 gap-1 rounded-lg bg-slate-200/70 p-1 text-[11px] font-semibold">
                <button
                  type="button"
                  onClick={() => setAuthSubTab('live')}
                  className={`rounded-md px-2 py-1.5 transition-colors ${
                    authSubTab === 'live' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Live SSO/MFA
                </button>
                <button
                  type="button"
                  onClick={() => setAuthSubTab('form')}
                  className={`rounded-md px-2 py-1.5 transition-colors ${
                    authSubTab === 'form' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Form Auto-Login
                </button>
                <button
                  type="button"
                  onClick={() => setAuthSubTab('json')}
                  className={`rounded-md px-2 py-1.5 transition-colors ${
                    authSubTab === 'json' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  JSON / CLI
                </button>
              </div>

              {authSubTab === 'live' && (
                <div className="space-y-2.5 text-xs text-slate-600">
                  <p>
                    Sign into any Okta, Google Workspace, Azure AD, or OTP-gated app inside an isolated cloud browser and capture its encrypted cookies in one click.
                  </p>
                  <button
                    type="button"
                    onClick={() => setShowLiveAuthModal(true)}
                    className="w-full rounded-lg border border-slate-300 bg-white py-2 text-xs font-semibold text-slate-800 hover:bg-slate-100"
                  >
                    Open Interactive Cloud Browser
                  </button>
                </div>
              )}

              {authSubTab === 'form' && (
                <div className="space-y-2.5">
                  <input
                    type="url"
                    value={formLoginUrl}
                    onChange={(e) => setFormLoginUrl(e.target.value)}
                    placeholder="Login URL (https://staging.app.com/login)"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={formUsername}
                      onChange={(e) => setFormUsername(e.target.value)}
                      placeholder="Email / username"
                      className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
                    />
                    <input
                      type="password"
                      value={formPassword}
                      onChange={(e) => setFormPassword(e.target.value)}
                      placeholder="Password (encrypted)"
                      className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={formProfileName}
                      onChange={(e) => setFormProfileName(e.target.value)}
                      placeholder="Profile name"
                      className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
                    />
                    <input
                      type="text"
                      value={formPostLoginPattern}
                      onChange={(e) => setFormPostLoginPattern(e.target.value)}
                      placeholder="Post-login URL keyword"
                      className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={formRoleLabel}
                      onChange={(e) => setFormRoleLabel(e.target.value)}
                      placeholder="Role label (e.g. QA User)"
                      className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
                    />
                    <button
                      type="button"
                      onClick={handleSaveFormAuthProfile}
                      className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
                    >
                      Save Login
                    </button>
                  </div>
                </div>
              )}

              {authSubTab === 'json' && (
                <div className="space-y-2">
                  <textarea
                    id="storage-state"
                    rows={3}
                    value={inlineStorageStateJson}
                    onChange={(e) => setInlineStorageStateJson(e.target.value)}
                    placeholder='Paste Playwright storageState JSON...'
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-[11px] placeholder:text-slate-400"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewProfileForm((v) => !v)}
                    className="text-xs font-semibold text-blue-700 hover:underline"
                  >
                    {showNewProfileForm ? 'Hide Save Options' : '+ Encrypt & Save as Reusable Profile'}
                  </button>
                  {showNewProfileForm && (
                    <div className="space-y-2 pt-1">
                      <div className="grid grid-cols-2 gap-2">
                        <input
                          type="text"
                          value={newProfileName}
                          onChange={(e) => setNewProfileName(e.target.value)}
                          placeholder="Profile name"
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                        />
                        <input
                          type="text"
                          value={newProfileRole}
                          onChange={(e) => setNewProfileRole(e.target.value)}
                          placeholder="Role label"
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={handleSaveAuthProfile}
                        className="w-full rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
                      >
                        Encrypt &amp; Save Profile
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </section>
      </div>

      {/* Recent Accessibility Audits History Table */}
      <section aria-labelledby="history-heading" className="rounded-2xl border border-slate-200/90 bg-white p-6 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
          <div className="flex items-center gap-3">
            <h2 id="history-heading" className="text-lg font-bold text-slate-950">
              Recent Accessibility Audits
            </h2>
            <span
              className={`rounded-full px-2.5 py-0.5 text-xs font-semibold tabular-nums ${
                quotaFull ? 'bg-red-100 text-red-800' : 'bg-slate-100 text-slate-700'
              }`}
            >
              {scans.length} / {maxStoredScans}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="relative">
              <SearchIcon className="pointer-events-none absolute left-3 top-2 h-3.5 w-3.5 text-slate-400" />
              <input
                type="search"
                aria-label="Filter audits by URL or auth profile"
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                placeholder="Filter by URL or session..."
                className="w-52 rounded-lg border border-slate-300 py-1.5 pl-8 pr-3 text-xs placeholder:text-slate-400"
              />
            </div>

            <div className="flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs font-semibold">
              {(['all', 'completed', 'running', 'failed'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setHistoryStatusFilter(st)}
                  className={`rounded-md px-2.5 py-1 capitalize transition-colors ${
                    historyStatusFilter === st
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="mt-4 overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                <th className="py-2.5 pr-4">Target Application</th>
                <th className="py-2.5 pr-4">Status</th>
                <th className="py-2.5 pr-4">Readiness Score</th>
                <th className="py-2.5 pr-4">Coverage</th>
                <th className="py-2.5 pr-4">Started</th>
                <th className="py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredScans.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-sm text-slate-500">
                    {scans.length === 0
                      ? 'No audits yet. Enter any URL above and launch your first WCAG 2.2 compliance scan.'
                      : 'No audits match the current filter.'}
                  </td>
                </tr>
              ) : (
                filteredScans.map((scan) => {
                  const scoreColors = getScoreColors(scan.score);
                  return (
                    <tr key={scan.id} className="transition-colors hover:bg-slate-50/80">
                      <td className="py-3.5 pr-4">
                        <div className="max-w-xs truncate font-semibold text-slate-900 sm:max-w-sm">
                          <Link href={`/scans/${scan.id}`} className="hover:text-blue-700 hover:underline">
                            {scan.targetUrl}
                          </Link>
                        </div>
                        {scan.authProfile && (
                          <span className="mt-1 inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
                            <LockIcon className="h-3 w-3" />
                            {scan.authProfile.name} ({scan.authProfile.roleLabel})
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 pr-4">
                        <ScanStatusBadge status={scan.status} />
                      </td>
                      <td className="py-3.5 pr-4">
                        {scan.score !== null ? (
                          <div className="flex items-center gap-2.5">
                            <span className={`rounded-md px-2 py-0.5 text-xs font-bold tabular-nums ${scoreColors.bg} ${scoreColors.text}`}>
                              {scan.score}/100
                            </span>
                            <div className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-slate-100 sm:block">
                              <div
                                className="h-full rounded-full"
                                style={{ width: `${scan.score}%`, backgroundColor: scoreColors.ring }}
                              />
                            </div>
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </td>
                      <td className="py-3.5 pr-4 text-xs tabular-nums text-slate-600">
                        <span className="font-semibold text-slate-800">{scan.pagesScanned}</span> pages ·{' '}
                        <span className="font-semibold text-slate-800">{scan.statesExplored}</span> states ·{' '}
                        <span>{scan.totalRawIssues} raw</span>
                      </td>
                      <td className="py-3.5 pr-4 text-xs text-slate-500">
                        {formatDateTime(scan.startedAt)}
                      </td>
                      <td className="py-3.5 text-right">
                        <div className="inline-flex items-center gap-2">
                          <Link
                            href={`/scans/${scan.id}`}
                            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100"
                          >
                            View Report
                          </Link>
                          <button
                            type="button"
                            aria-label={`Delete report for ${scan.targetUrl}`}
                            onClick={() => setDeleteTarget(scan)}
                            className="rounded-lg border border-transparent p-1.5 text-slate-400 hover:border-red-200 hover:bg-red-50 hover:text-red-700"
                          >
                            <TrashIcon className="h-4 w-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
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
          setNotice({
            kind: 'info',
            text: `Captured & encrypted live session "${profile.name}". Ready to run authenticated audit.`,
          });
          void loadDashboardData();
        }}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete audit report permanently?"
        description={
          deleteTarget
            ? `This will permanently remove the audit report and all annotated screenshots for "${deleteTarget.targetUrl}" to free up storage quota.`
            : ''
        }
        busy={deletingScan}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          void confirmDeleteScan();
        }}
      />
    </div>
  );
}

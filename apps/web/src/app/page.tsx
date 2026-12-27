'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { WCAG_22_AA_CATALOG, type WcagPrinciple } from '@a11yscope/shared';
import LiveAuthModal from '../components/LiveAuthModal';
import { getApiUrl } from '../lib/api-url';
import {
  INLINE_AUTH_STORAGE_KEY,
  SESSION_RESET_EVENT,
  ensureSession,
  sessionFetch,
} from '../lib/session-client';
import {
  ChevronDownIcon,
  GlobeIcon,
  KeyIcon,
  LockIcon,
  SearchIcon,
  ShieldCheckIcon,
  TrashIcon,
} from '../components/Icons';
import {
  AlertBanner,
  ConfirmDialog,
  FieldError,
  InfoTooltip,
  ScanStatusBadge,
  SwitchToggle,
  ToastStack,
  getScoreColors,
  validateHttpUrl,
  type FeedbackVariant,
  type ToastItem,
} from '../components/UiPrimitives';

const ALL_CRITERIA_IDS = WCAG_22_AA_CATALOG.map((c) => c.id);
const LEVEL_A_IDS = WCAG_22_AA_CATALOG.filter((c) => c.level === 'A').map((c) => c.id);
const LEVEL_AA_IDS = WCAG_22_AA_CATALOG.filter((c) => c.level === 'AA').map((c) => c.id);
const NEW_22_IDS = WCAG_22_AA_CATALOG.filter((c) => c.newIn22).map((c) => c.id);
const KEYBOARD_FOCUS_IDS = ['2.1.1', '2.1.2', '2.1.4', '2.4.1', '2.4.3', '2.4.7', '2.4.11', '2.5.3', '2.5.8', '3.2.1', '3.2.2', '4.1.2', '4.1.3'];
const PRINCIPLES: WcagPrinciple[] = ['Perceivable', 'Operable', 'Understandable', 'Robust'];

type QuickPreset = 'quick' | 'safe' | 'full' | 'keyboard';
type CriteriaPreset = 'all' | 'level_a' | 'level_aa' | 'wcag22_new' | 'keyboard_focus' | 'none';

function setsMatch(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const setB = new Set(b);
  return a.every((item) => setB.has(item));
}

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

  // Audit form state
  const [targetUrl, setTargetUrl] = useState('');
  const [maxPages, setMaxPages] = useState('');
  const [maxStatesPerPage, setMaxStatesPerPage] = useState('');
  const [activeQuickPreset, setActiveQuickPreset] = useState<QuickPreset | null>(null);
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
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [apiOffline, setApiOffline] = useState(false);
  const [targetUrlError, setTargetUrlError] = useState<string | null>(null);
  const [criteriaError, setCriteriaError] = useState<string | null>(null);
  const [formAuthErrors, setFormAuthErrors] = useState<{
    loginUrl?: string;
    username?: string;
    password?: string;
  }>({});
  const [jsonAuthErrors, setJsonAuthErrors] = useState<{
    storageState?: string;
    profileName?: string;
  }>({});
  const [deleteTarget, setDeleteTarget] = useState<ScanSummary | null>(null);
  const [deletingScan, setDeletingScan] = useState(false);

  function pushToast(variant: FeedbackVariant, title: string, message: string) {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-2), { id, variant, title, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, variant === 'error' ? 7000 : 4500);
  }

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

  const activeCriteriaPreset = useMemo<CriteriaPreset | null>(() => {
    if (selectedCriteria.length === 0) return 'none';
    if (setsMatch(selectedCriteria, ALL_CRITERIA_IDS)) return 'all';
    if (setsMatch(selectedCriteria, LEVEL_A_IDS)) return 'level_a';
    if (setsMatch(selectedCriteria, LEVEL_AA_IDS)) return 'level_aa';
    if (setsMatch(selectedCriteria, NEW_22_IDS)) return 'wcag22_new';
    if (setsMatch(selectedCriteria, KEYBOARD_FOCUS_IDS)) return 'keyboard_focus';
    return null;
  }, [selectedCriteria]);

  async function loadDashboardData() {
    const api = getApiUrl();
    try {
      await ensureSession();
      const [scansRes, authRes, healthRes] = await Promise.all([
        sessionFetch('/api/scans'),
        sessionFetch('/api/auth-profiles'),
        fetch(`${api}/health`),
      ]);
      if (!scansRes.ok) {
        setApiOffline(true);
        return;
      }
      setApiOffline(false);
      setScans(await scansRes.json());
      if (authRes.ok) setAuthProfiles(await authRes.json());
      if (healthRes.ok) {
        const health = (await healthRes.json()) as { maxStoredScans?: number };
        if (typeof health.maxStoredScans === 'number' && health.maxStoredScans > 0) {
          setMaxStoredScans(health.maxStoredScans);
        }
      }
    } catch {
      setApiOffline(true);
    }
  }

  useEffect(() => {
    try {
      const savedDraft = window.sessionStorage.getItem(INLINE_AUTH_STORAGE_KEY);
      if (savedDraft) setInlineStorageStateJson(savedDraft);
    } catch {
      // Ignore storage errors
    }

    const onSessionReset = (ev: Event) => {
      const reason = (ev as CustomEvent<{ reason?: string }>).detail?.reason;
      setScans([]);
      setAuthProfiles([]);
      setSelectedAuthProfileId('');
      setInlineStorageStateJson('');
      setFormLoginUrl('');
      setFormUsername('');
      setFormPassword('');
      setFormPostLoginPattern('');
      setFormProfileName('');
      setFormRoleLabel('');
      setNewProfileName('');
      setNewProfileRole('');
      setShowNewProfileForm(false);
      pushToast(
        reason === 'expired' ? 'warning' : 'info',
        reason === 'expired' ? 'Session Expired' : 'Session Wiped',
        reason === 'expired'
          ? 'Your previous session expired; old reports, credentials, and Playwright JSON were cleared.'
          : 'Ended private session and permanently removed all reports, credentials, and Playwright JSON.',
      );
    };

    window.addEventListener(SESSION_RESET_EVENT, onSessionReset);
    void loadDashboardData();
    const timer = setInterval(() => {
      void loadDashboardData();
    }, 4000);
    return () => {
      clearInterval(timer);
      window.removeEventListener(SESSION_RESET_EVENT, onSessionReset);
    };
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
    setCriteriaError(null);
    setSelectedCriteria((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  function applyCriteriaPreset(preset: CriteriaPreset) {
    if (preset !== 'none') setCriteriaError(null);
    if (preset === 'all') setSelectedCriteria(ALL_CRITERIA_IDS);
    else if (preset === 'level_a') setSelectedCriteria(LEVEL_A_IDS);
    else if (preset === 'level_aa') setSelectedCriteria(LEVEL_AA_IDS);
    else if (preset === 'wcag22_new') setSelectedCriteria(NEW_22_IDS);
    else if (preset === 'keyboard_focus') setSelectedCriteria(KEYBOARD_FOCUS_IDS);
    else setSelectedCriteria([]);
  }

  function applyQuickPreset(preset: QuickPreset) {
    setActiveQuickPreset(preset);
    if (preset === 'quick') {
      setMaxPages('1');
      setMaxStatesPerPage('5');
      applyCriteriaPreset('all');
    } else if (preset === 'safe') {
      setMaxPages('5');
      setMaxStatesPerPage('10');
      setSafeModeEnabled(true);
      applyCriteriaPreset('all');
    } else if (preset === 'full') {
      setMaxPages('20');
      setMaxStatesPerPage('8');
      setSafeModeEnabled(true);
      applyCriteriaPreset('all');
    } else {
      setMaxPages('3');
      applyCriteriaPreset('keyboard_focus');
    }
  }

  async function handleSaveAuthProfile() {
    const errors: { storageState?: string; profileName?: string } = {};
    if (!inlineStorageStateJson.trim()) {
      errors.storageState = 'Paste Playwright storageState JSON to encrypt and save.';
    } else {
      try {
        JSON.parse(inlineStorageStateJson.trim());
      } catch {
        errors.storageState = 'Invalid JSON format. Paste a valid storageState JSON object.';
      }
    }
    if (!newProfileName.trim()) {
      errors.profileName = 'Enter a profile name.';
    }
    if (errors.storageState || errors.profileName) {
      setJsonAuthErrors(errors);
      return;
    }
    setJsonAuthErrors({});

    try {
      const res = await sessionFetch('/api/auth-profiles', {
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
        try {
          window.sessionStorage.removeItem(INLINE_AUTH_STORAGE_KEY);
        } catch {
          // Ignore
        }
        setNewProfileName('');
        setNewProfileRole('');
        setShowNewProfileForm(false);
        pushToast('success', 'Session Encrypted', `Saved "${created.name}" to the Authentication Vault.`);
        await loadDashboardData();
      } else {
        const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
        pushToast('error', 'Save Failed', errBody?.error || 'Failed to save storageState session.');
      }
    } catch {
      pushToast('error', 'Network Error', 'Could not reach the API server to save session.');
    }
  }

  async function handleSaveFormAuthProfile() {
    const errors: { loginUrl?: string; username?: string; password?: string } = {};
    const urlErr = validateHttpUrl(formLoginUrl, 'Login URL');
    if (urlErr) errors.loginUrl = urlErr;
    if (!formUsername.trim()) errors.username = 'Enter an email or username.';
    if (!formPassword.trim()) errors.password = 'Enter a password.';
    if (errors.loginUrl || errors.username || errors.password) {
      setFormAuthErrors(errors);
      return;
    }
    setFormAuthErrors({});

    try {
      const parsedName = formProfileName.trim() || new URL(formLoginUrl.trim()).hostname;
      const res = await sessionFetch('/api/auth-profiles', {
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
        pushToast('success', 'Auto-Login Saved', `Encrypted and stored profile "${created.name}".`);
        await loadDashboardData();
      } else {
        const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
        pushToast('error', 'Save Failed', errBody?.error || 'Could not save form login profile.');
      }
    } catch {
      pushToast('error', 'Network Error', 'Could not reach the API server to save login profile.');
    }
  }

  async function handleDeleteAuthProfile(profileId: string) {
    try {
      const res = await sessionFetch(`/api/auth-profiles/${profileId}`, { method: 'DELETE' });
      if (res.ok) {
        setAuthProfiles((prev) => prev.filter((p) => p.id !== profileId));
        if (selectedAuthProfileId === profileId) {
          setSelectedAuthProfileId('');
        }
        pushToast('info', 'Session Removed', 'Deleted saved authentication profile.');
      } else {
        pushToast('error', 'Delete Failed', 'Could not remove saved authentication session.');
      }
    } catch {
      pushToast('error', 'Network Error', 'Could not reach the API server.');
    }
  }

  async function confirmDeleteScan() {
    if (!deleteTarget) return;
    setDeletingScan(true);
    try {
      const res = await sessionFetch(`/api/scans/${deleteTarget.id}`, { method: 'DELETE' });
      if (res.ok) {
        setScans((prev) => prev.filter((s) => s.id !== deleteTarget.id));
        pushToast('success', 'Audit Deleted', `Removed audit report for ${deleteTarget.targetUrl}.`);
      } else {
        pushToast('error', 'Delete Failed', 'Failed to delete audit report.');
      }
    } catch {
      pushToast('error', 'Network Error', 'Could not connect to delete audit report.');
    } finally {
      setDeletingScan(false);
      setDeleteTarget(null);
    }
  }

  async function handleStartScan(e: React.FormEvent) {
    e.preventDefault();
    const urlError = validateHttpUrl(targetUrl, 'Target Website URL');
    const missingCriteria = selectedCriteria.length === 0;
    let invalidInlineJson: string | null = null;
    if (!selectedAuthProfileId && inlineStorageStateJson.trim()) {
      try {
        JSON.parse(inlineStorageStateJson.trim());
      } catch {
        invalidInlineJson = 'Invalid JSON format. Fix the pasted storageState JSON or clear it.';
      }
    }

    setTargetUrlError(urlError);
    setCriteriaError(missingCriteria ? 'Select at least one WCAG 2.2 criterion (or choose All 55).' : null);
    if (invalidInlineJson) {
      setJsonAuthErrors((prev) => ({ ...prev, storageState: invalidInlineJson ?? undefined }));
    }

    if (urlError || missingCriteria || invalidInlineJson) {
      if (missingCriteria) setShowCriteriaPicker(true);
      pushToast(
        'warning',
        'Check Configuration',
        urlError || invalidInlineJson || 'Select at least one WCAG 2.2 criterion before running the audit.',
      );
      return;
    }

    setSubmitting(true);
    const parsedMaxPages = maxPages.trim()
      ? Math.max(1, Math.min(50, Number.parseInt(maxPages, 10) || 3))
      : 3;
    const parsedMaxStates = maxStatesPerPage.trim()
      ? Math.max(0, Math.min(25, Number.parseInt(maxStatesPerPage, 10) || 8))
      : 8;

    try {
      const res = await sessionFetch('/api/scans', {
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
        throw new Error(errBody?.error || 'Failed to queue audit');
      }
      const data = (await res.json()) as { scanId: string };
      router.push(`/scans/${data.scanId}`);
    } catch (err) {
      pushToast('error', 'Audit Launch Failed', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  const quotaFull = scans.length >= maxStoredScans;
  const quotaBarColor = quotaFull
    ? 'bg-red-600'
    : kpis.quotaPct >= 80
      ? 'bg-amber-500'
      : 'bg-gradient-to-r from-orange-500 to-amber-400';

  return (
    <div className="space-y-8">
      {/* Page Title */}
      <section aria-label="Workspace Overview" className="space-y-6">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight text-stone-900 sm:text-3xl">
              Accessibility Workspace
            </h1>
            <InfoTooltip
              label="About Accessibility Workspace"
              title="How AxLoom Audits Work"
              description="AxLoom launches an isolated Chromium session to run a multi-engine accessibility audit beyond static DOM checks."
              points={[
                'E1 DOM Rules: axe-core WCAG 2.2 A/AA rule evaluation',
                'E2 Stateful Keyboard: real Tab traversal, focus traps & modal Esc tests',
                'E3 Screen Reader: Accessibility Tree & NVDA / Virtual SR speech logs',
                'E4 Vision AI: optional multimodal layout & contrast verification',
              ]}
            />
          </div>
          <p className="mt-1 text-sm text-stone-600">
            Audit authenticated web apps across WCAG 2.2 AA, keyboard focus, interactive states, and screen reader speech.
          </p>
        </div>

        {/* Clean SaaS KPI Strip */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-stone-200/90 bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
            <div className="flex items-center justify-between text-xs font-medium text-stone-500">
              <span className="inline-flex items-center gap-1.5">
                Storage Quota
                <InfoTooltip
                  label="About Storage Quota"
                  title="Server Report Retention Cap"
                  description="Reports and annotated screenshots are capped at a fixed audit count so server memory stays predictable. Delete older audits anytime to free space."
                />
              </span>
              <span className="rounded-md bg-amber-50 px-2 py-0.5 font-semibold tabular-nums text-amber-800 ring-1 ring-amber-200/80">
                {kpis.quotaPct}%
              </span>
            </div>
            <div className="mt-2.5 flex items-baseline gap-1.5">
              <span className="text-2xl font-bold tabular-nums text-stone-900">{scans.length}</span>
              <span className="text-sm text-stone-500">/ {maxStoredScans} reports</span>
            </div>
            <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-stone-100">
              <div className={`h-full rounded-full transition-all ${quotaBarColor}`} style={{ width: `${kpis.quotaPct}%` }} />
            </div>
          </div>

          <div className="rounded-xl border border-stone-200/90 bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
            <div className="flex items-center gap-1.5 text-xs font-medium text-stone-500">
              <span>Average Readiness</span>
              <InfoTooltip
                label="About Average Readiness Score"
                title="WCAG 2.2 AA Readiness Score"
                description="Scores range from 0–100 based on severity-weighted deduplicated issue clusters, confirmed violations, and manual checklist reviews across completed scans."
              />
            </div>
            <div className="mt-2.5 flex items-baseline gap-2.5">
              <span className={`text-2xl font-bold tabular-nums ${getScoreColors(kpis.avgScore).text}`}>
                {kpis.avgScore !== null ? `${kpis.avgScore}/100` : '—'}
              </span>
              <span className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${getScoreColors(kpis.avgScore).badge}`}>
                {getScoreColors(kpis.avgScore).label}
              </span>
            </div>
            <p className="mt-2.5 text-xs text-stone-500">Across completed workspace audits</p>
          </div>

          <div className="rounded-xl border border-stone-200/90 bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
            <div className="text-xs font-medium text-stone-500">Active Queue</div>
            <div className="mt-2.5 flex items-center gap-2.5">
              <span className="text-2xl font-bold tabular-nums text-stone-900">{kpis.activeCount}</span>
              {kpis.activeCount > 0 ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-orange-50 px-2.5 py-0.5 text-xs font-medium text-orange-800 ring-1 ring-orange-200">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-orange-500" />
                  Running
                </span>
              ) : (
                <span className="rounded-full bg-stone-100 px-2.5 py-0.5 text-xs font-medium text-stone-600">
                  Idle
                </span>
              )}
            </div>
            <p className="mt-2.5 text-xs text-stone-500">Isolated Chromium worker per scan</p>
          </div>

          <div className="rounded-xl border border-stone-200/90 bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
            <div className="text-xs font-medium text-stone-500">Auth Sessions</div>
            <div className="mt-2.5 flex items-baseline gap-2">
              <span className="text-2xl font-bold tabular-nums text-stone-900">{authProfiles.length}</span>
              <span className="text-xs text-stone-500">encrypted profile(s)</span>
            </div>
            <p className="mt-2.5 text-xs text-stone-500">AES-256-GCM vault storage</p>
          </div>
        </div>
      </section>

      {apiOffline && (
        <AlertBanner
          variant="warning"
          title="Backend API Connection Lost"
          message="Unable to reach the AxLoom API service. Dashboard data will refresh automatically once connection is restored."
        />
      )}

      {/* Main Split Workspace */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Audit Configuration */}
        <section
          aria-labelledby="launcher-heading"
          className="rounded-xl border border-stone-200/90 bg-white p-6 shadow-[0_1px_2px_rgba(28,25,23,0.04)] lg:col-span-7"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-100 pb-4">
            <div>
              <div className="flex items-center gap-1.5">
                <h2 id="launcher-heading" className="text-base font-semibold text-stone-900">
                  Configure Audit
                </h2>
                <InfoTooltip
                  label="About Configure Audit"
                  title="Configure Audit Parameters"
                  description="Control how deeply AxLoom crawls and interacts with your application."
                  points={[
                    'Max Pages & States: controls route breadth and modal/dropdown exploration',
                    'Safe-Mode Guardrails: blocks DELETE/PATCH requests and logout/checkout buttons',
                    'Screen Reader Mode: Virtual SR works cross-platform; NVDA uses Windows bridge',
                    'WCAG Scope: filter audits to Level A, Level AA, or all 55 criteria',
                  ]}
                />
              </div>
              <p className="mt-0.5 text-xs text-stone-500">
                Target application URL, crawl depth, screen reader engine, and WCAG criteria
              </p>
            </div>
            {selectedAuthProfileId && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-medium text-amber-900">
                <LockIcon className="h-3.5 w-3.5 text-orange-600" />
                Auth Session Attached
              </span>
            )}
          </div>

          <form noValidate onSubmit={handleStartScan} className="mt-5 space-y-5">
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="block text-xs font-medium text-stone-700">Audit Presets</span>
                <span className="text-[11px] text-stone-400">Applies crawl depth, guardrails &amp; WCAG scope</span>
              </div>
              <div
                role="group"
                aria-label="Audit Presets"
                className="mt-1.5 inline-flex w-full flex-wrap items-center gap-1 rounded-xl border border-stone-200 bg-stone-100/80 p-1"
              >
                {(
                  [
                    ['quick', 'Quick 1-Page'],
                    ['safe', 'Multi-Page Safe'],
                    ['full', 'Full App (20)'],
                    ['keyboard', 'Keyboard Only'],
                  ] as const
                ).map(([presetKey, label]) => {
                  const active = activeQuickPreset === presetKey;
                  return (
                    <button
                      key={presetKey}
                      type="button"
                      aria-pressed={active}
                      onClick={() => applyQuickPreset(presetKey)}
                      className={`flex-1 rounded-lg px-3 py-1.5 text-center text-xs font-medium transition-all ${
                        active
                          ? 'bg-orange-600 text-white shadow-xs'
                          : 'text-stone-600 hover:bg-white hover:text-stone-900'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label htmlFor="target-url" className="block text-xs font-medium text-stone-700">
                Target Website or App URL
              </label>
              <div className="relative mt-1.5">
                <GlobeIcon
                  className={`pointer-events-none absolute left-3.5 top-2.5 h-4 w-4 ${
                    targetUrlError ? 'text-red-500' : 'text-stone-400'
                  }`}
                />
                <input
                  id="target-url"
                  type="text"
                  inputMode="url"
                  aria-invalid={Boolean(targetUrlError)}
                  aria-describedby={targetUrlError ? 'target-url-error' : undefined}
                  value={targetUrl}
                  onChange={(e) => {
                    setTargetUrl(e.target.value);
                    if (targetUrlError) setTargetUrlError(null);
                  }}
                  placeholder="https://app.yourcompany.com/dashboard"
                  className={`w-full rounded-xl border py-2.5 pl-10 pr-3.5 text-sm text-stone-900 placeholder:text-stone-400 ${
                    targetUrlError
                      ? 'border-red-400 bg-red-50/40 focus:border-red-500'
                      : 'border-stone-300 bg-white focus:border-orange-500'
                  }`}
                />
              </div>
              <FieldError id="target-url-error" message={targetUrlError} />
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="max-pages" className="block text-xs font-medium text-stone-700">
                  Max Pages to Crawl
                </label>
                <input
                  id="max-pages"
                  type="text"
                  inputMode="numeric"
                  value={maxPages}
                  onChange={(e) => {
                    setActiveQuickPreset(null);
                    setMaxPages(e.target.value.replace(/[^0-9]/g, ''));
                  }}
                  placeholder="3 (default, max 50)"
                  className="mt-1.5 w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-sm text-stone-900 placeholder:text-stone-400 focus:border-orange-500"
                />
              </div>

              <div>
                <label htmlFor="max-states" className="block text-xs font-medium text-stone-700">
                  Interactive States per Page
                </label>
                <input
                  id="max-states"
                  type="text"
                  inputMode="numeric"
                  value={maxStatesPerPage}
                  onChange={(e) => {
                    setActiveQuickPreset(null);
                    setMaxStatesPerPage(e.target.value.replace(/[^0-9]/g, ''));
                  }}
                  placeholder="8 (default, max 25)"
                  className="mt-1.5 w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-sm text-stone-900 placeholder:text-stone-400 focus:border-orange-500"
                />
              </div>

              <div>
                <label htmlFor="sr-mode" className="block text-xs font-medium text-stone-700">
                  Screen Reader / NVDA Mode
                </label>
                <select
                  id="sr-mode"
                  value={screenReaderMode}
                  onChange={(e) => setScreenReaderMode(e.target.value as 'virtual_sr' | 'real_nvda' | 'both')}
                  className="mt-1.5 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 focus:border-orange-500"
                >
                  <option value="virtual_sr">Virtual SR + AXTree (Linux/Docker)</option>
                  <option value="real_nvda">Real Windows NVDA (Guidepup)</option>
                  <option value="both">Dual Mode (Virtual SR + NVDA)</option>
                </select>
              </div>

              <div>
                <label htmlFor="ai-provider" className="block text-xs font-medium text-stone-700">
                  Multimodal AI Auditor (Tier 4)
                </label>
                <select
                  id="ai-provider"
                  value={aiProvider}
                  onChange={(e) => setAiProvider(e.target.value as 'none' | 'gemini' | 'openai' | 'anthropic')}
                  className="mt-1.5 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 focus:border-orange-500"
                >
                  <option value="none">Deterministic Only (No AI calls)</option>
                  <option value="gemini">Google Gemini (gemini-2.5-flash)</option>
                  <option value="openai">OpenAI (gpt-4o-mini)</option>
                  <option value="anthropic">Anthropic Claude (3.5 Sonnet)</option>
                </select>
              </div>
            </div>

            {aiProvider !== 'none' && (
              <div className="grid grid-cols-1 gap-4 rounded-xl border border-amber-200 bg-amber-50/50 p-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="ai-model" className="block text-xs font-medium text-stone-700">
                    Model Override (Optional)
                  </label>
                  <input
                    id="ai-model"
                    type="text"
                    value={aiModel}
                    onChange={(e) => setAiModel(e.target.value)}
                    placeholder={DEFAULT_MODEL_BY_PROVIDER[aiProvider]}
                    className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs text-stone-900 placeholder:text-stone-400"
                  />
                </div>
                <div>
                  <label htmlFor="ai-key" className="block text-xs font-medium text-stone-700">
                    BYOK API Key (Optional)
                  </label>
                  <input
                    id="ai-key"
                    type="password"
                    value={aiApiKey}
                    onChange={(e) => setAiApiKey(e.target.value)}
                    placeholder="Blank = use server .env key"
                    className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs text-stone-900 placeholder:text-stone-400"
                  />
                </div>
              </div>
            )}

            {/* Clean Switch Controls */}
            <div className="divide-y divide-stone-100 rounded-xl border border-stone-200 bg-stone-50/50">
              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <div>
                  <label htmlFor="safe-mode" className="text-xs font-semibold text-stone-900">
                    Safe-Mode Guardrails
                  </label>
                  <p className="mt-0.5 text-[11px] text-stone-500">
                    Blocks DELETE/PATCH/PUT requests and destructive buttons like logout or checkout.
                  </p>
                </div>
                <SwitchToggle
                  id="safe-mode"
                  label="Safe-Mode Guardrails"
                  checked={safeModeEnabled}
                  onChange={setSafeModeEnabled}
                />
              </div>

              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <div>
                  <label htmlFor="best-practices-toggle" className="text-xs font-semibold text-stone-900">
                    Include Best Practices Advisory
                  </label>
                  <p className="mt-0.5 text-[11px] text-stone-500">
                    Include non-WCAG rules (disabled by default for strict AA reporting).
                  </p>
                </div>
                <SwitchToggle
                  id="best-practices-toggle"
                  label="Include Best Practices Advisory"
                  checked={includeBestPractices}
                  onChange={setIncludeBestPractices}
                />
              </div>
            </div>

            {/* WCAG Criteria Expandable Panel */}
            <div>
              <div
                className={`overflow-hidden rounded-xl border bg-white ${
                  criteriaError ? 'border-red-300 ring-1 ring-red-200' : 'border-stone-200'
                }`}
              >
              <button
                type="button"
                aria-expanded={showCriteriaPicker}
                onClick={() => setShowCriteriaPicker((v) => !v)}
                className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-semibold text-stone-800 hover:bg-stone-50"
              >
                <span>
                  WCAG 2.2 Criteria Scope{' '}
                  <span className="ml-1.5 rounded-full bg-amber-100 px-2.5 py-0.5 font-semibold text-amber-900">
                    {selectedCriteria.length} / 55 selected
                  </span>
                </span>
                <ChevronDownIcon
                  className={`h-4 w-4 text-stone-500 transition-transform ${showCriteriaPicker ? 'rotate-180' : ''}`}
                />
              </button>

              {showCriteriaPicker && (
                <div className="space-y-4 border-t border-stone-200 bg-stone-50/50 p-4">
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        ['all', 'All 55'],
                        ['level_a', 'Level A (31)'],
                        ['level_aa', 'Level AA (24)'],
                        ['wcag22_new', 'New in 2.2 (6)'],
                        ['keyboard_focus', 'Keyboard & Focus'],
                        ['none', 'Clear'],
                      ] as const
                    ).map(([presetKey, label]) => {
                      const active = activeCriteriaPreset === presetKey;
                      return (
                        <button
                          key={presetKey}
                          type="button"
                          aria-pressed={active}
                          onClick={() => {
                            setActiveQuickPreset(null);
                            applyCriteriaPreset(presetKey);
                          }}
                          className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-all ${
                            active
                              ? 'border-orange-600 bg-orange-600 text-white shadow-xs'
                              : 'border-stone-200 bg-white text-stone-700 hover:border-amber-300 hover:bg-amber-50 hover:text-orange-800'
                          }`}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {PRINCIPLES.map((principle) => (
                      <fieldset key={principle} className="rounded-xl border border-stone-200 bg-white p-3">
                        <legend className="px-1 text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                          {principle}
                        </legend>
                        <div className="max-h-40 space-y-1.5 overflow-y-auto pr-1">
                          {criteriaByPrinciple[principle].map((c) => (
                            <label key={c.id} className="flex cursor-pointer items-start gap-2 text-xs text-stone-700">
                              <input
                                type="checkbox"
                                checked={selectedCriteria.includes(c.id)}
                                onChange={() => {
                                  setActiveQuickPreset(null);
                                  toggleCriterion(c.id);
                                }}
                                className="mt-0.5 h-3.5 w-3.5 rounded border-stone-300 accent-orange-600"
                              />
                              <span>
                                <strong className="text-stone-900">{c.id}</strong> {c.name}{' '}
                                <span className="text-stone-400">({c.level})</span>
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
              <FieldError id="criteria-scope-error" message={criteriaError} />
            </div>

            {quotaFull && (
              <AlertBanner
                variant="warning"
                compact
                title={`Storage cap reached (${scans.length}/${maxStoredScans} audits)`}
                message="Delete an unnecessary scan below before launching a new audit."
              />
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <span className="text-xs text-stone-500">
                Runs DOM + Keyboard + Interactive States + AXTree/NVDA
              </span>
              <button
                type="submit"
                disabled={submitting || quotaFull}
                className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-orange-700 via-orange-600 to-amber-500 px-6 py-2.5 text-sm font-semibold text-white shadow-sm shadow-orange-700/20 hover:from-orange-800 hover:via-orange-700 hover:to-amber-600 disabled:cursor-not-allowed disabled:opacity-55"
              >
                <ShieldCheckIcon className="h-4 w-4" />
                {submitting ? 'Queuing Audit...' : `Run Audit (${selectedCriteria.length} Criteria)`}
              </button>
            </div>
          </form>
        </section>

        {/* Right: Authentication Vault */}
        <section
          aria-labelledby="vault-heading"
          className="flex flex-col rounded-xl border border-stone-200/90 bg-white p-6 shadow-[0_1px_2px_rgba(28,25,23,0.04)] lg:col-span-5"
        >
          <div className="flex items-start justify-between gap-3 border-b border-stone-100 pb-4">
            <div className="flex items-center gap-2.5">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-50 text-orange-600 ring-1 ring-amber-200">
                <KeyIcon className="h-4 w-4" />
              </span>
              <div>
                <div className="flex items-center gap-1.5">
                  <h2 id="vault-heading" className="text-base font-semibold text-stone-900">
                    Authentication Vault
                  </h2>
                  <InfoTooltip
                    label="About Authentication Vault"
                    title="Authenticated App Auditing"
                    align="right"
                    description="Audit pages behind SSO, MFA, or staging login screens without exposing credentials."
                    points={[
                      'Live Login: sign in manually inside a streamed browser for Okta, Google, or OTP',
                      'Form Auto-Login: encrypts credentials with AES-256-GCM for staging portals',
                      'JSON Session: paste Playwright storageState JSON for quick reuse',
                      'Tab-Isolated & Auto-Purged: all saved creds and JSON delete when your session ends or expires',
                    ]}
                  />
                </div>
                <p className="text-xs text-stone-500">SSO, MFA, or staging auto-login sessions</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowLiveAuthModal(true)}
              className="shrink-0 rounded-lg border border-orange-200 bg-orange-50 px-3 py-1.5 text-xs font-semibold text-orange-800 hover:bg-orange-600 hover:text-white"
            >
              + Live Login
            </button>
          </div>

          <div className="mt-4 flex-1 space-y-4">
            <div>
              <div className="mb-2 flex items-center justify-between text-xs font-medium text-stone-600">
                <span>Saved Sessions ({authProfiles.length})</span>
                {selectedAuthProfileId && (
                  <button
                    type="button"
                    onClick={() => setSelectedAuthProfileId('')}
                    className="font-semibold text-orange-700 hover:underline"
                  >
                    Use Public / No Auth
                  </button>
                )}
              </div>

              {authProfiles.length === 0 ? (
                <div className="rounded-xl border border-dashed border-stone-300 bg-stone-50/70 p-4 text-center text-xs text-stone-500">
                  No saved sessions yet. Public URLs will be audited unless you add a session below.
                </div>
              ) : (
                <div className="max-h-52 space-y-2 overflow-y-auto pr-1">
                  {authProfiles.map((p) => {
                    const exp = getAuthExpiryLabel(p);
                    const selected = selectedAuthProfileId === p.id;
                    return (
                      <div
                        key={p.id}
                        className={`flex items-center justify-between gap-2 rounded-xl border p-2.5 transition-all ${
                          selected
                            ? 'border-orange-500 bg-amber-50/70 ring-1 ring-orange-500/20'
                            : exp.expired
                              ? 'border-red-200 bg-red-50/50'
                              : 'border-stone-200 bg-white hover:border-amber-300'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedAuthProfileId(selected ? '' : p.id)}
                          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                        >
                          <span
                            className={`h-3.5 w-3.5 shrink-0 rounded-full border-2 ${
                              selected
                                ? 'border-orange-600 bg-orange-600'
                                : 'border-stone-300 bg-white'
                            }`}
                          />
                          <div className="min-w-0">
                            <div className="truncate text-xs font-semibold text-stone-900">{p.name}</div>
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-stone-500">
                              <span>{p.roleLabel}</span>
                              <span>·</span>
                              <span className={exp.expired ? 'font-medium text-red-700' : 'font-medium text-emerald-700'}>
                                {exp.text}
                              </span>
                            </div>
                          </div>
                        </button>
                        <button
                          type="button"
                          aria-label={`Remove auth session ${p.name}`}
                          onClick={() => handleDeleteAuthProfile(p.id)}
                          className="rounded-lg p-1.5 text-stone-400 hover:bg-red-50 hover:text-red-700"
                        >
                          <TrashIcon className="h-4 w-4" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Segmented Session Capture Control */}
            <div className="space-y-3 rounded-xl border border-stone-200 bg-stone-50/70 p-3.5">
              <div className="grid grid-cols-3 gap-1 rounded-lg bg-stone-200/60 p-1 text-[11px] font-medium">
                {(
                  [
                    ['live', 'Live SSO/MFA'],
                    ['form', 'Form Login'],
                    ['json', 'JSON / CLI'],
                  ] as const
                ).map(([tabKey, label]) => {
                  const active = authSubTab === tabKey;
                  return (
                    <button
                      key={tabKey}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setAuthSubTab(tabKey)}
                      className={`rounded-md px-2 py-1.5 transition-all ${
                        active
                          ? 'bg-white font-semibold text-orange-700 shadow-2xs ring-1 ring-stone-200'
                          : 'text-stone-600 hover:text-stone-900'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>

              {authSubTab === 'live' && (
                <div className="space-y-2.5 text-xs text-stone-600">
                  <p className="leading-relaxed">
                    Log into Okta, Google Workspace, Azure AD, or OTP portals in an isolated browser container and save encrypted cookies.
                  </p>
                  <button
                    type="button"
                    onClick={() => setShowLiveAuthModal(true)}
                    className="w-full rounded-lg border border-stone-300 bg-white py-2 text-xs font-semibold text-stone-800 hover:border-orange-300 hover:bg-amber-50 hover:text-orange-800"
                  >
                    Open Interactive Browser
                  </button>
                </div>
              )}

              {authSubTab === 'form' && (
                <div className="space-y-2.5">
                  <div>
                    <input
                      type="text"
                      inputMode="url"
                      aria-invalid={Boolean(formAuthErrors.loginUrl)}
                      aria-describedby={formAuthErrors.loginUrl ? 'form-login-url-error' : undefined}
                      value={formLoginUrl}
                      onChange={(e) => {
                        setFormLoginUrl(e.target.value);
                        if (formAuthErrors.loginUrl) {
                          setFormAuthErrors((prev) => ({ ...prev, loginUrl: undefined }));
                        }
                      }}
                      placeholder="Login URL (https://staging.app.com/login)"
                      className={`w-full rounded-lg border px-3 py-1.5 text-xs text-stone-900 placeholder:text-stone-400 ${
                        formAuthErrors.loginUrl ? 'border-red-400 bg-red-50/40' : 'border-stone-300 bg-white'
                      }`}
                    />
                    <FieldError id="form-login-url-error" message={formAuthErrors.loginUrl} />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <input
                        type="text"
                        aria-invalid={Boolean(formAuthErrors.username)}
                        aria-describedby={formAuthErrors.username ? 'form-username-error' : undefined}
                        value={formUsername}
                        onChange={(e) => {
                          setFormUsername(e.target.value);
                          if (formAuthErrors.username) {
                            setFormAuthErrors((prev) => ({ ...prev, username: undefined }));
                          }
                        }}
                        placeholder="Email / username"
                        className={`w-full rounded-lg border px-3 py-1.5 text-xs text-stone-900 placeholder:text-stone-400 ${
                          formAuthErrors.username ? 'border-red-400 bg-red-50/40' : 'border-stone-300 bg-white'
                        }`}
                      />
                      <FieldError id="form-username-error" message={formAuthErrors.username} />
                    </div>
                    <div>
                      <input
                        type="password"
                        aria-invalid={Boolean(formAuthErrors.password)}
                        aria-describedby={formAuthErrors.password ? 'form-password-error' : undefined}
                        value={formPassword}
                        onChange={(e) => {
                          setFormPassword(e.target.value);
                          if (formAuthErrors.password) {
                            setFormAuthErrors((prev) => ({ ...prev, password: undefined }));
                          }
                        }}
                        placeholder="Password (encrypted)"
                        className={`w-full rounded-lg border px-3 py-1.5 text-xs text-stone-900 placeholder:text-stone-400 ${
                          formAuthErrors.password ? 'border-red-400 bg-red-50/40' : 'border-stone-300 bg-white'
                        }`}
                      />
                      <FieldError id="form-password-error" message={formAuthErrors.password} />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={formProfileName}
                      onChange={(e) => setFormProfileName(e.target.value)}
                      placeholder="Profile name"
                      className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs text-stone-900 placeholder:text-stone-400"
                    />
                    <input
                      type="text"
                      value={formPostLoginPattern}
                      onChange={(e) => setFormPostLoginPattern(e.target.value)}
                      placeholder="Post-login URL keyword"
                      className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs text-stone-900 placeholder:text-stone-400"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={formRoleLabel}
                      onChange={(e) => setFormRoleLabel(e.target.value)}
                      placeholder="Role label (e.g. QA User)"
                      className="flex-1 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs text-stone-900 placeholder:text-stone-400"
                    />
                    <button
                      type="button"
                      onClick={handleSaveFormAuthProfile}
                      className="rounded-lg bg-orange-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-orange-700"
                    >
                      Save Login
                    </button>
                  </div>
                </div>
              )}

              {authSubTab === 'json' && (
                <div className="space-y-2">
                  <div>
                    <textarea
                      id="storage-state"
                      rows={3}
                      aria-invalid={Boolean(jsonAuthErrors.storageState)}
                      aria-describedby={jsonAuthErrors.storageState ? 'storage-state-error' : undefined}
                      value={inlineStorageStateJson}
                      onChange={(e) => {
                        const val = e.target.value;
                        setInlineStorageStateJson(val);
                        try {
                          if (val.trim()) window.sessionStorage.setItem(INLINE_AUTH_STORAGE_KEY, val);
                          else window.sessionStorage.removeItem(INLINE_AUTH_STORAGE_KEY);
                        } catch {
                          // Ignore storage errors
                        }
                        if (jsonAuthErrors.storageState) {
                          setJsonAuthErrors((prev) => ({ ...prev, storageState: undefined }));
                        }
                      }}
                      placeholder='Paste Playwright storageState JSON...'
                      className={`w-full rounded-lg border px-3 py-2 font-mono text-[11px] text-stone-900 placeholder:text-stone-400 ${
                        jsonAuthErrors.storageState ? 'border-red-400 bg-red-50/40' : 'border-stone-300 bg-white'
                      }`}
                    />
                    <FieldError id="storage-state-error" message={jsonAuthErrors.storageState} />
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowNewProfileForm((v) => !v)}
                    className="text-xs font-semibold text-orange-700 hover:underline"
                  >
                    {showNewProfileForm ? 'Hide Save Options' : '+ Encrypt & Save as Reusable Profile'}
                  </button>
                  {showNewProfileForm && (
                    <div className="space-y-2 pt-1">
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <input
                            type="text"
                            aria-invalid={Boolean(jsonAuthErrors.profileName)}
                            aria-describedby={jsonAuthErrors.profileName ? 'json-profile-name-error' : undefined}
                            value={newProfileName}
                            onChange={(e) => {
                              setNewProfileName(e.target.value);
                              if (jsonAuthErrors.profileName) {
                                setJsonAuthErrors((prev) => ({ ...prev, profileName: undefined }));
                              }
                            }}
                            placeholder="Profile name"
                            className={`w-full rounded-lg border px-2.5 py-1.5 text-xs text-stone-900 ${
                              jsonAuthErrors.profileName ? 'border-red-400 bg-red-50/40' : 'border-stone-300 bg-white'
                            }`}
                          />
                          <FieldError id="json-profile-name-error" message={jsonAuthErrors.profileName} />
                        </div>
                        <input
                          type="text"
                          value={newProfileRole}
                          onChange={(e) => setNewProfileRole(e.target.value)}
                          placeholder="Role label"
                          className="h-fit rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs text-stone-900"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={handleSaveAuthProfile}
                        className="w-full rounded-lg bg-orange-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-orange-700"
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

      {/* Audit History Table */}
      <section aria-labelledby="history-heading" className="rounded-xl border border-stone-200/90 bg-white p-6 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-stone-100 pb-4">
          <div className="flex items-center gap-2.5">
            <h2 id="history-heading" className="text-base font-semibold text-stone-900">
              Recent Audits
            </h2>
            <InfoTooltip
              label="About Recent Audits"
              title="Workspace Audit History"
              description="Open any audit to inspect annotated element screenshots, keyboard focus order maps, NVDA/Virtual SR speech logs, and export PDF or VPAT 2.5 reports."
            />
            <span
              className={`rounded-full px-2.5 py-0.5 text-xs font-semibold tabular-nums ${
                quotaFull
                  ? 'bg-red-50 text-red-700 ring-1 ring-red-200'
                  : 'bg-amber-50 text-amber-800 ring-1 ring-amber-200'
              }`}
            >
              {scans.length} / {maxStoredScans}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="relative">
              <SearchIcon className="pointer-events-none absolute left-3 top-2 h-3.5 w-3.5 text-stone-400" />
              <input
                type="search"
                aria-label="Filter audits by URL or auth profile"
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                placeholder="Filter by URL or session..."
                className="w-52 rounded-lg border border-stone-300 bg-white py-1.5 pl-8 pr-3 text-xs text-stone-900 placeholder:text-stone-400 focus:border-orange-500"
              />
            </div>

            <div className="inline-flex rounded-lg border border-stone-200 bg-stone-100/80 p-0.5 text-xs font-medium">
              {(['all', 'completed', 'running', 'failed'] as const).map((st) => {
                const active = historyStatusFilter === st;
                return (
                  <button
                    key={st}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setHistoryStatusFilter(st)}
                    className={`rounded-md px-2.5 py-1 capitalize transition-all ${
                      active
                        ? 'bg-orange-600 font-semibold text-white shadow-2xs'
                        : 'text-stone-600 hover:bg-white hover:text-stone-900'
                    }`}
                  >
                    {st}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="mt-4 overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-stone-200 bg-stone-50/80 text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                <th className="rounded-l-lg px-3 py-2.5">Target Application</th>
                <th className="px-3 py-2.5">Status</th>
                <th className="px-3 py-2.5">Score</th>
                <th className="px-3 py-2.5">Coverage</th>
                <th className="px-3 py-2.5">Started</th>
                <th className="rounded-r-lg px-3 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {filteredScans.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-sm text-stone-500">
                    {scans.length === 0
                      ? 'No audits yet. Enter any URL above to run your first WCAG 2.2 audit.'
                      : 'No audits match the current filter.'}
                  </td>
                </tr>
              ) : (
                filteredScans.map((scan) => {
                  const scoreColors = getScoreColors(scan.score);
                  return (
                    <tr key={scan.id} className="transition-colors hover:bg-amber-50/40">
                      <td className="px-3 py-3.5">
                        <div className="max-w-xs truncate font-medium text-stone-900 sm:max-w-sm">
                          <Link href={`/scans/${scan.id}`} className="hover:text-orange-700 hover:underline">
                            {scan.targetUrl}
                          </Link>
                        </div>
                        {scan.authProfile && (
                          <span className="mt-1 inline-flex items-center gap-1 rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-900 ring-1 ring-amber-200/70">
                            <LockIcon className="h-3 w-3 text-orange-600" />
                            {scan.authProfile.name} ({scan.authProfile.roleLabel})
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-3.5">
                        <ScanStatusBadge status={scan.status} />
                      </td>
                      <td className="px-3 py-3.5">
                        {scan.score !== null ? (
                          <div className="flex items-center gap-2.5">
                            <span className={`rounded-md px-2 py-0.5 text-xs font-semibold tabular-nums ${scoreColors.badge}`}>
                              {scan.score}/100
                            </span>
                            <div className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-stone-100 sm:block">
                              <div
                                className="h-full rounded-full"
                                style={{ width: `${scan.score}%`, backgroundColor: scoreColors.ring }}
                              />
                            </div>
                          </div>
                        ) : (
                          <span className="text-xs text-stone-400">—</span>
                        )}
                      </td>
                      <td className="px-3 py-3.5 text-xs tabular-nums text-stone-600">
                        <span className="font-semibold text-stone-800">{scan.pagesScanned}</span> pages ·{' '}
                        <span className="font-semibold text-stone-800">{scan.statesExplored}</span> states ·{' '}
                        <span>{scan.totalRawIssues} raw</span>
                      </td>
                      <td className="px-3 py-3.5 text-xs text-stone-500">
                        {formatDateTime(scan.startedAt)}
                      </td>
                      <td className="px-3 py-3.5 text-right">
                        <div className="inline-flex items-center gap-2">
                          <Link
                            href={`/scans/${scan.id}`}
                            className="rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-medium text-stone-700 hover:border-orange-300 hover:bg-amber-50 hover:text-orange-800"
                          >
                            View Report
                          </Link>
                          <button
                            type="button"
                            aria-label={`Delete report for ${scan.targetUrl}`}
                            onClick={() => setDeleteTarget(scan)}
                            className="rounded-lg border border-transparent p-1.5 text-stone-400 hover:border-red-200 hover:bg-red-50 hover:text-red-700"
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
          pushToast(
            'success',
            'Live Session Captured',
            `Encrypted live session "${profile.name}". Ready to run authenticated audit.`,
          );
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

      <ToastStack
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />
    </div>
  );
}

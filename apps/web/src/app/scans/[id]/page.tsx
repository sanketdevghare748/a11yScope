'use client';

import { useEffect, useMemo, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import type { GuidedChecklistItem, ScanProgressLogEntry, ScanReport } from '@a11yscope/shared';
import { getApiUrl } from '../../../lib/api-url';
import {
  SESSION_RESET_EVENT,
  ensureSession,
  sessionFetch,
  withSessionQuery,
} from '../../../lib/session-client';
import {
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  SearchIcon,
  TrashIcon,
} from '../../../components/Icons';
import {
  AlertBanner,
  ConfirmDialog,
  ImageLightbox,
  ScanStatusBadge,
  ScoreRing,
  ToastStack,
  getEngineDisplayName,
  getScoreColors,
  getSeverityBadgeClass,
  type FeedbackVariant,
  type ToastItem,
} from '../../../components/UiPrimitives';

interface ScanApiRecord {
  id: string;
  status: string;
  targetUrl: string;
  score: number | null;
  errorMessage?: string | null;
  reportJson?: ScanReport | null;
  guidedChecklist?: GuidedChecklistItem[];
  logs?: ScanProgressLogEntry[];
}

const PIPELINE_STAGES = [
  { id: 'Setup', label: 'Setup' },
  { id: 'Auth', label: 'Auth Context' },
  { id: 'Discovery', label: 'Crawl & Routes' },
  { id: 'Audit', label: 'Engines (DOM / KB / SR)' },
  { id: 'Report', label: 'Clustering & Report' },
] as const;

function getPipelineStageIndex(logs: ScanProgressLogEntry[], status: string): number {
  if (status === 'completed') return PIPELINE_STAGES.length;
  const phases = logs.map((l) => l.phase.toLowerCase());
  if (phases.some((p) => p.includes('cluster') || p.includes('report') || p.includes('complete'))) return 4;
  if (phases.some((p) => p.includes('audit') || p.includes('engine') || p.includes('tier') || p.includes('keyboard') || p.includes('nvda'))) return 3;
  if (phases.some((p) => p.includes('discover') || p.includes('crawl') || p.includes('page'))) return 2;
  if (phases.some((p) => p.includes('auth'))) return 1;
  return 0;
}

export default function ScanReportPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [scan, setScan] = useState<ScanApiRecord | null>(null);
  const [activeTab, setActiveTab] = useState<'issues' | 'pages' | 'keyboard' | 'nvda' | 'wcag55' | 'checklist' | 'logs'>('issues');

  // Issue filters
  const [confidenceFilter, setConfidenceFilter] = useState<'all' | 'verified' | 'likely' | 'needs_review'>('likely');
  const [severityFilter, setSeverityFilter] = useState<string>('all');
  const [engineFilter, setEngineFilter] = useState<string>('all');
  const [showDismissed, setShowDismissed] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedPageIdx, setSelectedPageIdx] = useState(0);
  const [updatingClusterId, setUpdatingClusterId] = useState<string | null>(null);

  // Matrix & speech filters
  const [matrixStatusFilter, setMatrixStatusFilter] = useState<string>('all');
  const [matrixLevelFilter, setMatrixLevelFilter] = useState<string>('all');
  const [speechSearch, setSpeechSearch] = useState('');

  // Manual review checklist state
  const [savingCriterion, setSavingCriterion] = useState<string | null>(null);
  const [savedNoteId, setSavedNoteId] = useState<string | null>(null);
  const [notesDraft, setNotesDraft] = useState<Record<string, string>>({});
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [copiedLogs, setCopiedLogs] = useState(false);

  function pushToast(variant: FeedbackVariant, title: string, message: string) {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-2), { id, variant, title, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, variant === 'error' ? 7000 : 4500);
  }

  // Batch continuation & modal state
  const [selectedNextUrls, setSelectedNextUrls] = useState<string[]>([]);
  const [continuingBatch, setContinuingBatch] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [lightbox, setLightbox] = useState<{ src: string; alt: string; caption?: string } | null>(null);

  async function fetchScan() {
    try {
      const sess = await ensureSession();
      setSessionToken(sess.token);
      const res = await sessionFetch(`/api/scans/${params.id}`);
      if (res.ok) {
        setLoadError(null);
        const data = (await res.json()) as ScanApiRecord;
        setScan(data);
        const list = data.guidedChecklist || data.reportJson?.guidedChecklist || [];
        const initialNotes: Record<string, string> = {};
        for (const item of list) {
          if (item.reviewerNotes) initialNotes[item.criterionId] = item.reviewerNotes;
        }
        setNotesDraft((prev) => ({ ...initialNotes, ...prev }));
        return data;
      }
      setLoadError(
        res.status === 404
          ? 'This audit report does not belong to your current tab session, has expired, or was deleted.'
          : `Failed to load report (HTTP ${res.status}).`,
      );
      return null;
    } catch {
      setLoadError('Unable to reach the AxLoom API server. Please verify the service is running.');
      return null;
    }
  }

  useEffect(() => {
    const onSessionReset = () => {
      setScan(null);
      setLoadError('Your session ended or expired. Reports, screenshots, and credentials for that session were removed.');
    };
    window.addEventListener(SESSION_RESET_EVENT, onSessionReset);
    return () => window.removeEventListener(SESSION_RESET_EVENT, onSessionReset);
  }, []);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setInterval> | null = null;

    const startPolling = () => {
      if (timer) return;
      timer = setInterval(async () => {
        const updated = await fetchScan();
        if (updated && updated.status !== 'queued' && updated.status !== 'running' && timer) {
          clearInterval(timer);
          timer = null;
          setContinuingBatch(false);
        }
      }, 1500);
    };

    const init = async () => {
      const current = await fetchScan();
      if (active && current && (current.status === 'queued' || current.status === 'running')) {
        startPolling();
      }
    };

    void init();
    return () => {
      active = false;
      if (timer) clearInterval(timer);
    };
  }, [params.id, continuingBatch]);

  async function handleContinueScan(urls?: string[], batchSize = 5) {
    setContinuingBatch(true);
    try {
      const res = await sessionFetch(`/api/scans/${params.id}/continue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urls, batchSize }),
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(errBody?.error || `HTTP ${res.status}`);
      }
      const data = (await res.json()) as { batchUrls: string[] };
      if (data.batchUrls.length === 0) {
        setContinuingBatch(false);
        pushToast('info', 'Crawl Complete', 'All discovered pages have already been scanned.');
        return;
      }
      setSelectedNextUrls([]);
      pushToast(
        'info',
        'Batch Queued',
        `Scanning ${data.batchUrls.length} additional page(s) and merging into this unified report...`,
      );
      await fetchScan();
    } catch (err) {
      setContinuingBatch(false);
      pushToast('error', 'Continuation Failed', `Failed to continue scan: ${(err as Error).message}`);
    }
  }

  async function handleDeleteReport() {
    setDeleting(true);
    try {
      const res = await sessionFetch(`/api/scans/${params.id}`, { method: 'DELETE' });
      if (res.ok) {
        router.push('/');
      } else {
        pushToast('error', 'Delete Failed', 'Failed to delete audit report.');
        setShowDeleteModal(false);
      }
    } catch {
      pushToast('error', 'Network Error', 'Could not connect to delete this audit report.');
      setShowDeleteModal(false);
    } finally {
      setDeleting(false);
    }
  }

  async function updateIssueReview(clusterId: string, reviewStatus: 'open' | 'confirmed' | 'dismissed') {
    setUpdatingClusterId(clusterId);
    try {
      const res = await sessionFetch(`/api/scans/${params.id}/issues/${clusterId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reviewStatus }),
      });
      if (res.ok) {
        const result = (await res.json()) as { score: number; reviewStatus: string };
        pushToast(
          'success',
          'Issue Updated',
          `Marked issue as "${reviewStatus}" (Score recalculated: ${result.score}/100).`,
        );
        await fetchScan();
      } else {
        pushToast('error', 'Update Failed', `Could not update issue status (HTTP ${res.status}).`);
      }
    } catch {
      pushToast('error', 'Network Error', 'Could not reach the API server to update issue status.');
    } finally {
      setUpdatingClusterId(null);
    }
  }

  async function updateChecklist(
    criterionId: string,
    status: 'pending' | 'pass' | 'fail' | 'not_applicable',
    isNoteSave = false,
  ) {
    setSavingCriterion(criterionId);
    try {
      const res = await sessionFetch(`/api/scans/${params.id}/checklist/${criterionId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status,
          reviewerNotes: notesDraft[criterionId] ?? undefined,
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await fetchScan();
      if (isNoteSave) {
        setSavedNoteId(criterionId);
        setTimeout(() => setSavedNoteId((curr) => (curr === criterionId ? null : curr)), 2000);
      }
      pushToast(
        'success',
        'Review Saved',
        `Saved manual review for WCAG ${criterionId}: ${status.replace('_', ' ').toUpperCase()}.`,
      );
    } catch (err) {
      pushToast('error', 'Save Failed', `Error saving manual review for ${criterionId}: ${(err as Error).message}`);
    } finally {
      setSavingCriterion(null);
    }
  }

  const report = scan?.reportJson || null;
  const logs = scan?.logs || report?.logs || [];
  const checklistItems = scan?.guidedChecklist || report?.guidedChecklist || [];
  const pendingPages = (report?.discoveredPages || []).filter((d) => d.status === 'pending');

  const severityCounts = useMemo(() => {
    const counts = { critical: 0, serious: 0, moderate: 0, minor: 0 };
    for (const c of report?.clusteredIssues || []) {
      if (c.reviewStatus === 'dismissed') continue;
      if (c.severity in counts) {
        counts[c.severity as keyof typeof counts] += 1;
      }
    }
    return counts;
  }, [report]);

  const filteredIssues = (report?.clusteredIssues || []).filter((c) => {
    if (!showDismissed && c.reviewStatus === 'dismissed') return false;
    if (confidenceFilter === 'verified' && c.confidence < 0.9) return false;
    if (confidenceFilter === 'likely' && c.confidence < 0.75) return false;
    if (confidenceFilter === 'needs_review' && c.confidence >= 0.75 && !c.needsHumanReview) return false;
    if (severityFilter !== 'all' && c.severity !== severityFilter) return false;
    if (engineFilter !== 'all' && c.engine !== engineFilter) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const hay = `${c.title} ${c.description} ${c.sampleSelector} ${c.wcagCriteria.join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const activePage = report?.pageResults[selectedPageIdx] || report?.pageResults[0];

  const filteredMatrix = (report?.criterionBreakdown || []).filter((sc) => {
    if (matrixStatusFilter !== 'all' && sc.status !== matrixStatusFilter) return false;
    if (matrixLevelFilter !== 'all' && sc.level !== matrixLevelFilter) return false;
    return true;
  });

  const filteredSpeech = (activePage?.speechEvents || []).filter((ev) => {
    if (!speechSearch.trim()) return true;
    const q = speechSearch.toLowerCase();
    return `${ev.engine} ${ev.action} ${ev.spokenPhrase}`.toLowerCase().includes(q);
  });

  if (!scan) {
    if (loadError) {
      return (
        <div className="space-y-4">
          <AlertBanner variant="error" title="Unable to Load Audit Report" message={loadError} />
          <div>
            <Link
              href="/"
              className="inline-flex items-center rounded-xl border border-stone-300 bg-white px-4 py-2 text-xs font-semibold text-stone-800 hover:border-orange-300 hover:bg-amber-50 hover:text-orange-800"
            >
              Return to Workspace
            </Link>
          </div>
        </div>
      );
    }
    return (
      <div className="flex h-64 flex-col items-center justify-center gap-3 rounded-xl border border-stone-200 bg-white">
        <div className="h-7 w-7 animate-spin rounded-full border-2 border-stone-200 border-t-orange-600" />
        <p className="text-sm font-medium text-stone-600">Loading accessibility compliance report...</p>
      </div>
    );
  }

  const apiBase = getApiUrl();
  const stageIdx = getPipelineStageIndex(logs, scan.status);

  const renderLogConsole = (entries: ScanProgressLogEntry[], title: string) => (
    <div className="overflow-hidden rounded-xl border border-stone-800 bg-stone-950 text-stone-100 shadow-sm">
      <div className="flex items-center justify-between border-b border-stone-800 px-4 py-2.5">
        <div className="flex items-center gap-2">
          <span className="h-2 w-2 rounded-full bg-amber-400" />
          <h2 className="text-xs font-semibold uppercase tracking-wider text-stone-200">{title}</h2>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-xs tabular-nums text-stone-400">{entries.length} event(s)</span>
          <button
            type="button"
            onClick={() => {
              const txt = entries.map((e) => `${e.timestamp} [${e.phase}] ${e.message}`).join('\n');
              void navigator.clipboard?.writeText(txt);
              setCopiedLogs(true);
              setTimeout(() => setCopiedLogs(false), 2000);
            }}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-all ${
              copiedLogs
                ? 'border-emerald-500 bg-emerald-600 text-white'
                : 'border-stone-700 text-stone-300 hover:bg-stone-800 hover:text-white'
            }`}
          >
            {copiedLogs ? <CheckIcon className="h-3 w-3" /> : <CopyIcon className="h-3 w-3" />}
            {copiedLogs ? 'Copied!' : 'Copy'}
          </button>
        </div>
      </div>
      <div className="max-h-96 space-y-1.5 overflow-y-auto p-4 font-mono text-xs">
        {entries.length === 0 ? (
          <p className="text-stone-400">Waiting for worker log stream...</p>
        ) : (
          entries.map((entry, idx) => (
            <div key={idx} className="leading-relaxed">
              <span className="text-stone-500">{new Date(entry.timestamp).toLocaleTimeString()}</span>{' '}
              <span
                className={
                  entry.level === 'error'
                    ? 'font-semibold text-red-400'
                    : entry.level === 'action'
                      ? 'font-semibold text-amber-300'
                      : 'font-semibold text-orange-400'
                }
              >
                [{entry.phase}]
              </span>{' '}
              <span className="text-stone-200">{entry.message}</span>
            </div>
          ))
        )}
      </div>
    </div>
  );

  return (
    <div className="space-y-6">
      {/* Report Header */}
      <div className="rounded-xl border border-stone-200/90 bg-white p-6 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1.5">
            <div className="flex items-center gap-2 text-xs font-medium text-stone-500">
              <Link href="/" className="font-semibold text-orange-700 hover:underline">
                Workspace
              </Link>
              <span>/</span>
              <span>Audit Report</span>
              <span className="font-mono text-stone-400">({scan.id})</span>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <h1 className="truncate text-xl font-bold tracking-tight text-stone-900 sm:text-2xl">
                {scan.targetUrl}
              </h1>
              <ScanStatusBadge status={scan.status} />
            </div>

            {report && (
              <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
                <span className="rounded-md bg-amber-50 px-2.5 py-0.5 font-medium text-amber-900 ring-1 ring-amber-200/70">
                  {report.pagesScanned} page(s) crawled
                </span>
                <span className="rounded-md bg-stone-100 px-2.5 py-0.5 font-medium text-stone-700">
                  {report.statesExplored} interactive states
                </span>
                <span className="rounded-md bg-stone-100 px-2.5 py-0.5 font-medium text-stone-700">
                  AI:{' '}
                  {report.aiProviderUsed === 'none'
                    ? 'Deterministic Only'
                    : `${report.aiProviderUsed} (${report.aiModelUsed || 'default'})`}
                </span>
                <span className="rounded-md bg-stone-100 px-2.5 py-0.5 font-medium text-stone-700">
                  Best Practices: {report.includeBestPractices ? 'Included' : 'Excluded'}
                </span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {report && pendingPages.length > 0 && scan.status !== 'running' && (
              <button
                type="button"
                disabled={continuingBatch}
                onClick={() => handleContinueScan(undefined, 5)}
                className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-emerald-700 disabled:opacity-60"
              >
                {continuingBatch ? 'Queuing Batch...' : `Scan Next ${Math.min(5, pendingPages.length)} Pages`}
              </button>
            )}
            {report && (
              <>
                <a
                  href={withSessionQuery(`${apiBase}/api/scans/${scan.id}/pdf`, sessionToken)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-xs font-semibold text-stone-800 hover:border-orange-300 hover:bg-amber-50 hover:text-orange-800"
                >
                  <DownloadIcon className="h-3.5 w-3.5" />
                  PDF Report
                </a>
                <a
                  href={withSessionQuery(`${apiBase}/api/scans/${scan.id}/vpat`, sessionToken)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-orange-700 via-orange-600 to-amber-500 px-3.5 py-2 text-xs font-semibold text-white shadow-xs hover:from-orange-800 hover:via-orange-700 hover:to-amber-600"
                >
                  <DownloadIcon className="h-3.5 w-3.5" />
                  VPAT 2.5
                </a>
              </>
            )}
            <button
              type="button"
              onClick={() => setShowDeleteModal(true)}
              aria-label="Delete report"
              className="inline-flex items-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-semibold text-red-700 hover:bg-red-600 hover:text-white"
            >
              <TrashIcon className="h-3.5 w-3.5" />
              Delete
            </button>
          </div>
        </div>
      </div>

      {!report ? (
        <div className="space-y-5">
          {scan.errorMessage && (
            <AlertBanner
              variant="error"
              title="Audit Execution Failed"
              message={scan.errorMessage}
            />
          )}
          <div className="rounded-xl border border-stone-200 bg-white p-6 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-stone-900">Audit Execution Pipeline</h2>
              {!scan.errorMessage && (
                <span className="text-xs font-medium text-orange-700">Auto-refreshing every 1.5s</span>
              )}
            </div>
            <ol className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-5">
              {PIPELINE_STAGES.map((stage, i) => {
                const done = i < stageIdx;
                const active = i === stageIdx && !scan.errorMessage;
                return (
                  <li
                    key={stage.id}
                    className={`rounded-xl border px-3 py-2.5 text-xs font-semibold ${
                      done
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                        : active
                          ? 'border-orange-300 bg-amber-50 text-orange-900'
                          : 'border-stone-200 bg-stone-50 text-stone-500'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className={`h-2 w-2 rounded-full ${
                          done ? 'bg-emerald-600' : active ? 'animate-pulse bg-orange-500' : 'bg-stone-300'
                        }`}
                      />
                      <span>{stage.label}</span>
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>
          {renderLogConsole(logs, 'Live Worker Execution Stream')}
        </div>
      ) : (
        <>
          {(scan.status === 'running' || scan.status === 'queued') && (
            <div className="space-y-3">
              <AlertBanner
                variant="info"
                compact
                title="Continuation In Progress"
                message="Scanning additional pages and merging findings into this unified report..."
              />
              {renderLogConsole(logs.slice(-12), 'Live Continuation Stream')}
            </div>
          )}

          {/* Executive Summary KPI Row */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="flex items-center gap-4 rounded-xl border border-stone-200/90 bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
              <ScoreRing score={report.score} size={68} />
              <div>
                <div className="text-xs font-medium text-stone-500">Readiness Score</div>
                <div className={`mt-0.5 text-base font-bold ${getScoreColors(report.score).text}`}>
                  {getScoreColors(report.score).label}
                </div>
                <div className="text-xs text-stone-400">WCAG 2.2 AA</div>
              </div>
            </div>

            <div className="rounded-xl border border-stone-200/90 bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
              <div className="flex items-center justify-between text-xs font-medium text-stone-500">
                <span>Severity Breakdown</span>
                {severityFilter !== 'all' && (
                  <button
                    type="button"
                    onClick={() => setSeverityFilter('all')}
                    className="font-semibold text-orange-700 hover:underline"
                  >
                    Reset
                  </button>
                )}
              </div>
              <div className="mt-2.5 grid grid-cols-2 gap-1.5 text-xs">
                {(
                  [
                    ['critical', 'Critical', severityCounts.critical],
                    ['serious', 'Serious', severityCounts.serious],
                    ['moderate', 'Moderate', severityCounts.moderate],
                    ['minor', 'Minor', severityCounts.minor],
                  ] as const
                ).map(([sev, label, count]) => {
                  const isActive = severityFilter === sev;
                  return (
                    <button
                      key={sev}
                      type="button"
                      aria-pressed={isActive}
                      onClick={() => {
                        setSeverityFilter(isActive ? 'all' : sev);
                        setActiveTab('issues');
                      }}
                      className={`flex items-center justify-between rounded-lg border px-2.5 py-1 font-medium transition-all ${getSeverityBadgeClass(sev, isActive)}`}
                    >
                      <span>{label}</span>
                      <span className="font-semibold tabular-nums">{count}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="rounded-xl border border-stone-200/90 bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
              <div className="text-xs font-medium text-stone-500">Root-Cause Clusters</div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="text-3xl font-bold tabular-nums text-stone-900">{report.clusteredIssues.length}</span>
                <span className="text-xs text-stone-500">({report.totalRawIssues} raw events)</span>
              </div>
              <p className="mt-2 text-xs text-stone-500">
                Audited {report.selectedWcagCriteria?.length || 55}/55 WCAG criteria
              </p>
            </div>

            <div className="rounded-xl border border-stone-200/90 bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
              <div className="text-xs font-medium text-stone-500">Manual QA Left</div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="text-3xl font-bold tabular-nums text-orange-600">
                  {checklistItems.filter((i) => i.status === 'pending').length}
                </span>
                <span className="text-xs text-stone-500">/ {checklistItems.length} pending</span>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab('checklist')}
                className="mt-2 text-xs font-semibold text-orange-700 hover:underline"
              >
                Review pending checks &rarr;
              </button>
            </div>
          </div>

          {/* Underline Tabs */}
          <div role="tablist" aria-label="Audit Report Sections" className="flex flex-wrap gap-1 border-b border-stone-200">
            {(
              [
                ['issues', `Issues (${report.clusteredIssues.length})`],
                ['pages', `Pages (${report.pagesScanned}/${(report.discoveredPages || []).length})`],
                ['keyboard', 'Keyboard & Focus'],
                ['nvda', 'Screen Reader Log'],
                ['wcag55', 'WCAG 2.2 Matrix'],
                ['checklist', `Manual QA (${checklistItems.length})`],
                ['logs', `Logs (${logs.length})`],
              ] as const
            ).map(([key, label]) => {
              const active = activeTab === key;
              return (
                <button
                  key={key}
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTab(key)}
                  className={`-mb-px border-b-2 px-4 py-2.5 text-xs font-semibold transition-colors sm:text-sm ${
                    active
                      ? 'border-orange-600 bg-amber-50/60 text-orange-800'
                      : 'border-transparent text-stone-600 hover:border-stone-300 hover:text-stone-900'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {/* TAB 1: Clustered Issues */}
          {activeTab === 'issues' && (
            <section className="space-y-4">
              <div className="grid grid-cols-1 gap-3 rounded-xl border border-stone-200 bg-white p-4 shadow-[0_1px_2px_rgba(28,25,23,0.04)] md:grid-cols-5">
                <div>
                  <label htmlFor="search-issues" className="block text-xs font-medium text-stone-700">
                    Search Issues / Selector / WCAG
                  </label>
                  <div className="relative mt-1">
                    <SearchIcon className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-stone-400" />
                    <input
                      id="search-issues"
                      type="search"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="e.g. 2.4.7, button, focus..."
                      className="w-full rounded-lg border border-stone-300 bg-white py-1.5 pl-8 pr-2.5 text-xs text-stone-900 placeholder:text-stone-400"
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor="engine-filter" className="block text-xs font-medium text-stone-700">
                    Engine / Source
                  </label>
                  <select
                    id="engine-filter"
                    value={engineFilter}
                    onChange={(e) => setEngineFilter(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs text-stone-900"
                  >
                    <option value="all">All Engines ({report.clusteredIssues.length})</option>
                    <option value="E3_SCREEN_READER_NVDA">
                      Screen Reader / NVDA ({report.clusteredIssues.filter((c) => c.engine === 'E3_SCREEN_READER_NVDA').length})
                    </option>
                    <option value="E2_STATEFUL_KEYBOARD">
                      Keyboard &amp; Focus ({report.clusteredIssues.filter((c) => c.engine === 'E2_STATEFUL_KEYBOARD').length})
                    </option>
                    <option value="E1_DOM">
                      DOM Rules ({report.clusteredIssues.filter((c) => c.engine === 'E1_DOM').length})
                    </option>
                    <option value="E4_MULTIMODAL_AI">
                      Vision AI ({report.clusteredIssues.filter((c) => c.engine === 'E4_MULTIMODAL_AI').length})
                    </option>
                  </select>
                </div>
                <div>
                  <label htmlFor="severity-filter" className="block text-xs font-medium text-stone-700">
                    Severity
                  </label>
                  <select
                    id="severity-filter"
                    value={severityFilter}
                    onChange={(e) => setSeverityFilter(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs text-stone-900"
                  >
                    <option value="all">All Severities</option>
                    <option value="critical">Critical</option>
                    <option value="serious">Serious</option>
                    <option value="moderate">Moderate</option>
                    <option value="minor">Minor</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="confidence-filter" className="block text-xs font-medium text-stone-700">
                    Confidence
                  </label>
                  <select
                    id="confidence-filter"
                    value={confidenceFilter}
                    onChange={(e) => setConfidenceFilter(e.target.value as 'all' | 'verified' | 'likely' | 'needs_review')}
                    className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs text-stone-900"
                  >
                    <option value="verified">Verified High Confidence (&ge; 90%)</option>
                    <option value="likely">Likely &amp; Verified (&ge; 75%)</option>
                    <option value="all">All Detections ({report.clusteredIssues.length})</option>
                    <option value="needs_review">Needs Human Review (&lt; 75%)</option>
                  </select>
                </div>
                <div className="flex flex-col justify-end gap-1.5 text-xs text-stone-600">
                  <label className="flex cursor-pointer items-center gap-1.5 font-medium">
                    <input
                      type="checkbox"
                      checked={showDismissed}
                      onChange={(e) => setShowDismissed(e.target.checked)}
                      className="accent-orange-600"
                    />
                    Show dismissed items
                  </label>
                  <span className="tabular-nums">
                    Showing <strong className="text-stone-900">{filteredIssues.length}</strong> of {report.clusteredIssues.length} clusters
                  </span>
                </div>
              </div>

              {filteredIssues.length === 0 ? (
                <div className="rounded-xl border border-stone-200 bg-white p-10 text-center text-sm text-stone-500">
                  No issue clusters match your active filters. Try selecting &ldquo;All Detections&rdquo; or resetting severity filters.
                </div>
              ) : (
                filteredIssues.map((issue) => {
                  const screenshotUrl = issue.screenshotPath
                    ? withSessionQuery(`${apiBase}/api/artifacts/${issue.screenshotPath}`, sessionToken)
                    : null;
                  const isConfirmed = issue.reviewStatus === 'confirmed';
                  const isDismissed = issue.reviewStatus === 'dismissed';
                  const isUpdating = updatingClusterId === issue.clusterId;

                  return (
                    <article
                      key={issue.clusterId}
                      className={`rounded-xl border bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.04)] transition-all ${
                        isDismissed
                          ? 'border-stone-200 opacity-65'
                          : isConfirmed
                            ? 'border-emerald-400 ring-1 ring-emerald-400/25'
                            : 'border-stone-200'
                      }`}
                    >
                      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                        <div className="lg:col-span-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold uppercase ${getSeverityBadgeClass(issue.severity)}`}
                              >
                                {issue.severity}
                              </span>
                              <span className="rounded-md border border-stone-200 bg-stone-50 px-2 py-0.5 text-xs font-medium text-stone-700">
                                {issue.isBestPractice
                                  ? 'Best Practice'
                                  : `WCAG ${issue.wcagCriteria.join(', ')} (Level ${issue.level})`}
                              </span>
                              <span className="rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-900">
                                {getEngineDisplayName(issue.engine)}
                              </span>
                              <span className="rounded-md border border-stone-200 bg-white px-2 py-0.5 text-xs font-medium tabular-nums text-stone-600">
                                {Math.round(issue.confidence * 100)}% confidence
                              </span>
                            </div>
                            <span className="text-xs font-medium tabular-nums text-stone-500">
                              {issue.occurrenceCount}x across {issue.affectedUrls.length} page(s)
                            </span>
                          </div>

                          <h2 className="mt-2.5 text-base font-semibold text-stone-900">{issue.title}</h2>
                          <p className="mt-1 text-sm leading-relaxed text-stone-600">{issue.description}</p>

                          <div className="mt-3 rounded-lg border border-stone-200 bg-stone-50 p-3 font-mono text-xs text-stone-800">
                            <div className="break-all">
                              <span className="font-semibold text-stone-500">Selector:</span> {issue.sampleSelector}
                            </div>
                            <div className="mt-1 break-all text-stone-500">
                              <span className="font-semibold">HTML:</span> {issue.sampleHtml}
                            </div>
                          </div>

                          <div className="mt-2.5 text-xs text-stone-600">
                            <strong className="text-stone-800">Steps:</strong> {issue.reproductionSteps.join(' -> ')}
                          </div>

                          {issue.affectedUrls.length > 0 && (
                            <div className="mt-2 flex flex-wrap gap-1.5">
                              {issue.affectedUrls.slice(0, 4).map((u) => (
                                <span key={u} className="rounded-md bg-stone-100 px-2 py-0.5 font-mono text-[11px] text-stone-700">
                                  {u}
                                </span>
                              ))}
                              {issue.affectedUrls.length > 4 && (
                                <span className="text-[11px] text-stone-500">
                                  +{issue.affectedUrls.length - 4} more page(s)
                                </span>
                              )}
                            </div>
                          )}

                          {issue.nvdaSpokenActual && (
                            <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50/70 p-3 text-xs text-amber-950">
                              <strong>NVDA / SR Output:</strong> &ldquo;{issue.nvdaSpokenActual}&rdquo; &rarr;{' '}
                              <strong>Expected:</strong> &ldquo;{issue.nvdaSpokenExpected}&rdquo;
                            </div>
                          )}
                          {issue.fixSuggestion && (
                            <div className="mt-2.5 rounded-lg border border-emerald-200 bg-emerald-50/60 p-3 text-xs text-emerald-950">
                              <strong>Recommended Fix:</strong> {issue.fixSuggestion}
                            </div>
                          )}

                          <div className="mt-4 flex flex-wrap gap-2">
                            <button
                              type="button"
                              disabled={isUpdating}
                              aria-pressed={isConfirmed}
                              onClick={() => updateIssueReview(issue.clusterId, isConfirmed ? 'open' : 'confirmed')}
                              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-all disabled:opacity-60 ${
                                isConfirmed
                                  ? 'border-emerald-700 bg-emerald-600 text-white shadow-xs hover:bg-emerald-700'
                                  : 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-600 hover:text-white'
                              }`}
                            >
                              {isConfirmed && <CheckIcon className="h-3.5 w-3.5" />}
                              {isConfirmed ? 'Confirmed Valid' : 'Confirm Valid'}
                            </button>
                            <button
                              type="button"
                              disabled={isUpdating}
                              aria-pressed={isDismissed}
                              onClick={() => updateIssueReview(issue.clusterId, isDismissed ? 'open' : 'dismissed')}
                              className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition-all disabled:opacity-60 ${
                                isDismissed
                                  ? 'border-stone-800 bg-stone-800 text-white shadow-xs hover:bg-stone-900'
                                  : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-800 hover:text-white'
                              }`}
                            >
                              {isDismissed ? 'Dismissed' : 'Dismiss (False Positive)'}
                            </button>
                            {issue.reviewStatus && issue.reviewStatus !== 'open' && (
                              <button
                                type="button"
                                disabled={isUpdating}
                                onClick={() => updateIssueReview(issue.clusterId, 'open')}
                                className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-600 hover:bg-stone-100 hover:text-stone-900"
                              >
                                Reopen
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-col justify-start">
                          {screenshotUrl ? (
                            <button
                              type="button"
                              onClick={() =>
                                setLightbox({
                                  src: screenshotUrl,
                                  alt: `Annotated screenshot highlighting ${issue.title}`,
                                  caption: `${issue.title} — ${issue.sampleSelector}`,
                                })
                              }
                              className="group block overflow-hidden rounded-xl border border-stone-200 bg-stone-950 text-left shadow-2xs hover:border-orange-400"
                            >
                              <img
                                src={screenshotUrl}
                                alt={`Annotated screenshot highlighting ${issue.title}`}
                                className="h-auto w-full object-contain transition-transform group-hover:scale-[1.01]"
                              />
                              <div className="flex items-center justify-center gap-1.5 border-t border-stone-200 bg-white px-3 py-2 text-xs font-medium text-orange-700 group-hover:bg-amber-50">
                                <ExternalLinkIcon className="h-3.5 w-3.5" />
                                Inspect Visual Evidence
                              </div>
                            </button>
                          ) : (
                            <div className="flex h-36 items-center justify-center rounded-xl border border-dashed border-stone-300 bg-stone-50 p-3 text-center text-xs text-stone-500">
                              Page-level rule (no element crop)
                            </div>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })
              )}
            </section>
          )}

          {/* TAB 2: Pages & Discovery */}
          {activeTab === 'pages' && (
            <section className="space-y-5">
              <div className="rounded-xl border border-stone-200 bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
                <h2 className="text-base font-semibold text-stone-900">
                  Pages Already Audited ({report.pageResults.length})
                </h2>
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-stone-200 bg-stone-50/80 text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                        <th className="rounded-l-lg px-3 py-2.5">Page URL</th>
                        <th className="px-3 py-2.5">Score</th>
                        <th className="px-3 py-2.5">States</th>
                        <th className="px-3 py-2.5">400% Reflow</th>
                        <th className="px-3 py-2.5">Text Spacing</th>
                        <th className="px-3 py-2.5">Raw Issues</th>
                        <th className="rounded-r-lg px-3 py-2.5 text-right">Tab Map</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {report.pageResults.map((p, idx) => {
                        const selected = selectedPageIdx === idx;
                        return (
                          <tr
                            key={p.url}
                            className={`transition-colors ${selected ? 'bg-amber-50/70' : 'hover:bg-stone-50'}`}
                          >
                            <td className="px-3 py-3 font-medium text-stone-900">{p.url}</td>
                            <td className="px-3 py-3 font-bold tabular-nums text-orange-700">{p.pageScore}/100</td>
                            <td className="px-3 py-3 tabular-nums text-stone-600">{p.stateCount}</td>
                            <td className="px-3 py-3">
                              <span
                                className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                                  p.reflowPassed ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200' : 'bg-red-50 text-red-800 ring-1 ring-red-200'
                                }`}
                              >
                                {p.reflowPassed ? 'PASS' : 'FAIL'}
                              </span>
                            </td>
                            <td className="px-3 py-3">
                              <span
                                className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                                  p.textSpacingPassed ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200' : 'bg-red-50 text-red-800 ring-1 ring-red-200'
                                }`}
                              >
                                {p.textSpacingPassed ? 'PASS' : 'FAIL'}
                              </span>
                            </td>
                            <td className="px-3 py-3 tabular-nums text-stone-600">{p.rawIssues.length}</td>
                            <td className="px-3 py-3 text-right">
                              <button
                                type="button"
                                aria-pressed={selected}
                                onClick={() => setSelectedPageIdx(idx)}
                                className={`rounded-lg border px-2.5 py-1 font-semibold transition-all ${
                                  selected
                                    ? 'border-orange-600 bg-orange-600 text-white shadow-xs'
                                    : 'border-stone-200 bg-white text-stone-700 hover:border-orange-300 hover:bg-amber-50 hover:text-orange-800'
                                }`}
                              >
                                {selected ? 'Viewing Map' : 'View Map'}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {pendingPages.length > 0 && (
                <div className="rounded-xl border border-stone-200 bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-base font-semibold text-stone-900">
                        Discovered Remaining Pages ({pendingPages.length})
                      </h3>
                      <p className="text-xs text-stone-500">
                        Scan the next batch or choose specific URLs to merge into this report.
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={continuingBatch || scan.status === 'running'}
                        onClick={() => handleContinueScan(undefined, 5)}
                        className="rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                      >
                        Scan Next {Math.min(5, pendingPages.length)} Unique Pages
                      </button>
                      <button
                        type="button"
                        aria-pressed={selectedNextUrls.length === pendingPages.length}
                        onClick={() =>
                          setSelectedNextUrls(
                            selectedNextUrls.length === pendingPages.length ? [] : pendingPages.map((p) => p.url),
                          )
                        }
                        className={`rounded-lg border px-3 py-2 text-xs font-semibold transition-all ${
                          selectedNextUrls.length === pendingPages.length
                            ? 'border-orange-600 bg-orange-600 text-white'
                            : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-50'
                        }`}
                      >
                        {selectedNextUrls.length === pendingPages.length ? 'Unselect All' : 'Select All'}
                      </button>
                      {selectedNextUrls.length > 0 && (
                        <button
                          type="button"
                          disabled={continuingBatch || scan.status === 'running'}
                          onClick={() => handleContinueScan(selectedNextUrls)}
                          className="rounded-lg bg-gradient-to-r from-orange-600 to-amber-500 px-3.5 py-2 text-xs font-semibold text-white shadow-xs hover:from-orange-700 hover:to-amber-600 disabled:opacity-60"
                        >
                          Scan Selected ({selectedNextUrls.length}) &amp; Merge
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="mt-4 max-h-72 space-y-1.5 overflow-y-auto pr-1">
                    {pendingPages.map((p) => (
                      <label
                        key={p.url}
                        className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-stone-200 px-3 py-2 text-xs hover:bg-amber-50/40"
                      >
                        <span className="flex items-center gap-2 truncate">
                          <input
                            type="checkbox"
                            checked={selectedNextUrls.includes(p.url)}
                            onChange={() =>
                              setSelectedNextUrls((prev) =>
                                prev.includes(p.url) ? prev.filter((u) => u !== p.url) : [...prev, p.url],
                              )
                            }
                            className="accent-orange-600"
                          />
                          <span className="truncate font-medium text-stone-800">{p.url}</span>
                        </span>
                        <span className="shrink-0 rounded-md bg-stone-100 px-2 py-0.5 font-mono text-[11px] text-stone-600">
                          {p.template}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {activePage?.tabOrderOverlayPath && (
                <div className="rounded-xl border border-stone-200 bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-stone-900">
                      Visual Tab-Order Map for {activePage.url} (Blue = Visible Focus, Red = Invisible Focus)
                    </h3>
                    <button
                      type="button"
                      onClick={() =>
                        setLightbox({
                          src: withSessionQuery(`${apiBase}/api/artifacts/${activePage.tabOrderOverlayPath}`, sessionToken),
                          alt: `Numbered keyboard tab order overlay for ${activePage.url}`,
                          caption: `Tab Order Overlay — ${activePage.url}`,
                        })
                      }
                      className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-semibold text-orange-800 hover:bg-amber-100"
                    >
                      Open Fullscreen
                    </button>
                  </div>
                  <img
                    src={withSessionQuery(`${apiBase}/api/artifacts/${activePage.tabOrderOverlayPath}`, sessionToken)}
                    alt={`Numbered keyboard tab order overlay for ${activePage.url}`}
                    className="mt-3 max-w-full cursor-pointer rounded-xl border border-stone-200"
                    onClick={() =>
                      setLightbox({
                        src: withSessionQuery(`${apiBase}/api/artifacts/${activePage.tabOrderOverlayPath}`, sessionToken),
                        alt: `Numbered keyboard tab order overlay for ${activePage.url}`,
                        caption: `Tab Order Overlay — ${activePage.url}`,
                      })
                    }
                  />
                </div>
              )}
            </section>
          )}

          {/* TAB 3: Keyboard & Focus */}
          {activeTab === 'keyboard' && (
            <section className="rounded-xl border border-stone-200 bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-stone-900">Tab Order &amp; Focus Visibility Trace</h2>
                <select
                  aria-label="Select crawled page"
                  value={selectedPageIdx}
                  onChange={(e) => setSelectedPageIdx(Number(e.target.value))}
                  className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs text-stone-900"
                >
                  {report.pageResults.map((p, idx) => (
                    <option key={p.url} value={idx}>
                      {p.url}
                    </option>
                  ))}
                </select>
              </div>
              <div className="mt-4 overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-stone-200 bg-stone-50/80 text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                      <th className="rounded-l-lg px-3 py-2.5">#</th>
                      <th className="px-3 py-2.5">Selector</th>
                      <th className="px-3 py-2.5">Role / Accessible Name</th>
                      <th className="px-3 py-2.5">Focus Visible (2.4.7)</th>
                      <th className="rounded-r-lg px-3 py-2.5">Obscured (2.4.11)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100">
                    {(activePage?.tabStops || []).map((stop) => (
                      <tr key={stop.index} className="hover:bg-amber-50/35">
                        <td className="px-3 py-2.5 font-semibold tabular-nums text-stone-500">{stop.index}</td>
                        <td className="px-3 py-2.5 font-mono text-stone-700">{stop.selector}</td>
                        <td className="px-3 py-2.5 text-stone-900">
                          <span className="font-semibold">{stop.role}:</span>{' '}
                          {stop.accessibleName || <span className="italic text-red-600">(unnamed)</span>}
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                              stop.focusVisible ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200' : 'bg-red-50 text-red-800 ring-1 ring-red-200'
                            }`}
                          >
                            {stop.focusVisible ? 'PASS' : 'FAIL (Invisible)'}
                          </span>
                        </td>
                        <td className="px-3 py-2.5">
                          {stop.obscuredPercent > 0 ? (
                            <span className="rounded-md bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 ring-1 ring-amber-200">
                              {stop.obscuredPercent}% ({stop.obscuredBy})
                            </span>
                          ) : (
                            <span className="font-medium text-emerald-700">Clear</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* TAB 4: NVDA / Screen Reader */}
          {activeTab === 'nvda' && (
            <section className="rounded-xl border border-stone-200 bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-base font-semibold text-stone-900">Screen Reader &amp; NVDA Speech Log</h2>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="search"
                    aria-label="Filter speech announcements"
                    value={speechSearch}
                    onChange={(e) => setSpeechSearch(e.target.value)}
                    placeholder="Filter spoken phrases..."
                    className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs text-stone-900 placeholder:text-stone-400"
                  />
                  <select
                    aria-label="Select crawled page for speech log"
                    value={selectedPageIdx}
                    onChange={(e) => setSelectedPageIdx(Number(e.target.value))}
                    className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs text-stone-900"
                  >
                    {report.pageResults.map((p, idx) => (
                      <option key={p.url} value={idx}>
                        {p.url}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="mt-4 overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-stone-200 bg-stone-50/80 text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                      <th className="rounded-l-lg px-3 py-2">Step</th>
                      <th className="px-3 py-2">Engine</th>
                      <th className="px-3 py-2">Action</th>
                      <th className="rounded-r-lg px-3 py-2">Spoken Announcement</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100 font-mono">
                    {filteredSpeech.map((ev) => (
                      <tr key={ev.step} className="hover:bg-amber-50/35">
                        <td className="px-3 py-2.5 font-semibold tabular-nums text-stone-500">#{ev.step}</td>
                        <td className="px-3 py-2.5">
                          <span className="rounded bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-900 ring-1 ring-amber-200">
                            {ev.engine}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-stone-600">{ev.action}</td>
                        <td className="px-3 py-2.5 text-stone-900">&ldquo;{ev.spokenPhrase}&rdquo;</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* TAB 5: WCAG 2.2 Matrix */}
          {activeTab === 'wcag55' && (
            <section className="rounded-xl border border-stone-200 bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-base font-semibold text-stone-900">WCAG 2.2 Level A &amp; AA Compliance Matrix</h2>
                <div className="flex flex-wrap gap-2 text-xs">
                  <select
                    aria-label="Filter matrix status"
                    value={matrixStatusFilter}
                    onChange={(e) => setMatrixStatusFilter(e.target.value)}
                    className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-stone-900"
                  >
                    <option value="all">All Statuses</option>
                    <option value="failed">Failed</option>
                    <option value="needs_review">Needs Review</option>
                    <option value="passed">Passed</option>
                  </select>
                  <select
                    aria-label="Filter matrix level"
                    value={matrixLevelFilter}
                    onChange={(e) => setMatrixLevelFilter(e.target.value)}
                    className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-stone-900"
                  >
                    <option value="all">Level A &amp; AA</option>
                    <option value="A">Level A</option>
                    <option value="AA">Level AA</option>
                  </select>
                </div>
              </div>
              <div className="mt-4 overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-stone-200 bg-stone-50/80 text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                      <th className="rounded-l-lg px-3 py-2.5">SC</th>
                      <th className="px-3 py-2.5">Criterion</th>
                      <th className="px-3 py-2.5">Level</th>
                      <th className="px-3 py-2.5">Engines</th>
                      <th className="rounded-r-lg px-3 py-2.5">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100">
                    {filteredMatrix.map((sc) => {
                      const statusCls =
                        sc.status === 'passed'
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                          : sc.status === 'failed'
                            ? 'bg-red-50 text-red-800 border-red-200'
                            : 'bg-amber-50 text-amber-800 border-amber-200';

                      return (
                        <tr key={sc.criterionId} className="hover:bg-amber-50/35">
                          <td className="px-3 py-2.5 font-semibold tabular-nums text-stone-900">{sc.criterionId}</td>
                          <td className="px-3 py-2.5 font-medium text-stone-800">{sc.name}</td>
                          <td className="px-3 py-2.5 text-stone-600">{sc.level}</td>
                          <td className="px-3 py-2.5 text-stone-500">{sc.enginesUsed.join(', ')}</td>
                          <td className="px-3 py-2.5">
                            <span className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold uppercase ${statusCls}`}>
                              {sc.status.replace('_', ' ')}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* TAB 6: Manual Review Checklist */}
          {activeTab === 'checklist' && (
            <section className="space-y-3">
              {checklistItems.map((item) => {
                const badgeStyle =
                  item.status === 'pass'
                    ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200'
                    : item.status === 'fail'
                      ? 'bg-red-50 text-red-800 ring-1 ring-red-200'
                      : item.status === 'not_applicable'
                        ? 'bg-stone-100 text-stone-700 ring-1 ring-stone-200'
                        : 'bg-amber-50 text-amber-800 ring-1 ring-amber-200';

                const isNoteSaved = savedNoteId === item.criterionId;

                return (
                  <div key={item.criterionId} className="rounded-xl border border-stone-200 bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <h3 className="text-sm font-semibold text-stone-900">
                          {item.criterionId} {item.name} (Level {item.level})
                        </h3>
                        <span className={`rounded-md px-2 py-0.5 text-[11px] font-semibold uppercase ${badgeStyle}`}>
                          {item.status.replace('_', ' ')}
                        </span>
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        {(['pass', 'fail', 'not_applicable'] as const).map((st) => {
                          const active = item.status === st;
                          const btnColor = active
                            ? st === 'pass'
                              ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                              : st === 'fail'
                                ? 'bg-red-600 text-white border-red-600 shadow-xs'
                                : 'bg-stone-700 text-white border-stone-700 shadow-xs'
                            : 'bg-white text-stone-700 border-stone-300 hover:bg-stone-50';

                          return (
                            <button
                              key={st}
                              type="button"
                              aria-pressed={active}
                              disabled={savingCriterion === item.criterionId}
                              onClick={() => updateChecklist(item.criterionId, st)}
                              className={`rounded-lg border px-3 py-1 text-xs font-medium transition-all ${btnColor}`}
                            >
                              {savingCriterion === item.criterionId ? 'Saving...' : `Mark ${st.replace('_', ' ')}`}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <p className="mt-2 text-xs leading-relaxed text-stone-600">{item.prompt}</p>
                    <p className="mt-1 text-xs font-medium text-orange-700">{item.autoCollectedEvidence}</p>

                    <div className="mt-3 flex flex-wrap gap-2">
                      <input
                        type="text"
                        aria-label={`Reviewer notes for ${item.criterionId}`}
                        value={notesDraft[item.criterionId] ?? ''}
                        onChange={(e) =>
                          setNotesDraft((prev) => ({ ...prev, [item.criterionId]: e.target.value }))
                        }
                        placeholder="Add manual QA / NVDA verification notes..."
                        className="min-w-[240px] flex-1 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs text-stone-900 placeholder:text-stone-400"
                      />
                      <button
                        type="button"
                        disabled={savingCriterion === item.criterionId}
                        onClick={() => updateChecklist(item.criterionId, item.status, true)}
                        className={`inline-flex items-center gap-1 rounded-lg border px-3.5 py-1.5 text-xs font-semibold transition-all ${
                          isNoteSaved
                            ? 'border-emerald-600 bg-emerald-600 text-white'
                            : 'border-stone-300 bg-white text-stone-800 hover:border-orange-300 hover:bg-amber-50 hover:text-orange-800'
                        }`}
                      >
                        {isNoteSaved && <CheckIcon className="h-3.5 w-3.5" />}
                        {isNoteSaved ? 'Saved!' : 'Save Note'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </section>
          )}

          {/* TAB 7: Execution Logs */}
          {activeTab === 'logs' && <section>{renderLogConsole(logs, 'Full Scan Execution Logs')}</section>}
        </>
      )}

      <ConfirmDialog
        open={showDeleteModal}
        title="Delete this audit report?"
        description={`This permanently removes all findings and screenshots for "${scan.targetUrl}".`}
        busy={deleting}
        onCancel={() => setShowDeleteModal(false)}
        onConfirm={() => {
          void handleDeleteReport();
        }}
      />

      <ImageLightbox
        src={lightbox?.src || null}
        alt={lightbox?.alt || 'Visual evidence'}
        caption={lightbox?.caption}
        onClose={() => setLightbox(null)}
      />

      <ToastStack
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />
    </div>
  );
}

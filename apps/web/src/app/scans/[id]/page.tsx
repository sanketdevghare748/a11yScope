'use client';

import { useEffect, useMemo, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import type { GuidedChecklistItem, ScanProgressLogEntry, ScanReport } from '@a11yscope/shared';
import { getApiUrl } from '../../../lib/api-url';
import {
  CheckCircleIcon,
  DownloadIcon,
  ExternalLinkIcon,
  SearchIcon,
  TrashIcon,
  XIcon,
} from '../../../components/Icons';
import {
  ConfirmDialog,
  ImageLightbox,
  ScanStatusBadge,
  ScoreRing,
  getEngineDisplayName,
  getScoreColors,
  getSeverityBadgeClass,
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

  // Matrix & speech filters
  const [matrixStatusFilter, setMatrixStatusFilter] = useState<string>('all');
  const [matrixLevelFilter, setMatrixLevelFilter] = useState<string>('all');
  const [speechSearch, setSpeechSearch] = useState('');

  // Manual review checklist state
  const [savingCriterion, setSavingCriterion] = useState<string | null>(null);
  const [notesDraft, setNotesDraft] = useState<Record<string, string>>({});
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);

  // Batch continuation & modal state
  const [selectedNextUrls, setSelectedNextUrls] = useState<string[]>([]);
  const [continuingBatch, setContinuingBatch] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [lightbox, setLightbox] = useState<{ src: string; alt: string; caption?: string } | null>(null);

  async function fetchScan() {
    const res = await fetch(`${getApiUrl()}/api/scans/${params.id}`);
    if (res.ok) {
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
    return null;
  }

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
    setFeedbackMsg(null);
    try {
      const res = await fetch(`${getApiUrl()}/api/scans/${params.id}/continue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urls, batchSize }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { batchUrls: string[] };
      if (data.batchUrls.length === 0) {
        setContinuingBatch(false);
        setFeedbackMsg('All discovered pages have already been scanned.');
        return;
      }
      setSelectedNextUrls([]);
      setFeedbackMsg(`Scanning ${data.batchUrls.length} additional page(s) and merging into this unified report...`);
      await fetchScan();
    } catch (err) {
      setContinuingBatch(false);
      setFeedbackMsg(`Failed to continue scan: ${(err as Error).message}`);
    }
  }

  async function handleDeleteReport() {
    setDeleting(true);
    try {
      const res = await fetch(`${getApiUrl()}/api/scans/${params.id}`, { method: 'DELETE' });
      if (res.ok) {
        router.push('/');
      } else {
        setFeedbackMsg('Failed to delete report.');
        setShowDeleteModal(false);
      }
    } finally {
      setDeleting(false);
    }
  }

  async function updateIssueReview(clusterId: string, reviewStatus: 'open' | 'confirmed' | 'dismissed') {
    const res = await fetch(`${getApiUrl()}/api/scans/${params.id}/issues/${clusterId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reviewStatus }),
    });
    if (res.ok) {
      const result = (await res.json()) as { score: number; reviewStatus: string };
      setFeedbackMsg(`Updated issue status to "${reviewStatus}" (Score recalculated: ${result.score}/100).`);
      await fetchScan();
    }
  }

  async function updateChecklist(
    criterionId: string,
    status: 'pending' | 'pass' | 'fail' | 'not_applicable',
  ) {
    setSavingCriterion(criterionId);
    setFeedbackMsg(null);
    try {
      const res = await fetch(`${getApiUrl()}/api/scans/${params.id}/checklist/${criterionId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status,
          reviewerNotes: notesDraft[criterionId] ?? undefined,
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await fetchScan();
      setFeedbackMsg(`Saved manual review for WCAG ${criterionId}: ${status.replace('_', ' ').toUpperCase()}`);
    } catch (err) {
      setFeedbackMsg(`Error saving manual review for ${criterionId}: ${(err as Error).message}`);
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
    return (
      <div className="flex h-64 flex-col items-center justify-center gap-3 rounded-2xl border border-slate-200 bg-white">
        <div className="h-7 w-7 animate-spin rounded-full border-2 border-slate-200 border-t-blue-700" />
        <p className="text-sm font-medium text-slate-600">Loading accessibility compliance report...</p>
      </div>
    );
  }

  const apiBase = getApiUrl();
  const stageIdx = getPipelineStageIndex(logs, scan.status);

  const renderLogConsole = (entries: ScanProgressLogEntry[], title: string) => (
    <div className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-950 text-slate-100 shadow-sm">
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-2.5">
        <div className="flex items-center gap-2">
          <span className="h-2 w-2 rounded-full bg-emerald-400" />
          <h2 className="text-xs font-bold uppercase tracking-wider text-slate-200">{title}</h2>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-xs tabular-nums text-slate-400">{entries.length} event(s)</span>
          <button
            type="button"
            onClick={() => {
              const txt = entries.map((e) => `${e.timestamp} [${e.phase}] ${e.message}`).join('\n');
              void navigator.clipboard?.writeText(txt);
              setFeedbackMsg('Copied execution logs to clipboard.');
            }}
            className="rounded border border-slate-700 px-2 py-0.5 text-[11px] font-medium text-slate-300 hover:bg-slate-800"
          >
            Copy
          </button>
        </div>
      </div>
      <div className="max-h-96 space-y-1.5 overflow-y-auto p-4 font-mono text-xs">
        {entries.length === 0 ? (
          <p className="text-slate-400">Waiting for worker log stream...</p>
        ) : (
          entries.map((entry, idx) => (
            <div key={idx} className="leading-relaxed">
              <span className="text-slate-500">{new Date(entry.timestamp).toLocaleTimeString()}</span>{' '}
              <span
                className={
                  entry.level === 'error'
                    ? 'font-bold text-red-400'
                    : entry.level === 'action'
                      ? 'font-bold text-amber-300'
                      : 'font-bold text-sky-400'
                }
              >
                [{entry.phase}]
              </span>{' '}
              <span className="text-slate-200">{entry.message}</span>
            </div>
          ))
        )}
      </div>
    </div>
  );

  return (
    <div className="space-y-6">
      {/* Report Top Bar */}
      <div className="rounded-2xl border border-slate-200/90 bg-white p-6 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1.5">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
              <Link href="/" className="font-semibold text-blue-700 hover:underline">
                Workspace
              </Link>
              <span>/</span>
              <span>Audit Report</span>
              <span className="font-mono text-slate-400">({scan.id})</span>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <h1 className="truncate text-xl font-bold tracking-tight text-slate-950 sm:text-2xl">
                {scan.targetUrl}
              </h1>
              <ScanStatusBadge status={scan.status} />
            </div>

            {report && (
              <div className="flex flex-wrap items-center gap-2 pt-1 text-xs text-slate-600">
                <span className="rounded-md bg-slate-100 px-2 py-0.5 font-medium">
                  {report.pagesScanned} page(s) crawled
                </span>
                <span className="rounded-md bg-slate-100 px-2 py-0.5 font-medium">
                  {report.statesExplored} interactive states
                </span>
                <span className="rounded-md bg-slate-100 px-2 py-0.5 font-medium">
                  AI:{' '}
                  {report.aiProviderUsed === 'none'
                    ? 'Deterministic Only'
                    : `${report.aiProviderUsed} (${report.aiModelUsed || 'default'})`}
                </span>
                <span className="rounded-md bg-slate-100 px-2 py-0.5 font-medium">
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
                className="rounded-xl bg-emerald-700 px-4 py-2 text-xs font-semibold text-white shadow-2xs hover:bg-emerald-800 disabled:opacity-60"
              >
                Scan Next {Math.min(5, pendingPages.length)} Pages
              </button>
            )}
            {report && (
              <>
                <a
                  href={`${apiBase}/api/scans/${scan.id}/pdf`}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                >
                  <DownloadIcon className="h-3.5 w-3.5" />
                  PDF Report
                </a>
                <a
                  href={`${apiBase}/api/scans/${scan.id}/vpat`}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white shadow-2xs hover:bg-blue-800"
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
              className="inline-flex items-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-semibold text-red-700 hover:bg-red-100"
            >
              <TrashIcon className="h-3.5 w-3.5" />
              Delete
            </button>
          </div>
        </div>
      </div>

      {feedbackMsg && (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center justify-between gap-3 rounded-xl border border-blue-200 bg-blue-50 px-4 py-2.5 text-sm font-medium text-blue-900"
        >
          <span className="flex items-center gap-2">
            <CheckCircleIcon className="h-4 w-4 shrink-0" />
            {feedbackMsg}
          </span>
          <button
            type="button"
            onClick={() => setFeedbackMsg(null)}
            aria-label="Dismiss notification"
            className="rounded p-1 hover:bg-blue-100"
          >
            <XIcon className="h-4 w-4" />
          </button>
        </div>
      )}

      {!report ? (
        <div className="space-y-5">
          {/* Live Execution Stepper */}
          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-slate-900">
                {scan.errorMessage ? `Audit Failed: ${scan.errorMessage}` : 'Audit Execution Pipeline'}
              </h2>
              {!scan.errorMessage && (
                <span className="text-xs font-medium text-blue-700">Auto-refreshing every 1.5s</span>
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
                          ? 'border-blue-300 bg-blue-50 text-blue-900'
                          : 'border-slate-200 bg-slate-50 text-slate-500'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className={`h-2 w-2 rounded-full ${
                          done ? 'bg-emerald-600' : active ? 'animate-pulse bg-blue-600' : 'bg-slate-300'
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
              <div className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm font-semibold text-blue-900">
                Scanning additional pages &amp; merging findings into this unified report...
              </div>
              {renderLogConsole(logs.slice(-12), 'Live Continuation Stream')}
            </div>
          )}

          {/* Executive Summary KPI Row */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="flex items-center gap-4 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-xs">
              <ScoreRing score={report.score} size={72} />
              <div>
                <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Readiness Score</div>
                <div className={`mt-0.5 text-base font-bold ${getScoreColors(report.score).text}`}>
                  {getScoreColors(report.score).label}
                </div>
                <div className="text-xs text-slate-500">WCAG 2.2 AA</div>
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-xs">
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Severity Breakdown</div>
              <div className="mt-2.5 grid grid-cols-2 gap-1.5 text-xs">
                {(
                  [
                    ['critical', 'Critical', severityCounts.critical],
                    ['serious', 'Serious', severityCounts.serious],
                    ['moderate', 'Moderate', severityCounts.moderate],
                    ['minor', 'Minor', severityCounts.minor],
                  ] as const
                ).map(([sev, label, count]) => (
                  <button
                    key={sev}
                    type="button"
                    onClick={() => {
                      setSeverityFilter(sev);
                      setActiveTab('issues');
                    }}
                    className={`flex items-center justify-between rounded-md border px-2 py-1 font-semibold hover:opacity-85 ${getSeverityBadgeClass(sev)}`}
                  >
                    <span>{label}</span>
                    <span className="tabular-nums">{count}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-xs">
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Root-Cause Clusters</div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="text-3xl font-bold tabular-nums text-slate-900">{report.clusteredIssues.length}</span>
                <span className="text-xs text-slate-500">({report.totalRawIssues} raw events)</span>
              </div>
              <p className="mt-2 text-xs text-slate-500">
                Audited {report.selectedWcagCriteria?.length || 55}/55 WCAG criteria
              </p>
            </div>

            <div className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-xs">
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Human QA Checklist</div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="text-3xl font-bold tabular-nums text-amber-700">
                  {checklistItems.filter((i) => i.status === 'pending').length}
                </span>
                <span className="text-xs text-slate-500">/ {checklistItems.length} pending</span>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab('checklist')}
                className="mt-2 text-xs font-semibold text-blue-700 hover:underline"
              >
                Review pending checks &rarr;
              </button>
            </div>
          </div>

          {/* Navigation Tabs */}
          <div role="tablist" aria-label="Audit Report Sections" className="flex flex-wrap gap-1.5 rounded-2xl border border-slate-200 bg-white p-1.5 shadow-2xs">
            {(
              [
                ['issues', `Issues (${report.clusteredIssues.length})`],
                ['pages', `Pages (${report.pagesScanned}/${(report.discoveredPages || []).length})`],
                ['keyboard', 'Keyboard & Focus'],
                ['nvda', 'NVDA / Screen Reader'],
                ['wcag55', 'WCAG 2.2 Matrix'],
                ['checklist', `Manual QA (${checklistItems.length})`],
                ['logs', `Logs (${logs.length})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                role="tab"
                aria-selected={activeTab === key}
                onClick={() => setActiveTab(key)}
                className={`rounded-xl px-3.5 py-2 text-xs font-semibold transition-colors sm:text-sm ${
                  activeTab === key
                    ? 'bg-slate-900 text-white shadow-2xs'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* TAB 1: Clustered Issues */}
          {activeTab === 'issues' && (
            <section className="space-y-4">
              <div className="grid grid-cols-1 gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs md:grid-cols-5">
                <div>
                  <label htmlFor="search-issues" className="block text-xs font-semibold text-slate-700">
                    Search Issues / Selector / WCAG
                  </label>
                  <div className="relative mt-1">
                    <SearchIcon className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
                    <input
                      id="search-issues"
                      type="search"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="e.g. 2.4.7, button, focus..."
                      className="w-full rounded-lg border border-slate-300 py-1.5 pl-8 pr-2.5 text-xs placeholder:text-slate-400"
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor="engine-filter" className="block text-xs font-semibold text-slate-700">
                    Engine / Source
                  </label>
                  <select
                    id="engine-filter"
                    value={engineFilter}
                    onChange={(e) => setEngineFilter(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
                  >
                    <option value="all">All Engines ({report.clusteredIssues.length})</option>
                    <option value="E3_SCREEN_READER_NVDA">
                      NVDA / Screen Reader ({report.clusteredIssues.filter((c) => c.engine === 'E3_SCREEN_READER_NVDA').length})
                    </option>
                    <option value="E2_STATEFUL_KEYBOARD">
                      Keyboard &amp; Focus ({report.clusteredIssues.filter((c) => c.engine === 'E2_STATEFUL_KEYBOARD').length})
                    </option>
                    <option value="E1_DOM">
                      DOM Engine ({report.clusteredIssues.filter((c) => c.engine === 'E1_DOM').length})
                    </option>
                    <option value="E4_MULTIMODAL_AI">
                      Vision AI ({report.clusteredIssues.filter((c) => c.engine === 'E4_MULTIMODAL_AI').length})
                    </option>
                  </select>
                </div>
                <div>
                  <label htmlFor="severity-filter" className="block text-xs font-semibold text-slate-700">
                    Severity
                  </label>
                  <select
                    id="severity-filter"
                    value={severityFilter}
                    onChange={(e) => setSeverityFilter(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
                  >
                    <option value="all">All Severities</option>
                    <option value="critical">Critical</option>
                    <option value="serious">Serious</option>
                    <option value="moderate">Moderate</option>
                    <option value="minor">Minor</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="confidence-filter" className="block text-xs font-semibold text-slate-700">
                    Confidence
                  </label>
                  <select
                    id="confidence-filter"
                    value={confidenceFilter}
                    onChange={(e) => setConfidenceFilter(e.target.value as 'all' | 'verified' | 'likely' | 'needs_review')}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
                  >
                    <option value="verified">Verified High Confidence (&ge; 90%)</option>
                    <option value="likely">Likely &amp; Verified (&ge; 75%)</option>
                    <option value="all">All Detections ({report.clusteredIssues.length})</option>
                    <option value="needs_review">Needs Human Review (&lt; 75%)</option>
                  </select>
                </div>
                <div className="flex flex-col justify-end gap-1.5 text-xs text-slate-600">
                  <label className="flex cursor-pointer items-center gap-1.5 font-medium">
                    <input
                      type="checkbox"
                      checked={showDismissed}
                      onChange={(e) => setShowDismissed(e.target.checked)}
                      className="accent-blue-700"
                    />
                    Show dismissed items
                  </label>
                  <span className="tabular-nums">
                    Showing <strong>{filteredIssues.length}</strong> of {report.clusteredIssues.length} clusters
                  </span>
                </div>
              </div>

              {filteredIssues.length === 0 ? (
                <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
                  No issue clusters match your active filters. Try selecting &ldquo;All Detections&rdquo; or resetting severity filters.
                </div>
              ) : (
                filteredIssues.map((issue) => {
                  const screenshotUrl = issue.screenshotPath
                    ? `${apiBase}/api/artifacts/${issue.screenshotPath}`
                    : null;

                  return (
                    <article
                      key={issue.clusterId}
                      className={`rounded-2xl border bg-white p-5 shadow-2xs transition-colors ${
                        issue.reviewStatus === 'dismissed'
                          ? 'border-slate-200 opacity-65'
                          : issue.reviewStatus === 'confirmed'
                            ? 'border-emerald-300 bg-emerald-50/15'
                            : 'border-slate-200'
                      }`}
                    >
                      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                        <div className="lg:col-span-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`rounded-md border px-2 py-0.5 text-[11px] font-bold uppercase ${getSeverityBadgeClass(issue.severity)}`}
                              >
                                {issue.severity}
                              </span>
                              <span className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs font-semibold text-slate-700">
                                {issue.isBestPractice
                                  ? 'Best Practice'
                                  : `WCAG ${issue.wcagCriteria.join(', ')} (Level ${issue.level})`}
                              </span>
                              <span className="rounded-md border border-blue-200 bg-blue-50 px-2 py-0.5 text-xs font-semibold text-blue-800">
                                {getEngineDisplayName(issue.engine)}
                              </span>
                              <span className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs font-semibold tabular-nums text-emerald-800">
                                {Math.round(issue.confidence * 100)}% conf.
                              </span>
                              {issue.reviewStatus && issue.reviewStatus !== 'open' && (
                                <span className="rounded-md bg-slate-900 px-2 py-0.5 text-[11px] font-bold uppercase text-white">
                                  {issue.reviewStatus}
                                </span>
                              )}
                            </div>
                            <span className="text-xs font-semibold tabular-nums text-slate-600">
                              {issue.occurrenceCount}x across {issue.affectedUrls.length} page(s)
                            </span>
                          </div>

                          <h2 className="mt-2.5 text-base font-bold text-slate-950">{issue.title}</h2>
                          <p className="mt-1 text-sm leading-relaxed text-slate-700">{issue.description}</p>

                          <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-xs text-slate-800">
                            <div className="break-all">
                              <span className="font-semibold text-slate-500">Selector:</span> {issue.sampleSelector}
                            </div>
                            <div className="mt-1 break-all text-slate-500">
                              <span className="font-semibold">HTML:</span> {issue.sampleHtml}
                            </div>
                          </div>

                          <div className="mt-2.5 text-xs text-slate-600">
                            <strong>Steps:</strong> {issue.reproductionSteps.join(' -> ')}
                          </div>

                          {issue.affectedUrls.length > 0 && (
                            <div className="mt-2 flex flex-wrap gap-1.5">
                              {issue.affectedUrls.slice(0, 4).map((u) => (
                                <span key={u} className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[11px] text-slate-700">
                                  {u}
                                </span>
                              ))}
                              {issue.affectedUrls.length > 4 && (
                                <span className="text-[11px] text-slate-500">
                                  +{issue.affectedUrls.length - 4} more page(s)
                                </span>
                              )}
                            </div>
                          )}

                          {issue.nvdaSpokenActual && (
                            <div className="mt-3 rounded-xl border border-purple-200 bg-purple-50 p-3 text-xs text-purple-950">
                              <strong>NVDA / SR Output:</strong> &ldquo;{issue.nvdaSpokenActual}&rdquo; &rarr;{' '}
                              <strong>Expected:</strong> &ldquo;{issue.nvdaSpokenExpected}&rdquo;
                            </div>
                          )}
                          {issue.fixSuggestion && (
                            <div className="mt-2.5 rounded-xl border border-emerald-200 bg-emerald-50/60 p-3 text-xs text-emerald-950">
                              <strong>Recommended Fix:</strong> {issue.fixSuggestion}
                            </div>
                          )}

                          <div className="mt-3.5 flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={() => updateIssueReview(issue.clusterId, 'confirmed')}
                              className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-900 hover:bg-emerald-100"
                            >
                              Confirm Valid
                            </button>
                            <button
                              type="button"
                              onClick={() => updateIssueReview(issue.clusterId, 'dismissed')}
                              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                            >
                              Dismiss (False Positive)
                            </button>
                            {issue.reviewStatus && issue.reviewStatus !== 'open' && (
                              <button
                                type="button"
                                onClick={() => updateIssueReview(issue.clusterId, 'open')}
                                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-100"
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
                              className="group block overflow-hidden rounded-xl border border-slate-200 bg-slate-50 text-left shadow-2xs hover:border-blue-400"
                            >
                              <img
                                src={screenshotUrl}
                                alt={`Annotated screenshot highlighting ${issue.title}`}
                                className="h-auto w-full object-contain transition-transform group-hover:scale-[1.01]"
                              />
                              <div className="flex items-center justify-center gap-1.5 border-t border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-blue-700">
                                <ExternalLinkIcon className="h-3.5 w-3.5" />
                                Inspect Visual Evidence
                              </div>
                            </button>
                          ) : (
                            <div className="flex h-36 items-center justify-center rounded-xl border border-dashed border-slate-300 bg-slate-50 p-3 text-center text-xs text-slate-500">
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
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
                <h2 className="text-base font-bold text-slate-950">
                  Pages Already Audited ({report.pageResults.length})
                </h2>
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        <th className="py-2.5 pr-3">Page URL</th>
                        <th className="py-2.5 pr-3">Score</th>
                        <th className="py-2.5 pr-3">States</th>
                        <th className="py-2.5 pr-3">400% Reflow</th>
                        <th className="py-2.5 pr-3">Text Spacing</th>
                        <th className="py-2.5 pr-3">Raw Issues</th>
                        <th className="py-2.5 text-right">Tab Map</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {report.pageResults.map((p, idx) => (
                        <tr key={p.url} className="hover:bg-slate-50">
                          <td className="py-3 pr-3 font-medium text-slate-900">{p.url}</td>
                          <td className="py-3 pr-3 font-bold tabular-nums text-blue-700">{p.pageScore}/100</td>
                          <td className="py-3 pr-3 tabular-nums">{p.stateCount}</td>
                          <td className="py-3 pr-3">
                            <span
                              className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${
                                p.reflowPassed ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-800'
                              }`}
                            >
                              {p.reflowPassed ? 'PASS' : 'FAIL'}
                            </span>
                          </td>
                          <td className="py-3 pr-3">
                            <span
                              className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${
                                p.textSpacingPassed ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-800'
                              }`}
                            >
                              {p.textSpacingPassed ? 'PASS' : 'FAIL'}
                            </span>
                          </td>
                          <td className="py-3 pr-3 tabular-nums">{p.rawIssues.length}</td>
                          <td className="py-3 text-right">
                            <button
                              type="button"
                              onClick={() => setSelectedPageIdx(idx)}
                              className="rounded-lg border border-slate-200 px-2.5 py-1 font-semibold text-blue-700 hover:bg-blue-50"
                            >
                              View Map
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {pendingPages.length > 0 && (
                <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-base font-bold text-slate-950">
                        Discovered Remaining Pages ({pendingPages.length})
                      </h3>
                      <p className="text-xs text-slate-600">
                        Scan the next batch or choose specific URLs to merge into this report.
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={continuingBatch || scan.status === 'running'}
                        onClick={() => handleContinueScan(undefined, 5)}
                        className="rounded-xl bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
                      >
                        Scan Next {Math.min(5, pendingPages.length)} Unique Pages
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedNextUrls(
                            selectedNextUrls.length === pendingPages.length ? [] : pendingPages.map((p) => p.url),
                          )
                        }
                        className="rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                      >
                        {selectedNextUrls.length === pendingPages.length ? 'Unselect All' : 'Select All'}
                      </button>
                      {selectedNextUrls.length > 0 && (
                        <button
                          type="button"
                          disabled={continuingBatch || scan.status === 'running'}
                          onClick={() => handleContinueScan(selectedNextUrls)}
                          className="rounded-xl bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
                        >
                          Scan Selected ({selectedNextUrls.length}) &amp; Merge
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="mt-4 max-h-72 space-y-1.5 overflow-y-auto pr-1">
                    {pendingPages.map((p) => (
                      <label key={p.url} className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-slate-100 px-3 py-2 text-xs hover:bg-slate-50">
                        <span className="flex items-center gap-2 truncate">
                          <input
                            type="checkbox"
                            checked={selectedNextUrls.includes(p.url)}
                            onChange={() =>
                              setSelectedNextUrls((prev) =>
                                prev.includes(p.url) ? prev.filter((u) => u !== p.url) : [...prev, p.url],
                              )
                            }
                            className="accent-blue-700"
                          />
                          <span className="truncate font-medium text-slate-800">{p.url}</span>
                        </span>
                        <span className="shrink-0 rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[11px] text-slate-600">
                          {p.template}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {activePage?.tabOrderOverlayPath && (
                <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-slate-950">
                      Visual Tab-Order Map for {activePage.url} (Blue = Visible Focus, Red = Invisible Focus)
                    </h3>
                    <button
                      type="button"
                      onClick={() =>
                        setLightbox({
                          src: `${apiBase}/api/artifacts/${activePage.tabOrderOverlayPath}`,
                          alt: `Numbered keyboard tab order overlay for ${activePage.url}`,
                          caption: `Tab Order Overlay — ${activePage.url}`,
                        })
                      }
                      className="text-xs font-semibold text-blue-700 hover:underline"
                    >
                      Open Fullscreen
                    </button>
                  </div>
                  <img
                    src={`${apiBase}/api/artifacts/${activePage.tabOrderOverlayPath}`}
                    alt={`Numbered keyboard tab order overlay for ${activePage.url}`}
                    className="mt-3 max-w-full cursor-pointer rounded-xl border border-slate-200"
                    onClick={() =>
                      setLightbox({
                        src: `${apiBase}/api/artifacts/${activePage.tabOrderOverlayPath}`,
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
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-bold text-slate-950">Tab Order &amp; Focus Visibility Trace</h2>
                <select
                  aria-label="Select crawled page"
                  value={selectedPageIdx}
                  onChange={(e) => setSelectedPageIdx(Number(e.target.value))}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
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
                    <tr className="border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      <th className="py-2.5 pr-3">#</th>
                      <th className="py-2.5 pr-3">Selector</th>
                      <th className="py-2.5 pr-3">Role / Accessible Name</th>
                      <th className="py-2.5 pr-3">Focus Visible (2.4.7)</th>
                      <th className="py-2.5 pr-3">Obscured (2.4.11)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(activePage?.tabStops || []).map((stop) => (
                      <tr key={stop.index} className="hover:bg-slate-50">
                        <td className="py-2.5 pr-3 font-bold tabular-nums">{stop.index}</td>
                        <td className="py-2.5 pr-3 font-mono text-slate-700">{stop.selector}</td>
                        <td className="py-2.5 pr-3">
                          <span className="font-semibold text-slate-800">{stop.role}:</span>{' '}
                          {stop.accessibleName || <span className="italic text-red-600">(unnamed)</span>}
                        </td>
                        <td className="py-2.5 pr-3">
                          <span
                            className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${
                              stop.focusVisible ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-800'
                            }`}
                          >
                            {stop.focusVisible ? 'PASS' : 'FAIL (Invisible)'}
                          </span>
                        </td>
                        <td className="py-2.5 pr-3">
                          {stop.obscuredPercent > 0 ? (
                            <span className="rounded-md bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-800">
                              {stop.obscuredPercent}% ({stop.obscuredBy})
                            </span>
                          ) : (
                            <span className="text-emerald-700 font-medium">Clear</span>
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
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-base font-bold text-slate-950">NVDA &amp; Virtual Screen Reader Speech Log</h2>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="search"
                    aria-label="Filter speech announcements"
                    value={speechSearch}
                    onChange={(e) => setSpeechSearch(e.target.value)}
                    placeholder="Filter spoken phrases..."
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs placeholder:text-slate-400"
                  />
                  <select
                    aria-label="Select crawled page for speech log"
                    value={selectedPageIdx}
                    onChange={(e) => setSelectedPageIdx(Number(e.target.value))}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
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
                    <tr className="border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      <th className="py-2 pr-3">Step</th>
                      <th className="py-2 pr-3">Engine</th>
                      <th className="py-2 pr-3">Action</th>
                      <th className="py-2">Spoken Announcement</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono">
                    {filteredSpeech.map((ev) => (
                      <tr key={ev.step} className="hover:bg-slate-50">
                        <td className="py-2.5 pr-3 font-bold tabular-nums text-slate-500">#{ev.step}</td>
                        <td className="py-2.5 pr-3">
                          <span className="rounded bg-purple-50 px-2 py-0.5 text-[11px] font-bold text-purple-800">
                            {ev.engine}
                          </span>
                        </td>
                        <td className="py-2.5 pr-3 text-slate-600">{ev.action}</td>
                        <td className="py-2.5 text-slate-900">&ldquo;{ev.spokenPhrase}&rdquo;</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* TAB 5: WCAG 2.2 Matrix */}
          {activeTab === 'wcag55' && (
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-base font-bold text-slate-950">WCAG 2.2 Level A &amp; AA Compliance Matrix</h2>
                <div className="flex flex-wrap gap-2 text-xs">
                  <select
                    aria-label="Filter matrix status"
                    value={matrixStatusFilter}
                    onChange={(e) => setMatrixStatusFilter(e.target.value)}
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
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
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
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
                    <tr className="border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      <th className="py-2.5 pr-3">SC</th>
                      <th className="py-2.5 pr-3">Criterion</th>
                      <th className="py-2.5 pr-3">Level</th>
                      <th className="py-2.5 pr-3">Engines</th>
                      <th className="py-2.5 pr-3">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredMatrix.map((sc) => {
                      const statusCls =
                        sc.status === 'passed'
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                          : sc.status === 'failed'
                            ? 'bg-red-50 text-red-800 border-red-200'
                            : 'bg-amber-50 text-amber-800 border-amber-200';

                      return (
                        <tr key={sc.criterionId} className="hover:bg-slate-50">
                          <td className="py-2.5 pr-3 font-bold tabular-nums">{sc.criterionId}</td>
                          <td className="py-2.5 pr-3 font-medium text-slate-900">{sc.name}</td>
                          <td className="py-2.5 pr-3">{sc.level}</td>
                          <td className="py-2.5 pr-3 text-slate-600">{sc.enginesUsed.join(', ')}</td>
                          <td className="py-2.5 pr-3">
                            <span className={`rounded-md border px-2 py-0.5 text-[11px] font-bold uppercase ${statusCls}`}>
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
                    ? 'bg-emerald-100 text-emerald-900'
                    : item.status === 'fail'
                      ? 'bg-red-100 text-red-900'
                      : item.status === 'not_applicable'
                        ? 'bg-slate-200 text-slate-800'
                        : 'bg-amber-100 text-amber-900';

                return (
                  <div key={item.criterionId} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <h3 className="text-sm font-bold text-slate-950">
                          {item.criterionId} {item.name} (Level {item.level})
                        </h3>
                        <span className={`rounded-md px-2 py-0.5 text-[11px] font-bold uppercase ${badgeStyle}`}>
                          {item.status.replace('_', ' ')}
                        </span>
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        {(['pass', 'fail', 'not_applicable'] as const).map((st) => {
                          const active = item.status === st;
                          const btnColor = active
                            ? st === 'pass'
                              ? 'bg-emerald-700 text-white border-emerald-700'
                              : st === 'fail'
                                ? 'bg-red-700 text-white border-red-700'
                                : 'bg-slate-700 text-white border-slate-700'
                            : 'bg-white text-slate-800 border-slate-300 hover:bg-slate-50';

                          return (
                            <button
                              key={st}
                              type="button"
                              disabled={savingCriterion === item.criterionId}
                              onClick={() => updateChecklist(item.criterionId, st)}
                              className={`rounded-lg border px-3 py-1 text-xs font-semibold ${btnColor}`}
                            >
                              {savingCriterion === item.criterionId ? 'Saving...' : `Mark ${st.replace('_', ' ')}`}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <p className="mt-2 text-xs leading-relaxed text-slate-700">{item.prompt}</p>
                    <p className="mt-1 text-xs font-medium text-blue-800">{item.autoCollectedEvidence}</p>

                    <div className="mt-3 flex flex-wrap gap-2">
                      <input
                        type="text"
                        aria-label={`Reviewer notes for ${item.criterionId}`}
                        value={notesDraft[item.criterionId] ?? ''}
                        onChange={(e) =>
                          setNotesDraft((prev) => ({ ...prev, [item.criterionId]: e.target.value }))
                        }
                        placeholder="Add manual QA / NVDA verification notes..."
                        className="min-w-[240px] flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs placeholder:text-slate-400"
                      />
                      <button
                        type="button"
                        disabled={savingCriterion === item.criterionId}
                        onClick={() => updateChecklist(item.criterionId, item.status)}
                        className="rounded-lg border border-slate-300 bg-slate-50 px-3.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100"
                      >
                        Save Note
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
    </div>
  );
}

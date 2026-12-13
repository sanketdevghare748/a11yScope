'use client';

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import type { GuidedChecklistItem, ScanProgressLogEntry, ScanReport } from '@a11yscope/shared';
import { getApiUrl } from '../../../lib/api-url';

const API_URL = getApiUrl();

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

  // Manual review checklist state
  const [savingCriterion, setSavingCriterion] = useState<string | null>(null);
  const [notesDraft, setNotesDraft] = useState<Record<string, string>>({});
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);

  // Batch continuation state
  const [selectedNextUrls, setSelectedNextUrls] = useState<string[]>([]);
  const [continuingBatch, setContinuingBatch] = useState(false);

  async function fetchScan() {
    const res = await fetch(`${API_URL}/api/scans/${params.id}`);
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

    init();
    return () => {
      active = false;
      if (timer) clearInterval(timer);
    };
  }, [params.id, continuingBatch]);

  async function handleContinueScan(urls?: string[], batchSize = 5) {
    setContinuingBatch(true);
    setFeedbackMsg(null);
    try {
      const res = await fetch(`${API_URL}/api/scans/${params.id}/continue`, {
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
      setFeedbackMsg(`Scanning ${data.batchUrls.length} additional page(s) and merging into this report...`);
      await fetchScan();
    } catch (err) {
      setContinuingBatch(false);
      setFeedbackMsg(`Failed to continue scan: ${(err as Error).message}`);
    }
  }

  async function handleDeleteReport() {
    if (!window.confirm('Delete this report and all its screenshots permanently?')) return;
    const res = await fetch(`${API_URL}/api/scans/${params.id}`, { method: 'DELETE' });
    if (res.ok) {
      router.push('/');
    } else {
      setFeedbackMsg('Failed to delete report.');
    }
  }

  async function updateIssueReview(clusterId: string, reviewStatus: 'open' | 'confirmed' | 'dismissed') {
    const res = await fetch(`${API_URL}/api/scans/${params.id}/issues/${clusterId}`, {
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
      const res = await fetch(`${API_URL}/api/scans/${params.id}/checklist/${criterionId}`, {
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

  if (!scan) {
    return <p className="text-sm text-slate-600">Loading audit report...</p>;
  }

  const report = scan.reportJson;
  const logs = scan.logs || report?.logs || [];
  const checklistItems = scan.guidedChecklist || report?.guidedChecklist || [];
  const pendingPages = (report?.discoveredPages || []).filter((d) => d.status === 'pending');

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

  const renderLogConsole = (entries: ScanProgressLogEntry[], title: string) => (
    <div className="rounded-xl border border-slate-800 bg-slate-950 p-4 text-slate-100">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-sm font-bold text-slate-100">{title}</h2>
        <span className="text-xs text-slate-400">{entries.length} event(s)</span>
      </div>
      <div className="max-h-96 space-y-1.5 overflow-y-auto font-mono text-xs">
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
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Link href="/" className="text-sm font-medium text-blue-700 underline">
            &larr; Back to Dashboard
          </Link>
          <h1 className="mt-1 text-2xl font-bold text-slate-900">{scan.targetUrl}</h1>
          <p className="text-sm text-slate-600">
            Status: <strong className="uppercase">{scan.status}</strong>
            {report ? (
              <>
                {' '}
                · {report.pagesScanned} page(s) · {report.statesExplored} interactive states · AI:{' '}
                <strong>
                  {report.aiProviderUsed === 'none'
                    ? 'Deterministic Only (No AI)'
                    : `${report.aiProviderUsed} (${report.aiModelUsed || 'default'})`}
                </strong>{' '}
                · Best Practices: <strong>{report.includeBestPractices ? 'Included' : 'Excluded'}</strong>
              </>
            ) : null}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {report && pendingPages.length > 0 && scan.status !== 'running' && (
            <button
              type="button"
              disabled={continuingBatch}
              onClick={() => handleContinueScan(undefined, 5)}
              className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
            >
              Scan Next {Math.min(5, pendingPages.length)} Unscanned Pages
            </button>
          )}
          {report && (
            <>
              <a
                href={`${API_URL}/api/scans/${scan.id}/pdf`}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-100"
              >
                Download PDF Report
              </a>
              <a
                href={`${API_URL}/api/scans/${scan.id}/vpat`}
                className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800"
              >
                Export VPAT 2.5 Draft
              </a>
            </>
          )}
          <button
            type="button"
            onClick={handleDeleteReport}
            className="rounded-lg border border-red-300 bg-red-50 px-4 py-2 text-sm font-semibold text-red-800 hover:bg-red-100"
          >
            Delete Report
          </button>
        </div>
      </div>

      {feedbackMsg && (
        <div role="status" aria-live="polite" className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-sm font-medium text-blue-900">
          {feedbackMsg}
        </div>
      )}

      {!report ? (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <p className="text-sm font-medium text-slate-800">
              {scan.errorMessage
                ? `Scan failed: ${scan.errorMessage}`
                : 'Scan in progress — auto-refreshing live logs every 1.5s...'}
            </p>
          </div>
          {renderLogConsole(logs, 'Live Scan Execution Log')}
        </div>
      ) : (
        <>
          {(scan.status === 'running' || scan.status === 'queued') && (
            <div className="space-y-3">
              <div className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm font-semibold text-blue-900">
                Scanning additional pages &amp; merging results into this unified report...
              </div>
              {renderLogConsole(logs.slice(-12), 'Live Continuation Log')}
            </div>
          )}

          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-semibold uppercase text-slate-500">WCAG 2.2 AA Score</div>
              <div className="mt-1 text-3xl font-bold text-blue-700">{report.score}/100</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-semibold uppercase text-slate-500">Root-Cause Clusters</div>
              <div className="mt-1 text-3xl font-bold text-slate-900">{report.clusteredIssues.length}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-semibold uppercase text-slate-500">Criteria Audited</div>
              <div className="mt-1 text-3xl font-bold text-slate-900">
                {report.selectedWcagCriteria?.length || 55}/55
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-semibold uppercase text-slate-500">Manual Review Left</div>
              <div className="mt-1 text-3xl font-bold text-amber-700">
                {checklistItems.filter((i) => i.status === 'pending').length} / {checklistItems.length}
              </div>
            </div>
          </div>

          <div role="tablist" aria-label="Audit Report Sections" className="flex flex-wrap gap-2 border-b border-slate-200 pb-2">
            {(
              [
                ['issues', `Clustered Issues (${report.clusteredIssues.length})`],
                ['pages', `Pages (${report.pagesScanned} scanned / ${(report.discoveredPages || []).length} found)`],
                ['keyboard', 'Keyboard & Focus Stops'],
                ['nvda', 'NVDA / Screen Reader Log'],
                ['wcag55', 'WCAG 2.2 Matrix'],
                ['checklist', `Manual Review (${checklistItems.length})`],
                ['logs', `Execution Logs (${logs.length})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                role="tab"
                aria-selected={activeTab === key}
                onClick={() => setActiveTab(key)}
                className={`rounded-lg px-4 py-2 text-sm font-semibold ${
                  activeTab === key ? 'bg-blue-700 text-white' : 'bg-white text-slate-700 hover:bg-slate-100'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {activeTab === 'issues' && (
            <section className="space-y-4">
              <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-white p-4 md:grid-cols-5">
                <div>
                  <label htmlFor="search-issues" className="block text-xs font-semibold text-slate-700">
                    Search Issues / Selector / WCAG
                  </label>
                  <input
                    id="search-issues"
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="e.g. 2.4.7, button, focus..."
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs placeholder:text-slate-400"
                  />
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
                      DOM Rules ({report.clusteredIssues.filter((c) => c.engine === 'E1_DOM').length})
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
                <div className="flex flex-col justify-end gap-1 text-xs text-slate-600">
                  <label className="flex items-center gap-1.5 font-medium">
                    <input
                      type="checkbox"
                      checked={showDismissed}
                      onChange={(e) => setShowDismissed(e.target.checked)}
                    />
                    Show dismissed false positives
                  </label>
                  <span>
                    Showing <strong>{filteredIssues.length}</strong> of {report.clusteredIssues.length} clusters
                  </span>
                </div>
              </div>

              {filteredIssues.map((issue) => (
                <article
                  key={issue.clusterId}
                  className={`rounded-xl border bg-white p-5 ${
                    issue.reviewStatus === 'dismissed'
                      ? 'border-slate-200 opacity-65'
                      : issue.reviewStatus === 'confirmed'
                        ? 'border-emerald-300'
                        : 'border-slate-200'
                  }`}
                >
                  <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                    <div className="lg:col-span-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded bg-red-100 px-2 py-0.5 text-xs font-bold uppercase text-red-900">
                            {issue.severity}
                          </span>
                          <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700">
                            {issue.isBestPractice ? 'Best Practice' : `WCAG ${issue.wcagCriteria.join(', ')} (Level ${issue.level})`}
                          </span>
                          <span className="rounded bg-blue-50 px-2 py-0.5 text-xs font-semibold text-blue-800">
                            {issue.engine}
                          </span>
                          <span className="rounded bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-800">
                            {Math.round(issue.confidence * 100)}% confidence
                          </span>
                          {issue.reviewStatus && issue.reviewStatus !== 'open' && (
                            <span className="rounded bg-slate-800 px-2 py-0.5 text-xs font-bold uppercase text-white">
                              {issue.reviewStatus}
                            </span>
                          )}
                        </div>
                        <span className="text-xs font-semibold text-slate-600">
                          {issue.occurrenceCount}x across {issue.affectedUrls.length} page(s)
                        </span>
                      </div>

                      <h2 className="mt-2 text-base font-bold text-slate-900">{issue.title}</h2>
                      <p className="mt-1 text-sm text-slate-700">{issue.description}</p>

                      <div className="mt-3 rounded bg-slate-50 p-3 font-mono text-xs text-slate-800">
                        <div>Selector: {issue.sampleSelector}</div>
                        <div className="mt-1 text-slate-500">HTML: {issue.sampleHtml}</div>
                      </div>

                      <div className="mt-2 text-xs text-slate-600">
                        <strong>Steps:</strong> {issue.reproductionSteps.join(' -> ')}
                      </div>

                      {issue.affectedUrls.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {issue.affectedUrls.slice(0, 4).map((u) => (
                            <span key={u} className="rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-700">
                              {u}
                            </span>
                          ))}
                          {issue.affectedUrls.length > 4 && (
                            <span className="text-[11px] text-slate-500">
                              +{issue.affectedUrls.length - 4} more pages
                            </span>
                          )}
                        </div>
                      )}

                      {issue.nvdaSpokenActual && (
                        <div className="mt-2 rounded border border-purple-200 bg-purple-50 p-2 text-xs text-purple-900">
                          <strong>NVDA Speech Output:</strong> &ldquo;{issue.nvdaSpokenActual}&rdquo; &rarr;{' '}
                          <strong>Expected:</strong> &ldquo;{issue.nvdaSpokenExpected}&rdquo;
                        </div>
                      )}
                      {issue.fixSuggestion && (
                        <p className="mt-2 text-xs text-emerald-800">
                          <strong>Recommended Fix:</strong> {issue.fixSuggestion}
                        </p>
                      )}

                      <div className="mt-3 flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => updateIssueReview(issue.clusterId, 'confirmed')}
                          className="rounded border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-900 hover:bg-emerald-100"
                        >
                          Confirm Valid
                        </button>
                        <button
                          type="button"
                          onClick={() => updateIssueReview(issue.clusterId, 'dismissed')}
                          className="rounded border border-slate-300 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                        >
                          Dismiss (False Positive)
                        </button>
                        {issue.reviewStatus && issue.reviewStatus !== 'open' && (
                          <button
                            type="button"
                            onClick={() => updateIssueReview(issue.clusterId, 'open')}
                            className="rounded border border-slate-300 px-2.5 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-100"
                          >
                            Reopen
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-col justify-start">
                      {issue.screenshotPath ? (
                        <a
                          href={`${API_URL}/api/artifacts/${issue.screenshotPath}`}
                          target="_blank"
                          rel="noreferrer"
                          className="block overflow-hidden rounded-lg border border-slate-200 bg-slate-50"
                        >
                          <img
                            src={`${API_URL}/api/artifacts/${issue.screenshotPath}`}
                            alt={`Annotated screenshot highlighting ${issue.title}`}
                            className="h-auto w-full object-contain"
                          />
                          <div className="border-t border-slate-200 bg-white px-2.5 py-1.5 text-center text-[11px] font-medium text-blue-700">
                            Click to inspect full visual evidence
                          </div>
                        </a>
                      ) : (
                        <div className="flex h-36 items-center justify-center rounded-lg border border-dashed border-slate-300 bg-slate-50 p-3 text-center text-xs text-slate-500">
                          Page-level rule (no single element crop)
                        </div>
                      )}
                    </div>
                  </div>
                </article>
              ))}
            </section>
          )}

          {activeTab === 'pages' && (
            <section className="space-y-4">
              <div className="rounded-xl border border-slate-200 bg-white p-5">
                <h2 className="text-lg font-bold text-slate-900">
                  Pages Already Read &amp; Audited ({report.pageResults.length})
                </h2>
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-600">
                        <th className="py-2 pr-3">Page URL</th>
                        <th className="py-2 pr-3">Score</th>
                        <th className="py-2 pr-3">States</th>
                        <th className="py-2 pr-3">400% Reflow</th>
                        <th className="py-2 pr-3">Text Spacing</th>
                        <th className="py-2 pr-3">Raw Issues</th>
                        <th className="py-2 pr-3">Inspect</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.pageResults.map((p, idx) => (
                        <tr key={p.url} className="border-b border-slate-100">
                          <td className="py-2.5 pr-3 font-medium text-slate-900">{p.url}</td>
                          <td className="py-2.5 pr-3 font-bold text-blue-700">{p.pageScore}/100</td>
                          <td className="py-2.5 pr-3">{p.stateCount}</td>
                          <td className="py-2.5 pr-3">{p.reflowPassed ? 'PASS' : 'FAIL'}</td>
                          <td className="py-2.5 pr-3">{p.textSpacingPassed ? 'PASS' : 'FAIL'}</td>
                          <td className="py-2.5 pr-3">{p.rawIssues.length}</td>
                          <td className="py-2.5 pr-3">
                            <button
                              onClick={() => setSelectedPageIdx(idx)}
                              className="font-semibold text-blue-700 underline"
                            >
                              View Tab Map
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {pendingPages.length > 0 && (
                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-base font-bold text-slate-900">
                        Discovered Remaining Pages Not Yet Scanned ({pendingPages.length})
                      </h3>
                      <p className="text-xs text-slate-600">
                        Click once to scan the next batch (or pick specific pages) and merge findings into this unified report.
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={continuingBatch || scan.status === 'running'}
                        onClick={() => handleContinueScan(undefined, 5)}
                        className="rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
                      >
                        Scan Next {Math.min(5, pendingPages.length)} Unique Pages (1 Click)
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedNextUrls(
                            selectedNextUrls.length === pendingPages.length ? [] : pendingPages.map((p) => p.url),
                          )
                        }
                        className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                      >
                        {selectedNextUrls.length === pendingPages.length ? 'Unselect All' : 'Select All'}
                      </button>
                      {selectedNextUrls.length > 0 && (
                        <button
                          type="button"
                          disabled={continuingBatch || scan.status === 'running'}
                          onClick={() => handleContinueScan(selectedNextUrls)}
                          className="rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
                        >
                          Scan Selected ({selectedNextUrls.length}) &amp; Merge
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="mt-4 max-h-72 space-y-1.5 overflow-y-auto pr-1">
                    {pendingPages.map((p) => (
                      <label key={p.url} className="flex items-center justify-between gap-3 rounded border border-slate-100 px-3 py-2 text-xs hover:bg-slate-50">
                        <span className="flex items-center gap-2 truncate">
                          <input
                            type="checkbox"
                            checked={selectedNextUrls.includes(p.url)}
                            onChange={() =>
                              setSelectedNextUrls((prev) =>
                                prev.includes(p.url) ? prev.filter((u) => u !== p.url) : [...prev, p.url],
                              )
                            }
                          />
                          <span className="truncate font-medium text-slate-800">{p.url}</span>
                        </span>
                        <span className="shrink-0 rounded bg-slate-100 px-2 py-0.5 font-mono text-[11px] text-slate-600">
                          {p.template}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {activePage?.tabOrderOverlayPath && (
                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <h3 className="text-sm font-bold text-slate-900">
                    Visual Tab-Order Map for {activePage.url} (Blue = Focus Visible, Red = Invisible Focus)
                  </h3>
                  <img
                    src={`${API_URL}/api/artifacts/${activePage.tabOrderOverlayPath}`}
                    alt={`Numbered keyboard tab order overlay for ${activePage.url}`}
                    className="mt-3 max-w-full rounded-lg border border-slate-200"
                  />
                </div>
              )}
            </section>
          )}

          {activeTab === 'keyboard' && (
            <section className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-bold text-slate-900">Tab Order &amp; Focus Visibility Trace</h2>
                <select
                  aria-label="Select crawled page"
                  value={selectedPageIdx}
                  onChange={(e) => setSelectedPageIdx(Number(e.target.value))}
                  className="rounded border border-slate-300 px-2.5 py-1 text-xs"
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
                    <tr className="border-b border-slate-200 text-slate-600">
                      <th className="py-2 pr-3">#</th>
                      <th className="py-2 pr-3">Selector</th>
                      <th className="py-2 pr-3">Role / Accessible Name</th>
                      <th className="py-2 pr-3">Focus Visible (2.4.7)</th>
                      <th className="py-2 pr-3">Obscured (2.4.11)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(activePage?.tabStops || []).map((stop) => (
                      <tr key={stop.index} className="border-b border-slate-100">
                        <td className="py-2 pr-3 font-bold">{stop.index}</td>
                        <td className="py-2 pr-3 font-mono">{stop.selector}</td>
                        <td className="py-2 pr-3">
                          {stop.role}: {stop.accessibleName || '(unnamed)'}
                        </td>
                        <td className="py-2 pr-3">{stop.focusVisible ? 'PASS' : 'FAIL (Invisible)'}</td>
                        <td className="py-2 pr-3">
                          {stop.obscuredPercent > 0 ? `${stop.obscuredPercent}% (${stop.obscuredBy})` : 'Clear'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {activeTab === 'nvda' && (
            <section className="rounded-xl border border-slate-200 bg-white p-5">
              <h2 className="text-lg font-bold text-slate-900">NVDA &amp; Virtual Screen Reader Speech Log</h2>
              <ul className="mt-4 space-y-2 font-mono text-xs">
                {(activePage?.speechEvents || []).map((ev) => (
                  <li key={ev.step} className="rounded border border-slate-200 bg-slate-50 p-2">
                    <span className="font-bold text-purple-800">[{ev.engine}]</span> #{ev.step} ({ev.action}):{' '}
                    <span className="text-slate-900">&ldquo;{ev.spokenPhrase}&rdquo;</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {activeTab === 'wcag55' && (
            <section className="rounded-xl border border-slate-200 bg-white p-5">
              <h2 className="text-lg font-bold text-slate-900">WCAG 2.2 Level A &amp; AA Criteria Matrix</h2>
              <div className="mt-4 overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-600">
                      <th className="py-2 pr-3">SC</th>
                      <th className="py-2 pr-3">Criterion</th>
                      <th className="py-2 pr-3">Level</th>
                      <th className="py-2 pr-3">Engines</th>
                      <th className="py-2 pr-3">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.criterionBreakdown.map((sc) => (
                      <tr key={sc.criterionId} className="border-b border-slate-100">
                        <td className="py-2 pr-3 font-bold">{sc.criterionId}</td>
                        <td className="py-2 pr-3">{sc.name}</td>
                        <td className="py-2 pr-3">{sc.level}</td>
                        <td className="py-2 pr-3 text-slate-600">{sc.enginesUsed.join(', ')}</td>
                        <td className="py-2 pr-3 font-semibold uppercase">{sc.status.replace('_', ' ')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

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
                  <div key={item.criterionId} className="rounded-xl border border-slate-200 bg-white p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <h3 className="text-sm font-bold text-slate-900">
                          {item.criterionId} {item.name} (Level {item.level})
                        </h3>
                        <span className={`rounded px-2 py-0.5 text-[11px] font-bold uppercase ${badgeStyle}`}>
                          {item.status.replace('_', ' ')}
                        </span>
                      </div>

                      <div className="flex flex-wrap gap-2">
                        {(['pass', 'fail', 'not_applicable'] as const).map((st) => {
                          const active = item.status === st;
                          const btnColor = active
                            ? st === 'pass'
                              ? 'bg-emerald-700 text-white border-emerald-700'
                              : st === 'fail'
                                ? 'bg-red-700 text-white border-red-700'
                                : 'bg-slate-700 text-white border-slate-700'
                            : 'bg-white text-slate-800 border-slate-300 hover:bg-slate-100';

                          return (
                            <button
                              key={st}
                              type="button"
                              disabled={savingCriterion === item.criterionId}
                              onClick={() => updateChecklist(item.criterionId, st)}
                              className={`rounded border px-2.5 py-1 text-xs font-semibold ${btnColor}`}
                            >
                              {savingCriterion === item.criterionId ? 'Saving...' : `Mark ${st.replace('_', ' ')}`}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <p className="mt-1.5 text-xs text-slate-700">{item.prompt}</p>
                    <p className="mt-1 text-xs text-blue-800">{item.autoCollectedEvidence}</p>

                    <div className="mt-3 flex flex-wrap gap-2">
                      <input
                        type="text"
                        aria-label={`Reviewer notes for ${item.criterionId}`}
                        value={notesDraft[item.criterionId] ?? ''}
                        onChange={(e) =>
                          setNotesDraft((prev) => ({ ...prev, [item.criterionId]: e.target.value }))
                        }
                        placeholder="Add manual QA / NVDA verification notes..."
                        className="min-w-[240px] flex-1 rounded border border-slate-300 px-2.5 py-1 text-xs placeholder:text-slate-400"
                      />
                      <button
                        type="button"
                        disabled={savingCriterion === item.criterionId}
                        onClick={() => updateChecklist(item.criterionId, item.status)}
                        className="rounded border border-slate-300 bg-slate-50 px-3 py-1 text-xs font-semibold text-slate-800 hover:bg-slate-100"
                      >
                        Save Note
                      </button>
                    </div>
                  </div>
                );
              })}
            </section>
          )}

          {activeTab === 'logs' && <section>{renderLogConsole(logs, 'Full Scan Execution Logs')}</section>}
        </>
      )}
    </div>
  );
}

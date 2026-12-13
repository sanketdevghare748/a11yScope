import crypto from 'node:crypto';
import {
  WCAG_22_AA_CATALOG,
  WCAG_CRITERION_MAP,
  type CriterionStatusSummary,
  type DiscoveredPageEntry,
  type GuidedChecklistItem,
  type IssueCluster,
  type PageAuditResult,
  type RawIssue,
  type ScanReport,
} from '@a11yscope/shared';

function normalizeSelectorPattern(selector: string): string {
  return selector
    .replace(/:nth-child\(\d+\)/g, ':nth-child(*)')
    .replace(/:nth-of-type\(\d+\)/g, ':nth-of-type(*)')
    .replace(/([#._-])\d{2,}/g, '$1*')
    .trim();
}

function getConfidenceTier(confidence: number): 'verified' | 'likely' | 'needs_review' {
  if (confidence >= 0.9) return 'verified';
  if (confidence >= 0.75) return 'likely';
  return 'needs_review';
}

export function filterIssuesBySelectedCriteria(
  rawIssues: RawIssue[],
  selectedWcagCriteria?: string[],
): RawIssue[] {
  if (!selectedWcagCriteria || selectedWcagCriteria.length === 0) {
    return rawIssues;
  }
  const allowed = new Set(selectedWcagCriteria);
  return rawIssues.filter(
    (issue) => issue.isBestPractice || issue.wcagCriteria.some((c) => allowed.has(c)),
  );
}

export function clusterIssues(rawIssues: RawIssue[]): IssueCluster[] {
  const map = new Map<string, IssueCluster>();

  for (const issue of rawIssues) {
    const primarySc = issue.wcagCriteria[0] || '4.1.2';
    const normSelector = normalizeSelectorPattern(issue.selector);
    const sigRaw = `${issue.ruleId}::${primarySc}::${normSelector}::${issue.title}`;
    const signature = crypto.createHash('sha1').update(sigRaw).digest('hex').slice(0, 16);

    const existing = map.get(signature);
    if (existing) {
      existing.occurrenceCount += 1;
      if (!existing.affectedUrls.includes(issue.url)) {
        existing.affectedUrls.push(issue.url);
      }
      if (!existing.screenshotPath && issue.screenshotPath) {
        existing.screenshotPath = issue.screenshotPath;
      }
      continue;
    }

    const scMeta = WCAG_CRITERION_MAP.get(primarySc);
    map.set(signature, {
      clusterId: `cls_${signature}`,
      signature,
      ruleId: issue.ruleId,
      wcagCriteria: issue.wcagCriteria,
      principle: scMeta?.principle || 'Robust',
      level: scMeta?.level || 'A',
      engine: issue.engine,
      severity: issue.severity,
      title: issue.title,
      description: issue.description,
      occurrenceCount: 1,
      affectedUrls: [issue.url],
      sampleSelector: issue.selector,
      sampleHtml: issue.htmlSnippet,
      reproductionSteps: issue.reproductionSteps,
      screenshotPath: issue.screenshotPath,
      nvdaSpokenActual: issue.nvdaSpokenActual,
      nvdaSpokenExpected: issue.nvdaSpokenExpected,
      confidence: issue.confidence,
      confidenceTier: getConfidenceTier(issue.confidence),
      needsHumanReview: Boolean(issue.needsHumanReview),
      isBestPractice: Boolean(issue.isBestPractice),
      fixSuggestion: issue.fixSuggestion,
    });
  }

  const severityRank = { critical: 0, serious: 1, moderate: 2, minor: 3 };
  return Array.from(map.values()).sort(
    (a, b) =>
      b.confidence - a.confidence ||
      severityRank[a.severity] - severityRank[b.severity] ||
      b.occurrenceCount - a.occurrenceCount,
  );
}

export function buildCriterionBreakdown(
  clusters: IssueCluster[],
  selectedWcagCriteria?: string[],
): CriterionStatusSummary[] {
  const allowed =
    selectedWcagCriteria && selectedWcagCriteria.length > 0
      ? new Set(selectedWcagCriteria)
      : null;

  return WCAG_22_AA_CATALOG.map((sc) => {
    if (allowed && !allowed.has(sc.id)) {
      return {
        criterionId: sc.id,
        name: sc.name,
        level: sc.level,
        principle: sc.principle,
        status: 'not_applicable',
        issueClusterCount: 0,
        enginesUsed: sc.engines,
      };
    }

    const matching = clusters.filter((c) => c.wcagCriteria.includes(sc.id));
    const hasHardFail = matching.some((c) => !c.needsHumanReview && c.confidence >= 0.75);
    const hasNeedsReview =
      matching.some((c) => c.needsHumanReview || c.confidence < 0.75) ||
      sc.engines.includes('E5_GUIDED_HUMAN');

    let status: CriterionStatusSummary['status'] = 'passed';
    if (hasHardFail) status = 'failed';
    else if (hasNeedsReview) status = 'needs_review';

    return {
      criterionId: sc.id,
      name: sc.name,
      level: sc.level,
      principle: sc.principle,
      status,
      issueClusterCount: matching.length,
      enginesUsed: sc.engines,
    };
  });
}

export function buildGuidedChecklist(
  pages: PageAuditResult[],
  clusters: IssueCluster[],
  selectedWcagCriteria?: string[],
): GuidedChecklistItem[] {
  const allowed =
    selectedWcagCriteria && selectedWcagCriteria.length > 0
      ? new Set(selectedWcagCriteria)
      : null;

  const humanCriteria = WCAG_22_AA_CATALOG.filter(
    (c) =>
      (!allowed || allowed.has(c.id)) &&
      (c.engines.includes('E5_GUIDED_HUMAN') ||
        clusters.some((cl) => cl.wcagCriteria.includes(c.id) && cl.needsHumanReview)),
  );

  return humanCriteria.map((sc) => {
    const related = clusters.filter((c) => c.wcagCriteria.includes(sc.id));
    const evidence =
      related.length > 0
        ? `Engine flagged ${related.length} cluster(s) across ${pages.length} page(s): ${related.map((r) => r.title).slice(0, 2).join('; ')}`
        : `Automated scan inspected ${pages.length} page(s) (${pages.reduce((s, p) => s + p.stateCount, 0)} interactive states). Confirm manual UX/policy compliance.`;

    return {
      criterionId: sc.id,
      name: sc.name,
      level: sc.level,
      prompt: sc.summary,
      autoCollectedEvidence: evidence,
      status: 'pending',
    };
  });
}

export function computeReadinessScore(clusters: IssueCluster[]): number {
  const weights = { critical: 8, serious: 4, moderate: 1.5, minor: 0.5 };
  let penalty = 0;
  for (const c of clusters) {
    if (c.needsHumanReview || c.confidence < 0.75 || c.isBestPractice) continue;
    penalty += weights[c.severity];
  }
  return Math.max(0, Math.min(100, Math.round(100 - penalty * 1.3)));
}

/**
 * Merges a continuation batch scan into an existing multi-page ScanReport,
 * deduplicating shared component issues across all pages into one unified report.
 */
export function mergeScanReports(existing: ScanReport, addition: ScanReport): ScanReport {
  const pageMap = new Map<string, PageAuditResult>();
  for (const p of existing.pageResults) pageMap.set(p.url, p);
  for (const p of addition.pageResults) pageMap.set(p.url, p);
  const mergedPages = Array.from(pageMap.values());

  const allRaw = mergedPages.flatMap((p) => p.rawIssues);
  const prevReviewBySig = new Map(
    existing.clusteredIssues.map((c) => [c.signature, c.reviewStatus]),
  );
  const mergedClusters = clusterIssues(allRaw).map((c) => ({
    ...c,
    reviewStatus: prevReviewBySig.get(c.signature) || c.reviewStatus,
  }));

  const activeClusters = mergedClusters.filter((c) => c.reviewStatus !== 'dismissed');
  const score = computeReadinessScore(activeClusters);
  const criterionBreakdown = buildCriterionBreakdown(mergedClusters, existing.selectedWcagCriteria);

  const prevChecklistMap = new Map(existing.guidedChecklist.map((g) => [g.criterionId, g]));
  const guidedChecklist = buildGuidedChecklist(mergedPages, mergedClusters, existing.selectedWcagCriteria).map(
    (item) => {
      const prev = prevChecklistMap.get(item.criterionId);
      return prev ? { ...item, status: prev.status, reviewerNotes: prev.reviewerNotes } : item;
    },
  );

  const scannedSet = new Set(mergedPages.map((p) => p.url));
  const discoveredMap = new Map<string, DiscoveredPageEntry>();
  for (const d of existing.discoveredPages || []) {
    discoveredMap.set(d.url, { ...d, status: scannedSet.has(d.url) ? 'scanned' : 'pending' });
  }
  for (const d of addition.discoveredPages || []) {
    discoveredMap.set(d.url, { ...d, status: scannedSet.has(d.url) ? 'scanned' : 'pending' });
  }

  return {
    ...existing,
    completedAt: addition.completedAt,
    score,
    pagesScanned: mergedPages.length,
    statesExplored: mergedPages.reduce((acc, p) => acc + p.stateCount, 0),
    totalRawIssues: allRaw.length,
    clusteredIssues: mergedClusters,
    criterionBreakdown,
    guidedChecklist,
    pageResults: mergedPages,
    discoveredPages: Array.from(discoveredMap.values()),
    logs: [...(existing.logs || []), ...(addition.logs || [])],
  };
}

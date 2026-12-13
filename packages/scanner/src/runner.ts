import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium, type Page } from 'playwright';
import {
  WCAG_22_AA_CATALOG,
  type DiscoveredPageEntry,
  type PageAuditResult,
  type RawIssue,
  type ScanProgressLogEntry,
  type ScanReport,
  type ScanRequestConfig,
} from '@a11yscope/shared';
import { createAuthenticatedContext, detectSessionExpired } from './auth-loader.js';
import {
  buildCriterionBreakdown,
  buildGuidedChecklist,
  clusterIssues,
  computeReadinessScore,
  filterIssuesBySelectedCriteria,
} from './clustering.js';
import { runTier1DomChecks } from './engines/tier1-dom.js';
import { runTier2KeyboardAndFocusChecks } from './engines/tier2-keyboard-focus.js';
import { runTier2bInteractiveActions } from './engines/tier2b-interactive-actions.js';
import { runTier3ScreenReaderChecks } from './engines/tier3-screen-reader.js';
import { resolveAiModelName, runTier4AiAudit } from './engines/tier4-ai.js';
import { captureAnnotatedElementScreenshot } from './evidence.js';
import { attachSafeModeGuards, DEFAULT_SAFE_MODE, isDestructiveLabel } from './safe-mode.js';

export interface RunAuditHooks {
  onLog?: (entry: ScanProgressLogEntry) => void | Promise<void>;
}

async function getAxStructureHash(page: Page): Promise<string> {
  try {
    const snap = await page.locator('body').ariaSnapshot();
    return crypto.createHash('sha1').update(snap).digest('hex').slice(0, 12);
  } catch {
    return crypto.createHash('sha1').update(page.url()).digest('hex').slice(0, 12);
  }
}

function normalizeCrawlUrl(rawUrl: string): string {
  const u = new URL(rawUrl);
  u.hash = '';
  for (const key of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'ref', 'ref_', 'qid', 'sr']) {
    u.searchParams.delete(key);
  }
  return u.toString();
}

function toRouteTemplate(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const segments = u.pathname
      .split('/')
      .filter(Boolean)
      .map((seg) => {
        if (/^\d+$/.test(seg)) return ':id';
        if (/^[0-9a-f]{8,}$/i.test(seg)) return ':hash';
        if (/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(seg)) return ':uuid';
        if (seg.startsWith('@')) return '@:handle';
        if (seg.length >= 10 && /[0-9]/.test(seg) && /[a-zA-Z]/.test(seg)) return ':slug';
        return seg;
      });
    return '/' + segments.join('/');
  } catch {
    return '/';
  }
}

async function fetchSitemapUrls(origin: string): Promise<string[]> {
  if (!origin.startsWith('http://') && !origin.startsWith('https://')) return [];
  try {
    const res = await fetch(`${origin}/sitemap.xml`, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return [];
    const xml = await res.text();
    const matches = Array.from(xml.matchAll(/<loc>(.*?)<\/loc>/gi)).map((m) => m[1].trim());
    return matches.filter((u) => u.startsWith(origin)).slice(0, 60);
  } catch {
    return [];
  }
}

/**
 * Main Stateful & Authenticated Multi-Page Accessibility Audit Runner.
 */
export async function runAccessibilityAudit(
  scanId: string,
  config: ScanRequestConfig,
  artifactsRoot = './artifacts',
  hooks: RunAuditHooks = {},
): Promise<ScanReport> {
  const startedAt = new Date().toISOString();
  const safeMode = config.safeMode ?? DEFAULT_SAFE_MODE;
  const includeBestPractices = Boolean(config.includeBestPractices);
  const selectedCriteria =
    config.selectedWcagCriteria && config.selectedWcagCriteria.length > 0
      ? config.selectedWcagCriteria
      : WCAG_22_AA_CATALOG.map((c) => c.id);
  const primaryViewport = config.viewports?.[0] || { name: 'desktop', width: 1440, height: 900 };
  const scanArtifactsDir = path.join(artifactsRoot, scanId);
  await fs.mkdir(scanArtifactsDir, { recursive: true });

  const logs: ScanProgressLogEntry[] = [];
  const emitLog = async (
    phase: string,
    message: string,
    level: ScanProgressLogEntry['level'] = 'info',
  ) => {
    const entry: ScanProgressLogEntry = {
      timestamp: new Date().toISOString(),
      level,
      phase,
      message,
    };
    logs.push(entry);
    await hooks.onLog?.(entry);
  };

  await emitLog(
    'Setup',
    `Starting scan ${scanId} for ${config.targetUrl} (maxPages=${config.maxPages}, criteria=${selectedCriteria.length}/55, bestPractices=${includeBestPractices}, ai=${config.ai.provider})`,
  );

  const browser = await chromium.launch({ headless: true });
  const pageResults: PageAuditResult[] = [];
  const discoveredMap = new Map<string, DiscoveredPageEntry>();

  try {
    await emitLog('Auth', `Initializing browser context (authMode=${config.auth.mode}, safeMode=${safeMode.enabled})`);
    const context = await createAuthenticatedContext(browser, config.auth, primaryViewport);
    const page = await context.newPage();
    await attachSafeModeGuards(page, safeMode);

    const origin = new URL(config.targetUrl).origin;
    const excludeSet = new Set((config.excludeUrls || []).map((u) => normalizeCrawlUrl(u)));
    const dedupeByTemplate = config.dedupeByTemplate ?? true;
    const explicitMode = Boolean(config.explicitUrls && config.explicitUrls.length > 0);
    const initialSeeds = explicitMode
      ? config.explicitUrls!.map((u) => normalizeCrawlUrl(u)).filter((u) => !excludeSet.has(u))
      : [normalizeCrawlUrl(config.targetUrl)];

    const queue: string[] = [...initialSeeds];
    const visitedUrls = new Set<string>();
    const visitedTemplateCounts = new Map<string, number>();
    const visitedStateHashes = new Set<string>();
    const capturedIssueScreens = new Set<string>();
    const targetLimit = explicitMode ? initialSeeds.length : config.maxPages;

    for (const seed of initialSeeds) {
      discoveredMap.set(seed, { url: seed, template: toRouteTemplate(seed), status: 'pending' });
    }

    if (!explicitMode) {
      const sitemapUrls = await fetchSitemapUrls(origin);
      if (sitemapUrls.length > 0) {
        await emitLog('Discovery', `Found ${sitemapUrls.length} route(s) in ${origin}/sitemap.xml`);
      }
      for (const smUrl of sitemapUrls) {
        try {
          const norm = normalizeCrawlUrl(smUrl);
          const tpl = toRouteTemplate(norm);
          if (!discoveredMap.has(norm) && discoveredMap.size < 200) {
            discoveredMap.set(norm, { url: norm, template: tpl, status: 'pending' });
          }
          const tplCount = visitedTemplateCounts.get(tpl) || 0;
          if (!excludeSet.has(norm) && !queue.includes(norm) && (!dedupeByTemplate || tplCount < 1)) {
            visitedTemplateCounts.set(tpl, tplCount + 1);
            queue.push(norm);
          }
        } catch {
          // Ignore malformed sitemap entry
        }
      }
    }

    while (queue.length > 0 && visitedUrls.size < targetLimit) {
      const currentUrl = queue.shift()!;
      if (visitedUrls.has(currentUrl) || excludeSet.has(currentUrl)) continue;
      visitedUrls.add(currentUrl);
      const curTpl = toRouteTemplate(currentUrl);
      discoveredMap.set(currentUrl, { url: currentUrl, template: curTpl, status: 'scanned' });

      await emitLog('Navigate', `Loading page ${visitedUrls.size}/${targetLimit} (${curTpl}): ${currentUrl}`);
      await page.goto(currentUrl, { waitUntil: 'networkidle', timeout: 40_000 }).catch(async () => {
        await page.goto(currentUrl, { waitUntil: 'domcontentloaded', timeout: 25_000 });
      });

      if (config.auth.mode !== 'none' && (await detectSessionExpired(page, currentUrl))) {
        await emitLog('Auth', `Session expired or redirected to login at ${currentUrl}`, 'error');
        throw new Error(`Authenticated session expired or redirected to login while visiting ${currentUrl}`);
      }

      const title = await page.title();
      const rawIssues: RawIssue[] = [];
      let stateCount = 0;

      const scanCurrentState = async (stateLabel: string, runFullKeyboard = false) => {
        const stateHash = `${currentUrl}::${await getAxStructureHash(page)}`;
        if (visitedStateHashes.has(stateHash)) return;
        visitedStateHashes.add(stateHash);
        stateCount += 1;

        await emitLog('Tier 1 DOM', `[${stateLabel}] Running axe-core WCAG 2.2 checks`);
        const t1 = filterIssuesBySelectedCriteria(
          await runTier1DomChecks(page, stateLabel, includeBestPractices),
          selectedCriteria,
        );
        rawIssues.push(...t1);
        await emitLog('Tier 1 DOM', `[${stateLabel}] Found ${t1.length} DOM violation(s)`);

        if (runFullKeyboard) {
          await emitLog('Tier 2 Keyboard', `Walking Tab stops, checking Focus Visible (2.4.7), Focus Obscured (2.4.11), Reflow 400%, Text Spacing`);
          const t2 = await runTier2KeyboardAndFocusChecks(page, stateLabel, scanId, artifactsRoot);
          const t2Filtered = filterIssuesBySelectedCriteria(t2.issues, selectedCriteria);
          rawIssues.push(...t2Filtered);
          await emitLog(
            'Tier 2 Keyboard',
            `Recorded ${t2.tabStops.length} Tab stop(s), ${t2Filtered.length} keyboard/focus issue(s), reflow=${t2.reflowPassed ? 'PASS' : 'FAIL'}`,
          );

          await emitLog('Tier 2B Interactive', `Testing <select>, portaled comboboxes/menus, hover 1.4.13, and modal focus`);
          const t2b = await runTier2bInteractiveActions(page, safeMode, {
            includeBestPractices,
            onLog: (msg) => void emitLog('Tier 2B Interactive', msg, 'action'),
          });
          const t2bFiltered = filterIssuesBySelectedCriteria(t2b.issues, selectedCriteria);
          rawIssues.push(...t2bFiltered);
          await emitLog(
            'Tier 2B Interactive',
            `Tested ${t2b.interactiveActionsTested} interactive control(s), found ${t2bFiltered.length} issue(s)`,
          );

          await emitLog('Tier 3 Screen Reader', `Inspecting Chromium AXTree & ${config.screenReaderMode} announcements`);
          const t3 = await runTier3ScreenReaderChecks(page, stateLabel, config.screenReaderMode);
          const t3Filtered = filterIssuesBySelectedCriteria(t3.issues, selectedCriteria);
          rawIssues.push(...t3Filtered);
          await emitLog(
            'Tier 3 Screen Reader',
            `Captured ${t3.speechEvents.length} speech event(s), found ${t3Filtered.length} AT issue(s)`,
          );

          if (config.ai.provider !== 'none') {
            await emitLog('Tier 4 AI', `Running multimodal audit via ${config.ai.provider} (${resolveAiModelName(config.ai)}) with PII redaction`);
          }
          const t4 = await runTier4AiAudit(page, stateLabel, config.ai);
          const t4Filtered = filterIssuesBySelectedCriteria(t4.issues, selectedCriteria);
          rawIssues.push(...t4Filtered);
          if (config.ai.provider !== 'none') {
            await emitLog('Tier 4 AI', `AI audit returned ${t4Filtered.length} finding(s)`);
          }

          return { t2, t3 };
        }
        return undefined;
      };

      const initialResult = await scanCurrentState('Initial Load', true);

      // Stateful Interactive Exploration: tabs, accordions, dropdown buttons, modals
      const interactiveLocators = page.locator(
        'button:visible, [role="tab"]:visible, [aria-expanded="false"]:visible, summary:visible',
      );
      const count = await interactiveLocators.count();
      let statesExploredOnPage = 0;

      for (let i = 0; i < count && statesExploredOnPage < config.maxInteractiveStatesPerPage; i++) {
        try {
          const el = interactiveLocators.nth(i);
          if (!(await el.isVisible({ timeout: 500 }).catch(() => false))) continue;
          const label = (
            (await el.innerText({ timeout: 1500 }).catch(() => '')) ||
            (await el.getAttribute('aria-label', { timeout: 1500 }).catch(() => '')) ||
            ''
          ).trim();
          if (!label || isDestructiveLabel(label, safeMode)) continue;

          const beforeHash = await getAxStructureHash(page);
          await el.click({ timeout: 2000 }).catch(() => {});
          await page.waitForTimeout(220);
          const afterHash = await getAxStructureHash(page);

          if (afterHash !== beforeHash) {
            statesExploredOnPage += 1;
            await emitLog('State Explorer', `Activated "${label.slice(0, 40)}" -> DOM/AXTree mutated`, 'action');
            await scanCurrentState(`After activating "${label.slice(0, 40)}"`, false);
            await page.keyboard.press('Escape').catch(() => {});
            await page.waitForTimeout(150);
          }
        } catch {
          continue;
        }
      }

      // Capture annotated visual evidence PNGs for unique issue signatures on this page
      let screenshotsOnPage = 0;
      for (const issue of rawIssues) {
        if (screenshotsOnPage >= 20) break;
        const key = `${issue.ruleId}::${issue.selector}`;
        if (capturedIssueScreens.has(key)) continue;
        if (!issue.selector || issue.selector === 'body' || issue.selector === 'html') continue;

        const slug = `issue-${crypto.createHash('sha1').update(key).digest('hex').slice(0, 12)}`;
        const badge = `WCAG ${issue.wcagCriteria[0] || ''} · ${issue.title}`;
        const screenRel = await captureAnnotatedElementScreenshot(
          page,
          issue.selector,
          badge,
          scanId,
          artifactsRoot,
          slug,
        );
        if (screenRel) {
          issue.screenshotPath = screenRel;
          capturedIssueScreens.add(key);
          screenshotsOnPage += 1;
        }
      }
      await emitLog('Evidence', `Captured ${screenshotsOnPage} annotated issue screenshot(s) on ${currentUrl}`);

      // Multi-page discovery
      const links = await page.evaluate((baseOrigin) => {
        return Array.from(document.querySelectorAll('a[href]'))
          .map((a) => {
            try {
              const u = new URL((a as HTMLAnchorElement).href, window.location.href);
              return u.origin === baseOrigin && (u.protocol === 'http:' || u.protocol === 'https:') ? u.toString() : null;
            } catch {
              return null;
            }
          })
          .filter((x): x is string => Boolean(x));
      }, origin);

      for (const rawLink of links) {
        try {
          const norm = normalizeCrawlUrl(rawLink);
          const tpl = toRouteTemplate(norm);
          if (!discoveredMap.has(norm) && discoveredMap.size < 200) {
            discoveredMap.set(norm, {
              url: norm,
              template: tpl,
              status: visitedUrls.has(norm) || excludeSet.has(norm) ? 'scanned' : 'pending',
            });
          }
          if (!explicitMode) {
            const seenTplCount = visitedTemplateCounts.get(tpl) || 0;
            if (
              !visitedUrls.has(norm) &&
              !excludeSet.has(norm) &&
              !queue.includes(norm) &&
              (!dedupeByTemplate || seenTplCount < 1)
            ) {
              visitedTemplateCounts.set(tpl, seenTplCount + 1);
              queue.push(norm);
            }
          }
        } catch {
          // Ignore malformed URLs
        }
      }

      const pageClusters = clusterIssues(rawIssues);
      pageResults.push({
        url: currentUrl,
        title,
        pageScore: computeReadinessScore(pageClusters),
        stateCount: Math.max(1, stateCount),
        tabOrderOverlayPath: initialResult?.t2.tabOrderOverlayPath,
        tabStops: initialResult?.t2.tabStops || [],
        speechEvents: initialResult?.t3.speechEvents || [],
        reflowPassed: initialResult?.t2.reflowPassed ?? true,
        textSpacingPassed: initialResult?.t2.textSpacingPassed ?? true,
        rawIssues,
      });
    }

    await context.close();
  } finally {
    await browser.close();
  }

  const allRaw = pageResults.flatMap((p) => p.rawIssues);
  const clusteredIssues = clusterIssues(allRaw);
  const criterionBreakdown = buildCriterionBreakdown(clusteredIssues, selectedCriteria);
  const guidedChecklist = buildGuidedChecklist(pageResults, clusteredIssues, selectedCriteria);
  const score = computeReadinessScore(clusteredIssues);

  await emitLog(
    'Complete',
    `Audit finished: Score=${score}/100, Pages=${pageResults.length}, Clusters=${clusteredIssues.length} (${allRaw.length} raw)`,
  );

  return {
    scanId,
    targetUrl: config.targetUrl,
    roleLabel: config.auth.roleLabel,
    startedAt,
    completedAt: new Date().toISOString(),
    score,
    includeBestPractices,
    selectedWcagCriteria: selectedCriteria,
    aiProviderUsed: config.ai.provider,
    aiModelUsed: resolveAiModelName(config.ai),
    pagesScanned: pageResults.length,
    statesExplored: pageResults.reduce((acc, p) => acc + p.stateCount, 0),
    totalRawIssues: allRaw.length,
    clusteredIssues,
    criterionBreakdown,
    guidedChecklist,
    pageResults,
    discoveredPages: Array.from(discoveredMap.values()),
    logs,
  };
}

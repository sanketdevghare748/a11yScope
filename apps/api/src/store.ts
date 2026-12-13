import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { computeReadinessScore, mergeScanReports, runAccessibilityAudit } from '@a11yscope/scanner';
import type {
  GuidedChecklistItem,
  ScanProgressLogEntry,
  ScanReport,
  ScanRequestConfig,
} from '@a11yscope/shared';
import { redisConnection, scanQueue } from './queue.js';

const liveLogsMap = new Map<string, ScanProgressLogEntry[]>();

export function getMaxStoredScans(): number {
  const parsed = Number.parseInt(process.env.MAX_STORED_SCANS || '20', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 20;
}

export class ScanCapacityError extends Error {
  readonly code = 'SCAN_LIMIT_REACHED';
  readonly statusCode = 409;
  constructor(
    readonly currentCount: number,
    readonly maxScans: number,
  ) {
    super(`Scan limit reached (${currentCount}/${maxScans}). Delete older scans to free space before starting a new audit.`);
    this.name = 'ScanCapacityError';
  }
}

export interface AuthProfileInput {
  projectId?: string;
  targetUrl: string;
  name: string;
  roleLabel?: string;
  authMode: 'storage_state' | 'login_script';
  encryptedStorageState?: string;
  loginConfig?: Record<string, unknown>;
}

export interface AuthProfileRecord {
  id: string;
  name: string;
  roleLabel: string;
  authMode: string;
  expiresAt?: string | null;
  encryptedStorageState?: string | null;
  loginConfigJson?: unknown;
}

export interface ScanSummaryRecord {
  id: string;
  status: string;
  targetUrl: string;
  score: number | null;
  pagesScanned: number;
  statesExplored: number;
  totalRawIssues: number;
  startedAt: string | Date;
  completedAt?: string | Date | null;
  authProfile?: { name: string; roleLabel: string } | null;
}

export interface ScanDetailRecord extends ScanSummaryRecord {
  errorMessage?: string | null;
  configJson?: ScanRequestConfig | null;
  reportJson?: ScanReport | null;
  guidedChecklist?: GuidedChecklistItem[];
  logs?: ScanProgressLogEntry[];
}

export interface ScanStore {
  listAuthProfiles(): Promise<Array<Pick<AuthProfileRecord, 'id' | 'name' | 'roleLabel' | 'authMode' | 'expiresAt'>>>;
  createAuthProfile(input: AuthProfileInput): Promise<AuthProfileRecord>;
  getAuthProfile(id: string): Promise<AuthProfileRecord | null>;
  deleteAuthProfile(id: string): Promise<boolean>;
  listScans(): Promise<ScanSummaryRecord[]>;
  createAndEnqueueScan(
    targetUrl: string,
    config: ScanRequestConfig,
    authProfileId?: string,
  ): Promise<{ scanId: string; status: string }>;
  getScan(id: string): Promise<ScanDetailRecord | null>;
  deleteScan(id: string): Promise<boolean>;
  updateChecklist(
    scanId: string,
    criterionId: string,
    status: 'pending' | 'pass' | 'fail' | 'not_applicable',
    reviewerNotes?: string,
  ): Promise<GuidedChecklistItem | null>;
  updateIssueReview(
    scanId: string,
    clusterId: string,
    reviewStatus: 'open' | 'confirmed' | 'dismissed',
  ): Promise<{ score: number; reviewStatus: string } | null>;
  continueScan(
    scanId: string,
    options: { urls?: string[]; batchSize?: number },
  ): Promise<{ scanId: string; status: string; batchUrls: string[] } | null>;
}

function selectNextBatchUrls(
  report: ScanReport,
  explicitUrls?: string[],
  batchSize = 5,
): { nextBatch: string[]; alreadyScanned: string[] } {
  const alreadyScanned = report.pageResults.map((p) => p.url);
  const scannedSet = new Set(alreadyScanned);
  if (explicitUrls && explicitUrls.length > 0) {
    return {
      nextBatch: explicitUrls.filter((u) => !scannedSet.has(u)),
      alreadyScanned,
    };
  }
  const pending = (report.discoveredPages || []).filter(
    (d) => d.status === 'pending' && !scannedSet.has(d.url),
  );
  // Prioritize distinct route templates first so every batch covers unique page types
  const seenTemplates = new Set(report.discoveredPages?.filter((d) => d.status === 'scanned').map((d) => d.template) || []);
  const prioritized = [
    ...pending.filter((d) => !seenTemplates.has(d.template)),
    ...pending.filter((d) => seenTemplates.has(d.template)),
  ];
  const uniqueBatch: string[] = [];
  for (const item of prioritized) {
    if (!uniqueBatch.includes(item.url)) uniqueBatch.push(item.url);
    if (uniqueBatch.length >= batchSize) break;
  }
  return { nextBatch: uniqueBatch, alreadyScanned };
}

async function removeScanArtifacts(artifactsDir: string, scanId: string) {
  try {
    const target = path.resolve(artifactsDir, path.basename(scanId));
    if (target.startsWith(path.resolve(artifactsDir))) {
      await fs.rm(target, { recursive: true, force: true });
    }
  } catch {
    // Ignore cleanup errors
  }
}

/**
 * Production store backed by PostgreSQL (Prisma) + Redis (BullMQ).
 */
export class PrismaScanStore implements ScanStore {
  private prisma = new PrismaClient();
  private artifactsDir = process.env.ARTIFACTS_DIR || './artifacts';

  private async ensureDefaultProject(targetUrl: string) {
    let org = await this.prisma.organization.findFirst({ where: { slug: 'default-workspace' } });
    if (!org) {
      org = await this.prisma.organization.create({
        data: { name: 'Default Workspace', slug: 'default-workspace', plan: 'pro' },
      });
    }
    const hostname = new URL(targetUrl).hostname || 'local-target';
    let project = await this.prisma.project.findFirst({
      where: { organizationId: org.id, baseUrl: { contains: hostname } },
    });
    if (!project) {
      project = await this.prisma.project.create({
        data: { name: hostname, baseUrl: targetUrl, organizationId: org.id },
      });
    }
    return project;
  }

  async listAuthProfiles() {
    const rows = await this.prisma.authProfile.findMany({
      orderBy: { createdAt: 'desc' },
      select: { id: true, name: true, roleLabel: true, authMode: true, loginConfigJson: true },
    });
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      roleLabel: r.roleLabel,
      authMode: r.authMode,
      expiresAt: ((r.loginConfigJson as Record<string, unknown> | null)?.expiresAt as string | undefined) || null,
    }));
  }

  async createAuthProfile(input: AuthProfileInput): Promise<AuthProfileRecord> {
    const project = input.projectId
      ? await this.prisma.project.findUniqueOrThrow({ where: { id: input.projectId } })
      : await this.ensureDefaultProject(input.targetUrl);

    return this.prisma.authProfile.create({
      data: {
        name: input.name,
        roleLabel: input.roleLabel || 'Authenticated User',
        authMode: input.authMode,
        encryptedStorageState: input.encryptedStorageState,
        loginConfigJson: (input.loginConfig as object) || undefined,
        projectId: project.id,
      },
    });
  }

  async getAuthProfile(id: string): Promise<AuthProfileRecord | null> {
    return this.prisma.authProfile.findUnique({ where: { id } });
  }

  async deleteAuthProfile(id: string): Promise<boolean> {
    await this.prisma.authProfile.delete({ where: { id } });
    return true;
  }

  async listScans(): Promise<ScanSummaryRecord[]> {
    return this.prisma.scanRun.findMany({
      orderBy: { startedAt: 'desc' },
      take: Math.max(50, getMaxStoredScans()),
      select: {
        id: true,
        status: true,
        targetUrl: true,
        score: true,
        pagesScanned: true,
        statesExplored: true,
        totalRawIssues: true,
        startedAt: true,
        completedAt: true,
        authProfile: { select: { name: true, roleLabel: true } },
      },
    });
  }

  async createAndEnqueueScan(targetUrl: string, config: ScanRequestConfig, authProfileId?: string) {
    const maxScans = getMaxStoredScans();
    const currentCount = await this.prisma.scanRun.count();
    if (currentCount >= maxScans) {
      throw new ScanCapacityError(currentCount, maxScans);
    }

    const project = await this.ensureDefaultProject(targetUrl);
    const scanRun = await this.prisma.scanRun.create({
      data: {
        status: 'queued',
        targetUrl,
        projectId: project.id,
        authProfileId,
        configJson: config as unknown as object,
      },
    });
    await scanQueue.add('run-scan', { scanRunId: scanRun.id, config });
    return { scanId: scanRun.id, status: scanRun.status };
  }

  async getScan(id: string): Promise<ScanDetailRecord | null> {
    const scan = await this.prisma.scanRun.findUnique({
      where: { id },
      include: {
        guidedChecklist: { orderBy: { criterionId: 'asc' } },
        authProfile: { select: { name: true, roleLabel: true } },
      },
    });
    if (!scan) return null;

    const reportJson = scan.reportJson as unknown as ScanReport | null;
    const syncedChecklist: GuidedChecklistItem[] = scan.guidedChecklist.map((entry) => ({
      criterionId: entry.criterionId,
      name: entry.name,
      level: entry.level as 'A' | 'AA',
      prompt: entry.prompt,
      autoCollectedEvidence: entry.autoCollectedEvidence,
      status: entry.status as GuidedChecklistItem['status'],
      reviewerNotes: entry.reviewerNotes || undefined,
    }));

    if (reportJson && syncedChecklist.length > 0) {
      reportJson.guidedChecklist = syncedChecklist;
    }

    let logs = reportJson?.logs || [];
    if (scan.status === 'queued' || scan.status === 'running' || logs.length === 0) {
      try {
        const rawLogs = await redisConnection.lrange(`scan:logs:${id}`, 0, -1);
        if (rawLogs.length > 0) {
          logs = rawLogs.map((item) => JSON.parse(item) as ScanProgressLogEntry);
        }
      } catch {
        // Ignore Redis log read fallback errors
      }
    }

    return {
      ...scan,
      configJson: scan.configJson as unknown as ScanRequestConfig | null,
      reportJson,
      guidedChecklist: syncedChecklist,
      logs,
    };
  }

  async deleteScan(id: string): Promise<boolean> {
    try {
      await this.prisma.scanRun.delete({ where: { id } });
    } catch {
      return false;
    }
    await removeScanArtifacts(this.artifactsDir, id);
    await redisConnection.del(`scan:logs:${id}`).catch(() => {});
    return true;
  }

  async updateChecklist(
    scanId: string,
    criterionId: string,
    status: 'pending' | 'pass' | 'fail' | 'not_applicable',
    reviewerNotes?: string,
  ): Promise<GuidedChecklistItem | null> {
    const updated = await this.prisma.guidedChecklistEntry.update({
      where: { scanRunId_criterionId: { scanRunId: scanId, criterionId } },
      data: { status, reviewerNotes },
    });
    return {
      criterionId: updated.criterionId,
      name: updated.name,
      level: updated.level as 'A' | 'AA',
      prompt: updated.prompt,
      autoCollectedEvidence: updated.autoCollectedEvidence,
      status: updated.status as GuidedChecklistItem['status'],
      reviewerNotes: updated.reviewerNotes || undefined,
    };
  }

  async updateIssueReview(
    scanId: string,
    clusterId: string,
    reviewStatus: 'open' | 'confirmed' | 'dismissed',
  ) {
    const scan = await this.prisma.scanRun.findUnique({ where: { id: scanId } });
    if (!scan || !scan.reportJson) return null;
    const report = scan.reportJson as unknown as ScanReport;
    const cluster = report.clusteredIssues.find((c) => c.clusterId === clusterId);
    if (!cluster) return null;
    cluster.reviewStatus = reviewStatus;
    const active = report.clusteredIssues.filter((c) => c.reviewStatus !== 'dismissed');
    report.score = computeReadinessScore(active);
    await this.prisma.scanRun.update({
      where: { id: scanId },
      data: { score: report.score, reportJson: report as unknown as object },
    });
    return { score: report.score, reviewStatus };
  }

  async continueScan(scanId: string, options: { urls?: string[]; batchSize?: number }) {
    const scan = await this.prisma.scanRun.findUnique({ where: { id: scanId } });
    if (!scan || !scan.reportJson) return null;
    const existingReport = scan.reportJson as unknown as ScanReport;
    const baseConfig = scan.configJson as unknown as ScanRequestConfig;
    const { nextBatch, alreadyScanned } = selectNextBatchUrls(
      existingReport,
      options.urls,
      options.batchSize ?? 5,
    );
    if (nextBatch.length === 0) {
      return { scanId, status: 'completed', batchUrls: [] };
    }

    await this.prisma.scanRun.update({ where: { id: scanId }, data: { status: 'running' } });
    await scanQueue.add('continue-scan', {
      scanRunId: scanId,
      config: { ...baseConfig, explicitUrls: nextBatch, excludeUrls: alreadyScanned },
      mergeIntoExisting: true,
    });

    return { scanId, status: 'running', batchUrls: nextBatch };
  }
}

/**
 * Local standalone store (no Docker/Postgres/Redis required) for instant local development.
 */
export class LocalJsonScanStore implements ScanStore {
  private dbFile: string;
  private artifactsDir: string;

  constructor(artifactsDir = './artifacts') {
    this.artifactsDir = artifactsDir;
    this.dbFile = path.join(artifactsDir, 'local-db.json');
  }

  private async readDb(): Promise<{
    authProfiles: AuthProfileRecord[];
    scans: ScanDetailRecord[];
  }> {
    try {
      const raw = await fs.readFile(this.dbFile, 'utf8');
      return JSON.parse(raw);
    } catch {
      return { authProfiles: [], scans: [] };
    }
  }

  private async writeDb(data: { authProfiles: AuthProfileRecord[]; scans: ScanDetailRecord[] }) {
    await fs.mkdir(path.dirname(this.dbFile), { recursive: true });
    await fs.writeFile(this.dbFile, JSON.stringify(data, null, 2), 'utf8');
  }

  async listAuthProfiles() {
    const db = await this.readDb();
    return db.authProfiles.map(({ id, name, roleLabel, authMode, loginConfigJson }) => ({
      id,
      name,
      roleLabel,
      authMode,
      expiresAt: ((loginConfigJson as Record<string, unknown> | undefined)?.expiresAt as string | undefined) || null,
    }));
  }

  async createAuthProfile(input: AuthProfileInput): Promise<AuthProfileRecord> {
    const db = await this.readDb();
    const record: AuthProfileRecord = {
      id: `auth_${crypto.randomBytes(6).toString('hex')}`,
      name: input.name,
      roleLabel: input.roleLabel || 'Authenticated User',
      authMode: input.authMode,
      encryptedStorageState: input.encryptedStorageState,
      loginConfigJson: input.loginConfig,
    };
    db.authProfiles.push(record);
    await this.writeDb(db);
    return record;
  }

  async getAuthProfile(id: string): Promise<AuthProfileRecord | null> {
    const db = await this.readDb();
    return db.authProfiles.find((p) => p.id === id) || null;
  }

  async deleteAuthProfile(id: string): Promise<boolean> {
    const db = await this.readDb();
    const before = db.authProfiles.length;
    db.authProfiles = db.authProfiles.filter((p) => p.id !== id);
    if (db.authProfiles.length === before) return false;
    await this.writeDb(db);
    return true;
  }

  async listScans(): Promise<ScanSummaryRecord[]> {
    const db = await this.readDb();
    return db.scans
      .slice()
      .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)))
      .slice(0, Math.max(50, getMaxStoredScans()))
      .map(({ reportJson: _r, guidedChecklist: _g, ...summary }) => summary);
  }

  async createAndEnqueueScan(targetUrl: string, config: ScanRequestConfig) {
    const db = await this.readDb();
    const maxScans = getMaxStoredScans();
    if (db.scans.length >= maxScans) {
      throw new ScanCapacityError(db.scans.length, maxScans);
    }

    const scanId = `scan_${crypto.randomBytes(6).toString('hex')}`;
    const record: ScanDetailRecord = {
      id: scanId,
      status: 'queued',
      targetUrl,
      score: null,
      pagesScanned: 0,
      statesExplored: 0,
      totalRawIssues: 0,
      startedAt: new Date().toISOString(),
      configJson: config,
      reportJson: null,
    };
    db.scans.push(record);
    await this.writeDb(db);
    liveLogsMap.set(scanId, [
      {
        timestamp: new Date().toISOString(),
        level: 'info',
        phase: 'Queue',
        message: `Queued scan ${scanId} for ${targetUrl}`,
      },
    ]);

    void (async () => {
      try {
        const current = await this.readDb();
        const item = current.scans.find((s) => s.id === scanId);
        if (item) {
          item.status = 'running';
          await this.writeDb(current);
        }

        const report = await runAccessibilityAudit(scanId, config, this.artifactsDir, {
          onLog: (entry) => {
            const list = liveLogsMap.get(scanId) || [];
            list.push(entry);
            liveLogsMap.set(scanId, list);
          },
        });
        const after = await this.readDb();
        const target = after.scans.find((s) => s.id === scanId);
        if (target) {
          target.status = 'completed';
          target.score = report.score;
          target.pagesScanned = report.pagesScanned;
          target.statesExplored = report.statesExplored;
          target.totalRawIssues = report.totalRawIssues;
          target.completedAt = report.completedAt;
          target.reportJson = report;
          target.guidedChecklist = report.guidedChecklist;
          target.logs = report.logs;
          await this.writeDb(after);
        }
      } catch (err) {
        const list = liveLogsMap.get(scanId) || [];
        list.push({
          timestamp: new Date().toISOString(),
          level: 'error',
          phase: 'Error',
          message: (err as Error).message,
        });
        liveLogsMap.set(scanId, list);

        const after = await this.readDb();
        const target = after.scans.find((s) => s.id === scanId);
        if (target) {
          target.status = 'failed';
          target.errorMessage = (err as Error).message;
          target.completedAt = new Date().toISOString();
          target.logs = list;
          await this.writeDb(after);
        }
      } finally {
        liveLogsMap.delete(scanId);
      }
    })();

    return { scanId, status: 'queued' };
  }

  async getScan(id: string): Promise<ScanDetailRecord | null> {
    const db = await this.readDb();
    const scan = db.scans.find((s) => s.id === id) || null;
    if (!scan) return null;
    const live = liveLogsMap.get(id);
    if (live && (!scan.logs || live.length >= scan.logs.length)) {
      scan.logs = live;
    }
    return scan;
  }

  async deleteScan(id: string): Promise<boolean> {
    const db = await this.readDb();
    const before = db.scans.length;
    db.scans = db.scans.filter((s) => s.id !== id);
    if (db.scans.length === before) return false;
    await this.writeDb(db);
    liveLogsMap.delete(id);
    await removeScanArtifacts(this.artifactsDir, id);
    return true;
  }

  async updateChecklist(
    scanId: string,
    criterionId: string,
    status: 'pending' | 'pass' | 'fail' | 'not_applicable',
    reviewerNotes?: string,
  ): Promise<GuidedChecklistItem | null> {
    const db = await this.readDb();
    const scan = db.scans.find((s) => s.id === scanId);
    if (!scan) return null;

    const entryReport = scan.reportJson?.guidedChecklist.find((c) => c.criterionId === criterionId);
    const entryTop = scan.guidedChecklist?.find((c) => c.criterionId === criterionId);
    const target = entryReport || entryTop;
    if (!target) return null;

    if (entryReport) {
      entryReport.status = status;
      if (reviewerNotes !== undefined) entryReport.reviewerNotes = reviewerNotes;
    }
    if (entryTop) {
      entryTop.status = status;
      if (reviewerNotes !== undefined) entryTop.reviewerNotes = reviewerNotes;
    }

    await this.writeDb(db);
    return { ...target, status, reviewerNotes: reviewerNotes ?? target.reviewerNotes };
  }

  async updateIssueReview(
    scanId: string,
    clusterId: string,
    reviewStatus: 'open' | 'confirmed' | 'dismissed',
  ) {
    const db = await this.readDb();
    const scan = db.scans.find((s) => s.id === scanId);
    if (!scan || !scan.reportJson) return null;
    const cluster = scan.reportJson.clusteredIssues.find((c) => c.clusterId === clusterId);
    if (!cluster) return null;
    cluster.reviewStatus = reviewStatus;
    const active = scan.reportJson.clusteredIssues.filter((c) => c.reviewStatus !== 'dismissed');
    const newScore = computeReadinessScore(active);
    scan.reportJson.score = newScore;
    scan.score = newScore;
    await this.writeDb(db);
    return { score: newScore, reviewStatus };
  }

  async continueScan(scanId: string, options: { urls?: string[]; batchSize?: number }) {
    const db = await this.readDb();
    const scan = db.scans.find((s) => s.id === scanId);
    if (!scan || !scan.reportJson) return null;

    const existingReport = scan.reportJson;
    const baseConfig: ScanRequestConfig = scan.configJson || {
      targetUrl: scan.targetUrl,
      maxPages: 5,
      maxInteractiveStatesPerPage: 8,
      includeSubdomains: false,
      includeBestPractices: existingReport.includeBestPractices,
      selectedWcagCriteria: existingReport.selectedWcagCriteria,
      auth: { mode: 'none' },
      safeMode: { enabled: true, blockHttpMethods: ['DELETE', 'PATCH', 'PUT'], blockedUrlPatterns: [], blockedButtonKeywords: [] },
      screenReaderMode: 'virtual_sr',
      ai: { provider: existingReport.aiProviderUsed || 'none', redactPii: true },
      viewports: [{ name: 'desktop', width: 1440, height: 900 }],
    };

    const { nextBatch, alreadyScanned } = selectNextBatchUrls(
      existingReport,
      options.urls,
      options.batchSize ?? 5,
    );
    if (nextBatch.length === 0) {
      return { scanId, status: 'completed', batchUrls: [] };
    }

    scan.status = 'running';
    await this.writeDb(db);

    const existingLogs = liveLogsMap.get(scanId) || existingReport.logs || [];
    liveLogsMap.set(scanId, [
      ...existingLogs,
      {
        timestamp: new Date().toISOString(),
        level: 'info',
        phase: 'Batch Continuation',
        message: `Scanning ${nextBatch.length} additional page(s) and merging into report...`,
      },
    ]);

    void (async () => {
      try {
        const addition = await runAccessibilityAudit(
          scanId,
          { ...baseConfig, explicitUrls: nextBatch, excludeUrls: alreadyScanned },
          this.artifactsDir,
          {
            onLog: (entry) => {
              const list = liveLogsMap.get(scanId) || [];
              list.push(entry);
              liveLogsMap.set(scanId, list);
            },
          },
        );
        const merged = mergeScanReports(existingReport, addition);
        const after = await this.readDb();
        const target = after.scans.find((s) => s.id === scanId);
        if (target) {
          target.status = 'completed';
          target.score = merged.score;
          target.pagesScanned = merged.pagesScanned;
          target.statesExplored = merged.statesExplored;
          target.totalRawIssues = merged.totalRawIssues;
          target.completedAt = merged.completedAt;
          target.reportJson = merged;
          target.guidedChecklist = merged.guidedChecklist;
          target.logs = merged.logs;
          await this.writeDb(after);
        }
      } catch (err) {
        const list = liveLogsMap.get(scanId) || [];
        list.push({
          timestamp: new Date().toISOString(),
          level: 'error',
          phase: 'Batch Error',
          message: (err as Error).message,
        });
        liveLogsMap.set(scanId, list);

        const after = await this.readDb();
        const target = after.scans.find((s) => s.id === scanId);
        if (target) {
          target.status = 'completed'; // Preserve existing completed report even if continuation batch errored
          target.errorMessage = `Batch continuation failed: ${(err as Error).message}`;
          target.logs = list;
          await this.writeDb(after);
        }
      } finally {
        liveLogsMap.delete(scanId);
      }
    })();

    return { scanId, status: 'running', batchUrls: nextBatch };
  }
}

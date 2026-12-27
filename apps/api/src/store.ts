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
import { CLOSING_GRACE_MS, computeExpiryDate, getSessionTtlMs } from './session.js';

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
  sessionId?: string;
  sessionExpiresAt?: string | null;
  name: string;
  roleLabel: string;
  authMode: string;
  expiresAt?: string | null;
  encryptedStorageState?: string | null;
  loginConfigJson?: unknown;
}

export interface ScanSummaryRecord {
  id: string;
  sessionId?: string;
  sessionExpiresAt?: string | null;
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
  listAuthProfiles(sessionId: string): Promise<Array<Pick<AuthProfileRecord, 'id' | 'name' | 'roleLabel' | 'authMode' | 'expiresAt'>>>;
  createAuthProfile(sessionId: string, input: AuthProfileInput): Promise<AuthProfileRecord>;
  getAuthProfile(id: string, sessionId: string): Promise<AuthProfileRecord | null>;
  deleteAuthProfile(id: string, sessionId: string): Promise<boolean>;
  listScans(sessionId: string): Promise<ScanSummaryRecord[]>;
  createAndEnqueueScan(
    sessionId: string,
    targetUrl: string,
    config: ScanRequestConfig,
    authProfileId?: string,
  ): Promise<{ scanId: string; status: string }>;
  getScan(id: string, sessionId: string): Promise<ScanDetailRecord | null>;
  scanBelongsToSession(id: string, sessionId: string): Promise<boolean>;
  deleteScan(id: string, sessionId: string): Promise<boolean>;
  updateChecklist(
    scanId: string,
    sessionId: string,
    criterionId: string,
    status: 'pending' | 'pass' | 'fail' | 'not_applicable',
    reviewerNotes?: string,
  ): Promise<GuidedChecklistItem | null>;
  updateIssueReview(
    scanId: string,
    sessionId: string,
    clusterId: string,
    reviewStatus: 'open' | 'confirmed' | 'dismissed',
  ): Promise<{ score: number; reviewStatus: string } | null>;
  continueScan(
    scanId: string,
    sessionId: string,
    options: { urls?: string[]; batchSize?: number },
  ): Promise<{ scanId: string; status: string; batchUrls: string[] } | null>;
  touchSession(sessionId: string, ttlMs?: number): Promise<void>;
  markSessionClosing(sessionId: string, graceMs?: number): Promise<void>;
  purgeSession(sessionId: string): Promise<{ deletedScans: number; deletedProfiles: number }>;
  purgeExpiredSessions(): Promise<{ deletedScans: number; deletedProfiles: number }>;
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

  async listAuthProfiles(sessionId: string) {
    const now = new Date();
    const rows = await this.prisma.authProfile.findMany({
      where: {
        sessionId,
        sessionExpiresAt: { gt: now },
      },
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

  async createAuthProfile(sessionId: string, input: AuthProfileInput): Promise<AuthProfileRecord> {
    const project = input.projectId
      ? await this.prisma.project.findUniqueOrThrow({ where: { id: input.projectId } })
      : await this.ensureDefaultProject(input.targetUrl);

    const created = await this.prisma.authProfile.create({
      data: {
        sessionId,
        sessionExpiresAt: computeExpiryDate(),
        name: input.name,
        roleLabel: input.roleLabel || 'Authenticated User',
        authMode: input.authMode,
        encryptedStorageState: input.encryptedStorageState,
        loginConfigJson: (input.loginConfig as object) || undefined,
        projectId: project.id,
      },
    });
    return {
      ...created,
      sessionExpiresAt: created.sessionExpiresAt?.toISOString() || null,
    };
  }

  async getAuthProfile(id: string, sessionId: string): Promise<AuthProfileRecord | null> {
    const now = new Date();
    const found = await this.prisma.authProfile.findFirst({
      where: { id, sessionId, sessionExpiresAt: { gt: now } },
    });
    if (!found) return null;
    return {
      ...found,
      sessionExpiresAt: found.sessionExpiresAt?.toISOString() || null,
    };
  }

  async deleteAuthProfile(id: string, sessionId: string): Promise<boolean> {
    const res = await this.prisma.authProfile.deleteMany({
      where: { id, sessionId },
    });
    return res.count > 0;
  }

  async listScans(sessionId: string): Promise<ScanSummaryRecord[]> {
    const now = new Date();
    return this.prisma.scanRun.findMany({
      where: {
        sessionId,
        sessionExpiresAt: { gt: now },
      },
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

  async createAndEnqueueScan(
    sessionId: string,
    targetUrl: string,
    config: ScanRequestConfig,
    authProfileId?: string,
  ) {
    await this.purgeExpiredSessions();
    const now = new Date();
    const maxScans = getMaxStoredScans();
    const sessionCount = await this.prisma.scanRun.count({
      where: { sessionId, sessionExpiresAt: { gt: now } },
    });
    if (sessionCount >= maxScans) {
      throw new ScanCapacityError(sessionCount, maxScans);
    }

    const totalActiveCount = await this.prisma.scanRun.count();
    const globalLimit = Math.max(maxScans * 5, 100);
    if (totalActiveCount >= globalLimit) {
      throw new ScanCapacityError(totalActiveCount, globalLimit);
    }

    const project = await this.ensureDefaultProject(targetUrl);
    const scanRun = await this.prisma.scanRun.create({
      data: {
        sessionId,
        sessionExpiresAt: computeExpiryDate(),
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

  async getScan(id: string, sessionId: string): Promise<ScanDetailRecord | null> {
    const now = new Date();
    const scan = await this.prisma.scanRun.findFirst({
      where: { id, sessionId, sessionExpiresAt: { gt: now } },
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
      sessionExpiresAt: scan.sessionExpiresAt?.toISOString() || null,
      configJson: scan.configJson as unknown as ScanRequestConfig | null,
      reportJson,
      guidedChecklist: syncedChecklist,
      logs,
    };
  }

  async scanBelongsToSession(id: string, sessionId: string): Promise<boolean> {
    const now = new Date();
    const match = await this.prisma.scanRun.findFirst({
      where: { id, sessionId, sessionExpiresAt: { gt: now } },
      select: { id: true },
    });
    return Boolean(match);
  }

  async deleteScan(id: string, sessionId: string): Promise<boolean> {
    const res = await this.prisma.scanRun.deleteMany({ where: { id, sessionId } });
    if (res.count === 0) return false;
    await removeScanArtifacts(this.artifactsDir, id);
    await redisConnection.del(`scan:logs:${id}`).catch(() => {});
    return true;
  }

  async updateChecklist(
    scanId: string,
    sessionId: string,
    criterionId: string,
    status: 'pending' | 'pass' | 'fail' | 'not_applicable',
    reviewerNotes?: string,
  ): Promise<GuidedChecklistItem | null> {
    const owned = await this.scanBelongsToSession(scanId, sessionId);
    if (!owned) return null;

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
    sessionId: string,
    clusterId: string,
    reviewStatus: 'open' | 'confirmed' | 'dismissed',
  ) {
    const now = new Date();
    const scan = await this.prisma.scanRun.findFirst({
      where: { id: scanId, sessionId, sessionExpiresAt: { gt: now } },
    });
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

  async continueScan(scanId: string, sessionId: string, options: { urls?: string[]; batchSize?: number }) {
    const now = new Date();
    const scan = await this.prisma.scanRun.findFirst({
      where: { id: scanId, sessionId, sessionExpiresAt: { gt: now } },
    });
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

    await this.prisma.scanRun.update({
      where: { id: scanId },
      data: { status: 'running', sessionExpiresAt: computeExpiryDate() },
    });
    await scanQueue.add('continue-scan', {
      scanRunId: scanId,
      config: { ...baseConfig, explicitUrls: nextBatch, excludeUrls: alreadyScanned },
      mergeIntoExisting: true,
    });

    return { scanId, status: 'running', batchUrls: nextBatch };
  }

  async touchSession(sessionId: string, ttlMs = getSessionTtlMs()): Promise<void> {
    const nextExpiry = computeExpiryDate(ttlMs);
    await Promise.all([
      this.prisma.scanRun.updateMany({
        where: { sessionId },
        data: { sessionExpiresAt: nextExpiry },
      }),
      this.prisma.authProfile.updateMany({
        where: { sessionId },
        data: { sessionExpiresAt: nextExpiry },
      }),
    ]);
  }

  async markSessionClosing(sessionId: string, graceMs = CLOSING_GRACE_MS): Promise<void> {
    const cutoff = computeExpiryDate(graceMs);
    await Promise.all([
      this.prisma.scanRun.updateMany({
        where: { sessionId, OR: [{ sessionExpiresAt: null }, { sessionExpiresAt: { gt: cutoff } }] },
        data: { sessionExpiresAt: cutoff },
      }),
      this.prisma.authProfile.updateMany({
        where: { sessionId, OR: [{ sessionExpiresAt: null }, { sessionExpiresAt: { gt: cutoff } }] },
        data: { sessionExpiresAt: cutoff },
      }),
    ]);
  }

  async purgeSession(sessionId: string): Promise<{ deletedScans: number; deletedProfiles: number }> {
    const scans = await this.prisma.scanRun.findMany({
      where: { sessionId },
      select: { id: true },
    });
    const scanIds = scans.map((s) => s.id);
    const [deletedScansRes, deletedProfilesRes] = await Promise.all([
      this.prisma.scanRun.deleteMany({ where: { sessionId } }),
      this.prisma.authProfile.deleteMany({ where: { sessionId } }),
    ]);
    await Promise.all(
      scanIds.map(async (id) => {
        await removeScanArtifacts(this.artifactsDir, id);
        await redisConnection.del(`scan:logs:${id}`).catch(() => {});
      }),
    );
    return {
      deletedScans: deletedScansRes.count,
      deletedProfiles: deletedProfilesRes.count,
    };
  }

  async purgeExpiredSessions(): Promise<{ deletedScans: number; deletedProfiles: number }> {
    const now = new Date();
    const expiredScans = await this.prisma.scanRun.findMany({
      where: {
        OR: [{ sessionExpiresAt: { lte: now } }, { sessionExpiresAt: null }],
      },
      select: { id: true },
    });
    const expiredIds = expiredScans.map((s) => s.id);

    const [deletedScansRes, deletedProfilesRes] = await Promise.all([
      expiredIds.length > 0
        ? this.prisma.scanRun.deleteMany({ where: { id: { in: expiredIds } } })
        : Promise.resolve({ count: 0 }),
      this.prisma.authProfile.deleteMany({
        where: {
          OR: [{ sessionExpiresAt: { lte: now } }, { sessionExpiresAt: null }],
        },
      }),
    ]);

    await Promise.all(
      expiredIds.map(async (id) => {
        await removeScanArtifacts(this.artifactsDir, id);
        await redisConnection.del(`scan:logs:${id}`).catch(() => {});
      }),
    );

    return {
      deletedScans: deletedScansRes.count,
      deletedProfiles: deletedProfilesRes.count,
    };
  }
}

function isLocalRecordActive(sessionExpiresAt?: string | null): boolean {
  if (!sessionExpiresAt) return false;
  return new Date(sessionExpiresAt).getTime() > Date.now();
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

  async listAuthProfiles(sessionId: string) {
    const db = await this.readDb();
    return db.authProfiles
      .filter((p) => p.sessionId === sessionId && isLocalRecordActive(p.sessionExpiresAt))
      .map(({ id, name, roleLabel, authMode, loginConfigJson }) => ({
        id,
        name,
        roleLabel,
        authMode,
        expiresAt: ((loginConfigJson as Record<string, unknown> | undefined)?.expiresAt as string | undefined) || null,
      }));
  }

  async createAuthProfile(sessionId: string, input: AuthProfileInput): Promise<AuthProfileRecord> {
    const db = await this.readDb();
    const record: AuthProfileRecord = {
      id: `auth_${crypto.randomBytes(6).toString('hex')}`,
      sessionId,
      sessionExpiresAt: computeExpiryDate().toISOString(),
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

  async getAuthProfile(id: string, sessionId: string): Promise<AuthProfileRecord | null> {
    const db = await this.readDb();
    return (
      db.authProfiles.find(
        (p) => p.id === id && p.sessionId === sessionId && isLocalRecordActive(p.sessionExpiresAt),
      ) || null
    );
  }

  async deleteAuthProfile(id: string, sessionId: string): Promise<boolean> {
    const db = await this.readDb();
    const before = db.authProfiles.length;
    db.authProfiles = db.authProfiles.filter((p) => !(p.id === id && p.sessionId === sessionId));
    if (db.authProfiles.length === before) return false;
    await this.writeDb(db);
    return true;
  }

  async listScans(sessionId: string): Promise<ScanSummaryRecord[]> {
    const db = await this.readDb();
    return db.scans
      .filter((s) => s.sessionId === sessionId && isLocalRecordActive(s.sessionExpiresAt))
      .slice()
      .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)))
      .slice(0, Math.max(50, getMaxStoredScans()))
      .map(({ reportJson: _r, guidedChecklist: _g, ...summary }) => summary);
  }

  async createAndEnqueueScan(sessionId: string, targetUrl: string, config: ScanRequestConfig) {
    await this.purgeExpiredSessions();
    const db = await this.readDb();
    const maxScans = getMaxStoredScans();
    const sessionCount = db.scans.filter(
      (s) => s.sessionId === sessionId && isLocalRecordActive(s.sessionExpiresAt),
    ).length;
    if (sessionCount >= maxScans) {
      throw new ScanCapacityError(sessionCount, maxScans);
    }

    const globalLimit = Math.max(maxScans * 5, 100);
    if (db.scans.length >= globalLimit) {
      throw new ScanCapacityError(db.scans.length, globalLimit);
    }

    const scanId = `scan_${crypto.randomBytes(6).toString('hex')}`;
    const record: ScanDetailRecord = {
      id: scanId,
      sessionId,
      sessionExpiresAt: computeExpiryDate().toISOString(),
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

  async getScan(id: string, sessionId: string): Promise<ScanDetailRecord | null> {
    const db = await this.readDb();
    const scan =
      db.scans.find((s) => s.id === id && s.sessionId === sessionId && isLocalRecordActive(s.sessionExpiresAt)) ||
      null;
    if (!scan) return null;
    const live = liveLogsMap.get(id);
    if (live && (!scan.logs || live.length >= scan.logs.length)) {
      scan.logs = live;
    }
    return scan;
  }

  async scanBelongsToSession(id: string, sessionId: string): Promise<boolean> {
    const db = await this.readDb();
    return db.scans.some(
      (s) => s.id === id && s.sessionId === sessionId && isLocalRecordActive(s.sessionExpiresAt),
    );
  }

  async deleteScan(id: string, sessionId: string): Promise<boolean> {
    const db = await this.readDb();
    const before = db.scans.length;
    db.scans = db.scans.filter((s) => !(s.id === id && s.sessionId === sessionId));
    if (db.scans.length === before) return false;
    await this.writeDb(db);
    liveLogsMap.delete(id);
    await removeScanArtifacts(this.artifactsDir, id);
    return true;
  }

  async updateChecklist(
    scanId: string,
    sessionId: string,
    criterionId: string,
    status: 'pending' | 'pass' | 'fail' | 'not_applicable',
    reviewerNotes?: string,
  ): Promise<GuidedChecklistItem | null> {
    const db = await this.readDb();
    const scan = db.scans.find(
      (s) => s.id === scanId && s.sessionId === sessionId && isLocalRecordActive(s.sessionExpiresAt),
    );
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
    sessionId: string,
    clusterId: string,
    reviewStatus: 'open' | 'confirmed' | 'dismissed',
  ) {
    const db = await this.readDb();
    const scan = db.scans.find(
      (s) => s.id === scanId && s.sessionId === sessionId && isLocalRecordActive(s.sessionExpiresAt),
    );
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

  async continueScan(scanId: string, sessionId: string, options: { urls?: string[]; batchSize?: number }) {
    const db = await this.readDb();
    const scan = db.scans.find(
      (s) => s.id === scanId && s.sessionId === sessionId && isLocalRecordActive(s.sessionExpiresAt),
    );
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
    scan.sessionExpiresAt = computeExpiryDate().toISOString();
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

  async touchSession(sessionId: string, ttlMs = getSessionTtlMs()): Promise<void> {
    const db = await this.readDb();
    const nextIso = computeExpiryDate(ttlMs).toISOString();
    let changed = false;
    for (const s of db.scans) {
      if (s.sessionId === sessionId) {
        s.sessionExpiresAt = nextIso;
        changed = true;
      }
    }
    for (const p of db.authProfiles) {
      if (p.sessionId === sessionId) {
        p.sessionExpiresAt = nextIso;
        changed = true;
      }
    }
    if (changed) await this.writeDb(db);
  }

  async markSessionClosing(sessionId: string, graceMs = CLOSING_GRACE_MS): Promise<void> {
    const db = await this.readDb();
    const cutoffMs = Date.now() + graceMs;
    const cutoffIso = new Date(cutoffMs).toISOString();
    let changed = false;
    for (const s of db.scans) {
      if (s.sessionId === sessionId) {
        const curMs = s.sessionExpiresAt ? new Date(s.sessionExpiresAt).getTime() : Infinity;
        if (curMs > cutoffMs) {
          s.sessionExpiresAt = cutoffIso;
          changed = true;
        }
      }
    }
    for (const p of db.authProfiles) {
      if (p.sessionId === sessionId) {
        const curMs = p.sessionExpiresAt ? new Date(p.sessionExpiresAt).getTime() : Infinity;
        if (curMs > cutoffMs) {
          p.sessionExpiresAt = cutoffIso;
          changed = true;
        }
      }
    }
    if (changed) await this.writeDb(db);
  }

  async purgeSession(sessionId: string): Promise<{ deletedScans: number; deletedProfiles: number }> {
    const db = await this.readDb();
    const scanIds = db.scans.filter((s) => s.sessionId === sessionId).map((s) => s.id);
    const beforeScans = db.scans.length;
    const beforeProfiles = db.authProfiles.length;
    db.scans = db.scans.filter((s) => s.sessionId !== sessionId);
    db.authProfiles = db.authProfiles.filter((p) => p.sessionId !== sessionId);
    const deletedScans = beforeScans - db.scans.length;
    const deletedProfiles = beforeProfiles - db.authProfiles.length;
    if (deletedScans > 0 || deletedProfiles > 0) {
      await this.writeDb(db);
    }
    await Promise.all(
      scanIds.map(async (id) => {
        liveLogsMap.delete(id);
        await removeScanArtifacts(this.artifactsDir, id);
      }),
    );
    return { deletedScans, deletedProfiles };
  }

  async purgeExpiredSessions(): Promise<{ deletedScans: number; deletedProfiles: number }> {
    const db = await this.readDb();
    const expiredIds = db.scans
      .filter((s) => !isLocalRecordActive(s.sessionExpiresAt))
      .map((s) => s.id);
    const beforeScans = db.scans.length;
    const beforeProfiles = db.authProfiles.length;
    db.scans = db.scans.filter((s) => isLocalRecordActive(s.sessionExpiresAt));
    db.authProfiles = db.authProfiles.filter((p) => isLocalRecordActive(p.sessionExpiresAt));
    const deletedScans = beforeScans - db.scans.length;
    const deletedProfiles = beforeProfiles - db.authProfiles.length;
    if (deletedScans > 0 || deletedProfiles > 0) {
      await this.writeDb(db);
    }
    await Promise.all(
      expiredIds.map(async (id) => {
        liveLogsMap.delete(id);
        await removeScanArtifacts(this.artifactsDir, id);
      }),
    );
    return { deletedScans, deletedProfiles };
  }
}

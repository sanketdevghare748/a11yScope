import { Worker } from 'bullmq';
import { PrismaClient } from '@prisma/client';
import { mergeScanReports, runAccessibilityAudit } from '@a11yscope/scanner';
import type { ScanReport } from '@a11yscope/shared';
import { redisConnection, SCAN_QUEUE_NAME, type ScanJobPayload } from './queue.js';

const prisma = new PrismaClient();
const artifactsDir = process.env.ARTIFACTS_DIR || './artifacts';

const worker = new Worker<ScanJobPayload>(
  SCAN_QUEUE_NAME,
  async (job) => {
    const { scanRunId, config, mergeIntoExisting } = job.data;
    const logKey = `scan:logs:${scanRunId}`;

    await prisma.scanRun.update({
      where: { id: scanRunId },
      data: { status: 'running' },
    });

    try {
      const existingScan = mergeIntoExisting
        ? await prisma.scanRun.findUnique({ where: { id: scanRunId } })
        : null;

      const rawReport = await runAccessibilityAudit(scanRunId, config, artifactsDir, {
        onLog: async (entry) => {
          await redisConnection.rpush(logKey, JSON.stringify(entry)).catch(() => {});
          await redisConnection.expire(logKey, 86400).catch(() => {});
        },
      });

      const report =
        mergeIntoExisting && existingScan?.reportJson
          ? mergeScanReports(existingScan.reportJson as unknown as ScanReport, rawReport)
          : rawReport;

      await prisma.$transaction(async (tx) => {
        await tx.scanRun.update({
          where: { id: scanRunId },
          data: {
            status: 'completed',
            score: report.score,
            pagesScanned: report.pagesScanned,
            statesExplored: report.statesExplored,
            totalRawIssues: report.totalRawIssues,
            reportJson: report as unknown as object,
            completedAt: new Date(report.completedAt),
          },
        });

        await tx.issueClusterRecord.deleteMany({ where: { scanRunId } });
        if (report.clusteredIssues.length > 0) {
          await tx.issueClusterRecord.createMany({
            data: report.clusteredIssues.map((c) => ({
              scanRunId,
              signature: c.signature,
              ruleId: c.ruleId,
              wcagCriteria: c.wcagCriteria,
              principle: c.principle,
              level: c.level,
              engine: c.engine,
              severity: c.severity,
              title: c.title,
              description: c.description,
              occurrenceCount: c.occurrenceCount,
              affectedUrls: c.affectedUrls,
              sampleSelector: c.sampleSelector,
              sampleHtml: c.sampleHtml,
              reproductionSteps: c.reproductionSteps,
              nvdaSpokenActual: c.nvdaSpokenActual,
              nvdaSpokenExpected: c.nvdaSpokenExpected,
              fixSuggestion: c.fixSuggestion,
              confidence: c.confidence,
              needsHumanReview: c.needsHumanReview,
            })),
          });
        }

        if (report.guidedChecklist.length > 0) {
          await tx.guidedChecklistEntry.createMany({
            skipDuplicates: true,
            data: report.guidedChecklist.map((item) => ({
              scanRunId,
              criterionId: item.criterionId,
              name: item.name,
              level: item.level,
              prompt: item.prompt,
              autoCollectedEvidence: item.autoCollectedEvidence,
              status: item.status,
            })),
          });
        }
      });

      return { scanRunId, score: report.score };
    } catch (err) {
      await redisConnection
        .rpush(
          logKey,
          JSON.stringify({
            timestamp: new Date().toISOString(),
            level: 'error',
            phase: 'Error',
            message: (err as Error).message,
          }),
        )
        .catch(() => {});

      await prisma.scanRun.update({
        where: { id: scanRunId },
        data: {
          status: 'failed',
          errorMessage: (err as Error).message,
          completedAt: new Date(),
        },
      });
      throw err;
    }
  },
  { connection: redisConnection, concurrency: Number.parseInt(process.env.WORKER_CONCURRENCY || '2', 10) },
);

worker.on('completed', (job) => {
  console.log(`[worker] Completed scan job ${job.id}`);
});

worker.on('failed', (job, err) => {
  console.error(`[worker] Scan job ${job?.id} failed:`, err.message);
});

console.log('[worker] AccessFlow BullMQ scan worker started.');

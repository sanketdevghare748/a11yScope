import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import type { ScanRequestConfig } from '@a11yscope/shared';

const useLocalStandalone = process.env.LOCAL_STANDALONE === 'true';

export const redisConnection = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
  maxRetriesPerRequest: null,
  lazyConnect: true,
});

export interface ScanJobPayload {
  scanRunId: string;
  config: ScanRequestConfig;
  mergeIntoExisting?: boolean;
}

export const SCAN_QUEUE_NAME = 'a11yscope-scans';

export const scanQueue = useLocalStandalone
  ? (null as unknown as Queue<ScanJobPayload>)
  : new Queue<ScanJobPayload>(SCAN_QUEUE_NAME, {
      connection: redisConnection,
    });

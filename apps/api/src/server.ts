import fs from 'node:fs/promises';
import path from 'node:path';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import { DEFAULT_SAFE_MODE, encryptStorageState, resolveAiModelName } from '@a11yscope/scanner';
import type { AiProvider, AuthConfig, ScanReport, ScanRequestConfig, ScreenReaderMode } from '@a11yscope/shared';
import { generatePdfBuffer, generateVpatMarkdown } from './exporters/pdf-vpat.js';
import { closeLiveAuthSessionsForOwner, registerLiveAuthRoutes } from './live-auth.js';
import {
  CLOSING_GRACE_MS,
  SESSION_HEADER,
  computeExpiryDate,
  extractSessionToken,
  getSessionTtlMinutes,
  mintSessionToken,
  requireSessionId,
  verifySessionToken,
} from './session.js';
import { getMaxStoredScans, LocalJsonScanStore, PrismaScanStore, ScanCapacityError } from './store.js';

const app = Fastify({ logger: true });
const useLocalStandalone = process.env.LOCAL_STANDALONE === 'true';
const artifactsDir = process.env.ARTIFACTS_DIR || './artifacts';
const store = useLocalStandalone ? new LocalJsonScanStore(artifactsDir) : new PrismaScanStore();

await app.register(cors, {
  origin: true,
  methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', SESSION_HEADER],
});
await app.register(websocket);
registerLiveAuthRoutes(app, store);

app.get('/health', async () => {
  const defaultProvider = (process.env.AI_PROVIDER as AiProvider) || 'none';
  return {
    ok: true,
    service: 'accessflow-api',
    version: process.env.APP_VERSION || '0.1.0',
    commit: process.env.APP_COMMIT || 'local',
    mode: useLocalStandalone ? 'local_standalone' : 'postgres_bullmq',
    maxStoredScans: getMaxStoredScans(),
    sessionTtlMinutes: getSessionTtlMinutes(),
    defaultAiProvider: defaultProvider,
    defaultAiModel: resolveAiModelName({ provider: defaultProvider, redactPii: true }) || null,
  };
});

/**
 * Mints or validates & refreshes an ephemeral tab-level session token without login.
 */
app.post('/api/session', async (request) => {
  const token = extractSessionToken(request);
  const existingSessionId = verifySessionToken(token);
  if (existingSessionId && token) {
    await store.touchSession(existingSessionId);
    return {
      sessionId: existingSessionId,
      token,
      expiresAt: computeExpiryDate().toISOString(),
      ttlMinutes: getSessionTtlMinutes(),
      restored: true,
    };
  }
  const minted = mintSessionToken();
  return {
    ...minted,
    restored: false,
  };
});

/**
 * Called via navigator.sendBeacon on tab pagehide. Sets a short grace window so page refreshes
 * reclaim the session on mount, while closed tabs purge scans, screenshots, and credentials.
 */
app.post('/api/session/closing', async (request) => {
  let rawToken = extractSessionToken(request);
  if (!rawToken) {
    try {
      const body = typeof request.body === 'string' ? JSON.parse(request.body) : request.body;
      if (body && typeof (body as { token?: unknown }).token === 'string') {
        rawToken = (body as { token: string }).token;
      }
    } catch {
      // Ignore malformed beacon payload
    }
  }
  const sessionId = verifySessionToken(rawToken);
  if (sessionId) {
    await store.markSessionClosing(sessionId, CLOSING_GRACE_MS);
  }
  return { ok: true };
});

/**
 * Immediately wipes all reports, screenshots, and stored credentials for the caller's session.
 */
app.delete('/api/session', async (request, reply) => {
  const sessionId = requireSessionId(request, reply);
  if (!sessionId) return;
  await closeLiveAuthSessionsForOwner(sessionId);
  const result = await store.purgeSession(sessionId);
  return { ok: true, ...result };
});

/**
 * Serves annotated issue screenshots and tab-order overlay PNGs safely, scoped to owning session.
 */
app.get<{ Params: { scanId: string; fileName: string } }>(
  '/api/artifacts/:scanId/:fileName',
  async (request, reply) => {
    const sessionId = requireSessionId(request, reply);
    if (!sessionId) return;

    const safeScan = path.basename(request.params.scanId);
    const owned = await store.scanBelongsToSession(safeScan, sessionId);
    if (!owned) {
      return reply.code(404).send({ error: 'Artifact not found or session expired' });
    }

    const safeFile = path.basename(request.params.fileName);
    const fullPath = path.resolve(artifactsDir, safeScan, safeFile);
    const rootResolved = path.resolve(artifactsDir);
    if (!fullPath.startsWith(rootResolved)) {
      return reply.code(403).send({ error: 'Forbidden path' });
    }
    try {
      const buf = await fs.readFile(fullPath);
      reply.header('Content-Type', 'image/png');
      return reply.send(buf);
    } catch {
      return reply.code(404).send({ error: 'Artifact not found' });
    }
  },
);

app.get('/api/auth-profiles', async (request, reply) => {
  const sessionId = requireSessionId(request, reply);
  if (!sessionId) return;
  await store.touchSession(sessionId);
  return store.listAuthProfiles(sessionId);
});

app.post<{
  Body: {
    projectId?: string;
    targetUrl: string;
    name: string;
    roleLabel?: string;
    authMode: 'storage_state' | 'login_script';
    storageStateJson?: string;
    username?: string;
    password?: string;
    loginConfig?: Record<string, unknown>;
  };
}>('/api/auth-profiles', async (request, reply) => {
  const sessionId = requireSessionId(request, reply);
  if (!sessionId) return;

  const { projectId, targetUrl, name, roleLabel, authMode, storageStateJson, username, password, loginConfig } = request.body;
  let encryptedStorageState: string | undefined;
  let mergedLoginConfig: Record<string, unknown> | undefined = loginConfig;

  if (authMode === 'storage_state' && storageStateJson) {
    encryptedStorageState = encryptStorageState(storageStateJson);
    try {
      const parsed = JSON.parse(storageStateJson) as { cookies?: Array<{ expires?: number }> };
      const expiries = (parsed.cookies || [])
        .map((c) => c.expires)
        .filter((e): e is number => typeof e === 'number' && e > 0);
      if (expiries.length > 0) {
        mergedLoginConfig = { ...(loginConfig || {}), expiresAt: new Date(Math.min(...expiries) * 1000).toISOString() };
      }
    } catch {
      // Ignore if malformed
    }
  } else if (authMode === 'login_script' && (username || password)) {
    encryptedStorageState = encryptStorageState(JSON.stringify({ username: username || '', password: password || '' }));
  }

  const profile = await store.createAuthProfile(sessionId, {
    projectId,
    targetUrl,
    name,
    roleLabel,
    authMode,
    encryptedStorageState,
    loginConfig: mergedLoginConfig,
  });

  return reply.code(201).send({
    id: profile.id,
    name: profile.name,
    roleLabel: profile.roleLabel,
    authMode: profile.authMode,
    expiresAt: ((mergedLoginConfig?.expiresAt as string | undefined) || null),
  });
});

app.delete<{ Params: { id: string } }>('/api/auth-profiles/:id', async (request, reply) => {
  const sessionId = requireSessionId(request, reply);
  if (!sessionId) return;
  const deleted = await store.deleteAuthProfile(request.params.id, sessionId);
  if (!deleted) return reply.code(404).send({ error: 'Auth profile not found' });
  return { ok: true, id: request.params.id };
});

app.get('/api/scans', async (request, reply) => {
  const sessionId = requireSessionId(request, reply);
  if (!sessionId) return;
  await store.touchSession(sessionId);
  return store.listScans(sessionId);
});

app.post<{
  Body: {
    targetUrl: string;
    maxPages?: number;
    maxInteractiveStatesPerPage?: number;
    includeBestPractices?: boolean;
    selectedWcagCriteria?: string[];
    dedupeByTemplate?: boolean;
    explicitUrls?: string[];
    safeModeEnabled?: boolean;
    screenReaderMode?: ScreenReaderMode;
    authProfileId?: string;
    inlineStorageStateJson?: string;
    aiProvider?: AiProvider;
    aiModel?: string;
    aiApiKey?: string;
    redactPii?: boolean;
  };
}>('/api/scans', async (request, reply) => {
  const sessionId = requireSessionId(request, reply);
  if (!sessionId) return;

  const body = request.body;

  let auth: AuthConfig = { mode: 'none' };
  if (body.authProfileId) {
    const prof = await store.getAuthProfile(body.authProfileId, sessionId);
    if (!prof) return reply.code(404).send({ error: 'Auth profile not found for this session' });
    auth = {
      mode: prof.authMode as AuthConfig['mode'],
      encryptedStorageState: prof.encryptedStorageState || undefined,
      roleLabel: prof.roleLabel,
      ...((prof.loginConfigJson as Record<string, unknown>) || {}),
    };
  } else if (body.inlineStorageStateJson) {
    auth = {
      mode: 'storage_state',
      encryptedStorageState: encryptStorageState(body.inlineStorageStateJson),
      roleLabel: 'Inline Authenticated Session',
    };
  }

  const config: ScanRequestConfig = {
    targetUrl: body.targetUrl,
    maxPages: body.maxPages ?? 5,
    maxInteractiveStatesPerPage: body.maxInteractiveStatesPerPage ?? 10,
    includeSubdomains: false,
    includeBestPractices: Boolean(body.includeBestPractices),
    selectedWcagCriteria: body.selectedWcagCriteria,
    dedupeByTemplate: body.dedupeByTemplate ?? true,
    explicitUrls: body.explicitUrls,
    auth,
    safeMode: {
      ...DEFAULT_SAFE_MODE,
      enabled: body.safeModeEnabled ?? true,
    },
    screenReaderMode: body.screenReaderMode ?? 'virtual_sr',
    ai: {
      provider: body.aiProvider ?? ((process.env.AI_PROVIDER as AiProvider) || 'none'),
      model: body.aiModel?.trim() || undefined,
      apiKey: body.aiApiKey?.trim() || undefined,
      redactPii: body.redactPii ?? true,
    },
    viewports: [{ name: 'desktop', width: 1440, height: 900 }],
  };

  try {
    await store.touchSession(sessionId);
    const result = await store.createAndEnqueueScan(sessionId, body.targetUrl, config, body.authProfileId);
    return reply.code(202).send(result);
  } catch (err) {
    if (err instanceof ScanCapacityError) {
      return reply.code(409).send({
        error: err.message,
        code: err.code,
        currentCount: err.currentCount,
        maxScans: err.maxScans,
      });
    }
    throw err;
  }
});

app.get<{ Params: { id: string } }>('/api/scans/:id', async (request, reply) => {
  const sessionId = requireSessionId(request, reply);
  if (!sessionId) return;
  await store.touchSession(sessionId);
  const scan = await store.getScan(request.params.id, sessionId);
  if (!scan) return reply.code(404).send({ error: 'Scan not found or session expired' });
  return scan;
});

app.delete<{ Params: { id: string } }>('/api/scans/:id', async (request, reply) => {
  const sessionId = requireSessionId(request, reply);
  if (!sessionId) return;
  const deleted = await store.deleteScan(request.params.id, sessionId);
  if (!deleted) return reply.code(404).send({ error: 'Scan report not found' });
  return { ok: true, id: request.params.id };
});

app.patch<{
  Params: { id: string; criterionId: string };
  Body: { status: 'pending' | 'pass' | 'fail' | 'not_applicable'; reviewerNotes?: string };
}>('/api/scans/:id/checklist/:criterionId', async (request, reply) => {
  const sessionId = requireSessionId(request, reply);
  if (!sessionId) return;
  await store.touchSession(sessionId);
  const updated = await store.updateChecklist(
    request.params.id,
    sessionId,
    request.params.criterionId,
    request.body.status,
    request.body.reviewerNotes,
  );
  if (!updated) return reply.code(404).send({ error: 'Checklist entry not found' });
  return updated;
});

app.patch<{
  Params: { id: string; clusterId: string };
  Body: { reviewStatus: 'open' | 'confirmed' | 'dismissed' };
}>('/api/scans/:id/issues/:clusterId', async (request, reply) => {
  const sessionId = requireSessionId(request, reply);
  if (!sessionId) return;
  await store.touchSession(sessionId);
  const updated = await store.updateIssueReview(
    request.params.id,
    sessionId,
    request.params.clusterId,
    request.body.reviewStatus,
  );
  if (!updated) return reply.code(404).send({ error: 'Issue cluster not found' });
  return updated;
});

app.post<{
  Params: { id: string };
  Body: { urls?: string[]; batchSize?: number };
}>('/api/scans/:id/continue', async (request, reply) => {
  const sessionId = requireSessionId(request, reply);
  if (!sessionId) return;
  await store.touchSession(sessionId);
  const res = await store.continueScan(request.params.id, sessionId, request.body || {});
  if (!res) return reply.code(404).send({ error: 'Completed scan report not found' });
  return reply.code(202).send(res);
});

app.get<{ Params: { id: string } }>('/api/scans/:id/pdf', async (request, reply) => {
  const sessionId = requireSessionId(request, reply);
  if (!sessionId) return;
  const scan = await store.getScan(request.params.id, sessionId);
  if (!scan || !scan.reportJson) return reply.code(404).send({ error: 'Completed report not found' });
  const pdf = await generatePdfBuffer(scan.reportJson as unknown as ScanReport, artifactsDir);
  reply.header('Content-Type', 'application/pdf');
  reply.header('Content-Disposition', `attachment; filename="accessflow-${scan.id}.pdf"`);
  return reply.send(pdf);
});

app.get<{ Params: { id: string } }>('/api/scans/:id/vpat', async (request, reply) => {
  const sessionId = requireSessionId(request, reply);
  if (!sessionId) return;
  const scan = await store.getScan(request.params.id, sessionId);
  if (!scan || !scan.reportJson) return reply.code(404).send({ error: 'Completed report not found' });
  const md = generateVpatMarkdown(scan.reportJson as unknown as ScanReport);
  reply.header('Content-Type', 'text/markdown; charset=utf-8');
  reply.header('Content-Disposition', `attachment; filename="VPAT-2.5-${scan.id}.md"`);
  return reply.send(md);
});

void store.purgeExpiredSessions().catch(() => {});
const cleanupTimer = setInterval(() => {
  void store.purgeExpiredSessions().catch(() => {});
}, 15_000);
cleanupTimer.unref();

const port = Number.parseInt(process.env.API_PORT || '4000', 10);
await app.listen({ port, host: '0.0.0.0' });

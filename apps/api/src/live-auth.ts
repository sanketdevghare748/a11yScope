import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from 'playwright';
import { encryptStorageState } from '@a11yscope/scanner';
import { extractSessionToken, requireSessionId, verifySessionToken } from './session.js';
import type { ScanStore } from './store.js';

interface LiveAuthSession {
  id: string;
  ownerSessionId: string;
  name: string;
  roleLabel: string;
  loginUrl: string;
  browser: Browser;
  context: BrowserContext;
  page: Page;
  cdp: CDPSession;
  latestFrame: string | null;
  timeoutHandle: ReturnType<typeof setTimeout>;
  listeners: Set<(payload: string) => void>;
}

const sessions = new Map<string, LiveAuthSession>();

export async function closeLiveAuthSessionsForOwner(ownerSessionId: string) {
  const toClose = [...sessions.values()]
    .filter((s) => s.ownerSessionId === ownerSessionId)
    .map((s) => s.id);
  await Promise.all(toClose.map((id) => closeSession(id)));
}

async function closeSession(id: string) {
  const s = sessions.get(id);
  if (!s) return;
  sessions.delete(id);
  clearTimeout(s.timeoutHandle);
  s.listeners.clear();
  await s.cdp.detach().catch(() => {});
  await s.context.close().catch(() => {});
  await s.browser.close().catch(() => {});
}

export function registerLiveAuthRoutes(app: FastifyInstance, store: ScanStore) {
  /**
   * Starts a temporary interactive Playwright browser streamed over WebSocket (CDP Screencast)
   * so SaaS users can log into any SSO/MFA website inside the dashboard—no extension or CLI needed.
   */
  app.post<{
    Body: { loginUrl: string; name: string; roleLabel?: string };
  }>('/api/live-auth/sessions', async (request, reply) => {
    const ownerSessionId = requireSessionId(request, reply);
    if (!ownerSessionId) return;

    const { loginUrl, name, roleLabel } = request.body;
    if (!loginUrl) return reply.code(400).send({ error: 'loginUrl is required' });

    const id = `live_${crypto.randomBytes(6).toString('hex')}`;
    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);

    const session: LiveAuthSession = {
      id,
      ownerSessionId,
      name: name || new URL(loginUrl).hostname,
      roleLabel: roleLabel || 'Authenticated User',
      loginUrl,
      browser,
      context,
      page,
      cdp,
      latestFrame: null,
      listeners: new Set(),
      timeoutHandle: setTimeout(() => {
        void closeSession(id);
      }, 5 * 60_000),
    };
    sessions.set(id, session);

    cdp.on('Page.screencastFrame', async (ev: { data: string; sessionId: number }) => {
      session.latestFrame = ev.data;
      await cdp.send('Page.screencastFrameAck', { sessionId: ev.sessionId }).catch(() => {});
      const msg = JSON.stringify({ type: 'frame', data: ev.data, url: page.url() });
      for (const send of session.listeners) {
        send(msg);
      }
    });

    await cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 75,
      maxWidth: 1280,
      maxHeight: 800,
    });

    await page.goto(loginUrl, { waitUntil: 'domcontentloaded', timeout: 25_000 }).catch(() => {});
    return reply.code(201).send({ sessionId: id, currentUrl: page.url() });
  });

  app.get<{ Params: { sessionId: string } }>(
    '/ws/live-auth/:sessionId',
    { websocket: true },
    (socket, request) => {
      const callerSessionId = verifySessionToken(extractSessionToken(request));
      const session = sessions.get(request.params.sessionId);
      if (!session || !callerSessionId || session.ownerSessionId !== callerSessionId) {
        socket.send(JSON.stringify({ type: 'error', message: 'Live login session expired or not found.' }));
        socket.close();
        return;
      }

      const send = (payload: string) => {
        if (socket.readyState === 1) socket.send(payload);
      };
      session.listeners.add(send);

      if (session.latestFrame) {
        send(JSON.stringify({ type: 'frame', data: session.latestFrame, url: session.page.url() }));
      }

      socket.on('message', async (raw: Buffer) => {
        try {
          const msg = JSON.parse(raw.toString()) as
            | { type: 'click'; x: number; y: number }
            | { type: 'type'; text: string }
            | { type: 'key'; key: string }
            | { type: 'wheel'; deltaY: number }
            | { type: 'goto'; url: string };

          if (msg.type === 'click') {
            await session.page.mouse.click(msg.x, msg.y);
          } else if (msg.type === 'type') {
            await session.page.keyboard.type(msg.text);
          } else if (msg.type === 'key') {
            await session.page.keyboard.press(msg.key);
          } else if (msg.type === 'wheel') {
            await session.page.mouse.wheel(0, msg.deltaY);
          } else if (msg.type === 'goto') {
            await session.page.goto(msg.url, { waitUntil: 'domcontentloaded', timeout: 20_000 }).catch(() => {});
          }
        } catch {
          // Ignore transient input errors
        }
      });

      socket.on('close', () => {
        session.listeners.delete(send);
      });
    },
  );

  /**
   * Captures Playwright storageState (cookies + localStorage) from the live login browser,
   * encrypts it with AES-256-GCM, saves an AuthProfile, and closes the temporary browser.
   */
  app.post<{ Params: { sessionId: string } }>(
    '/api/live-auth/sessions/:sessionId/capture',
    async (request, reply) => {
      const ownerSessionId = requireSessionId(request, reply);
      if (!ownerSessionId) return;

      const session = sessions.get(request.params.sessionId);
      if (!session || session.ownerSessionId !== ownerSessionId) {
        return reply.code(404).send({ error: 'Live login session not found or expired' });
      }

      const state = await session.context.storageState();
      const encryptedStorageState = encryptStorageState(JSON.stringify(state));

      const futureExpiries = state.cookies
        .map((c) => c.expires)
        .filter((exp) => typeof exp === 'number' && exp > 0);
      const earliestExpirySec = futureExpiries.length > 0 ? Math.min(...futureExpiries) : null;
      const expiresAt = earliestExpirySec ? new Date(earliestExpirySec * 1000).toISOString() : null;

      const profile = await store.createAuthProfile(ownerSessionId, {
        targetUrl: session.page.url() || session.loginUrl,
        name: session.name,
        roleLabel: session.roleLabel,
        authMode: 'storage_state',
        encryptedStorageState,
        loginConfig: expiresAt ? { expiresAt } : undefined,
      });

      const currentUrl = session.page.url();
      await closeSession(session.id);

      return {
        profile: {
          id: profile.id,
          name: profile.name,
          roleLabel: profile.roleLabel,
          authMode: profile.authMode,
          expiresAt,
        },
        capturedUrl: currentUrl,
        cookieCount: state.cookies.length,
        originCount: state.origins.length,
      };
    },
  );

  app.delete<{ Params: { sessionId: string } }>(
    '/api/live-auth/sessions/:sessionId',
    async (request, reply) => {
      const ownerSessionId = requireSessionId(request, reply);
      if (!ownerSessionId) return;
      const session = sessions.get(request.params.sessionId);
      if (session && session.ownerSessionId !== ownerSessionId) {
        return reply.code(404).send({ error: 'Live login session not found' });
      }
      await closeSession(request.params.sessionId);
      return { ok: true };
    },
  );
}

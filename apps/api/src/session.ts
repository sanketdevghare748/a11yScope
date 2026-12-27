import crypto from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';

export const SESSION_HEADER = 'x-accessflow-session';
export const SESSION_QUERY_PARAM = 'st';
export const CLOSING_GRACE_MS = 25_000;

const fallbackProcessSecret = crypto.randomBytes(32).toString('hex');

function getSigningKey(): Buffer {
  const base = process.env.SESSION_SECRET || process.env.VAULT_ENCRYPTION_KEY || fallbackProcessSecret;
  return crypto.createHmac('sha256', base).update('accessflow-ephemeral-session-v1').digest();
}

export function getSessionTtlMinutes(): number {
  const parsed = Number.parseInt(process.env.SESSION_TTL_MINUTES || '60', 10);
  if (!Number.isFinite(parsed)) return 60;
  return Math.max(5, Math.min(1440, parsed));
}

export function getSessionTtlMs(): number {
  return getSessionTtlMinutes() * 60_000;
}

export function computeExpiryDate(ttlMs = getSessionTtlMs()): Date {
  return new Date(Date.now() + ttlMs);
}

export function signSessionId(sessionId: string): string {
  const sig = crypto.createHmac('sha256', getSigningKey()).update(sessionId).digest('hex');
  return `${sessionId}.${sig}`;
}

export function mintSessionToken(): {
  sessionId: string;
  token: string;
  expiresAt: string;
  ttlMinutes: number;
} {
  const sessionId = `sess_${crypto.randomBytes(16).toString('hex')}`;
  return {
    sessionId,
    token: signSessionId(sessionId),
    expiresAt: computeExpiryDate().toISOString(),
    ttlMinutes: getSessionTtlMinutes(),
  };
}

export function verifySessionToken(rawToken?: string | null): string | null {
  if (!rawToken || typeof rawToken !== 'string') return null;
  const trimmed = rawToken.trim();
  const dotIdx = trimmed.indexOf('.');
  if (dotIdx <= 0) return null;

  const sessionId = trimmed.slice(0, dotIdx);
  const providedSig = trimmed.slice(dotIdx + 1);
  if (!/^sess_[a-f0-9]{32}$/.test(sessionId) || !/^[a-f0-9]{64}$/.test(providedSig)) {
    return null;
  }

  const expectedSig = crypto.createHmac('sha256', getSigningKey()).update(sessionId).digest('hex');
  const a = Buffer.from(providedSig, 'hex');
  const b = Buffer.from(expectedSig, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }
  return sessionId;
}

export function extractSessionToken(request: FastifyRequest): string | null {
  const headerVal = request.headers[SESSION_HEADER];
  if (typeof headerVal === 'string' && headerVal.trim()) {
    return headerVal.trim();
  }
  const query = request.query as Record<string, unknown> | undefined;
  if (query && typeof query[SESSION_QUERY_PARAM] === 'string' && query[SESSION_QUERY_PARAM].trim()) {
    return query[SESSION_QUERY_PARAM].trim();
  }
  return null;
}

export function requireSessionId(request: FastifyRequest, reply: FastifyReply): string | null {
  const sessionId = verifySessionToken(extractSessionToken(request));
  if (!sessionId) {
    void reply.code(401).send({
      error: 'Session expired or missing. Starting a fresh isolated workspace session.',
      code: 'SESSION_REQUIRED',
    });
    return null;
  }
  return sessionId;
}

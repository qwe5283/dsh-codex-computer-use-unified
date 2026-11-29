import { createHash } from 'node:crypto';

export function sanitizeCodexId(raw, prefix = 'dsh') {
  const value = String(raw ?? '').trim();
  if (/^[A-Za-z0-9_-]{1,128}$/.test(value)) return value;
  const digest = createHash('sha256').update(value || 'empty').digest('hex').slice(0, 32);
  return `${prefix}-${digest}`;
}

export function normalizeRequestMeta(sessionId, turnId) {
  return {
    session_id: sanitizeCodexId(sessionId, 'dshs'),
    turn_id: sanitizeCodexId(turnId, 'dsht'),
  };
}

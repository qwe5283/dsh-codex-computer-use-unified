import { sanitizeDiagnosticText } from '../shared/logging.mjs';

const MEDIA_TYPES = ['image/jpeg', 'image/webp', 'image/png'];
const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const PATH = '/cxu/livefeed/v1';
const absent = () => ({ version: 1, state: 'absent', events: [] });
const byteSize = value => Buffer.byteLength(JSON.stringify(value));
const isId = value => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 256;
const positive = value => Number.isFinite(value) && value > 0;
const expendable = ({ event }) => event.type === 'frame' || event.type === 'cursor';

function shortText(value) {
  if (typeof value !== 'string') return undefined;
  return sanitizeDiagnosticText(value).replace(/\s+/g, ' ').trim().slice(0, 160) || undefined;
}

function validFrameData(data, maxBytes) {
  if (typeof data !== 'string' || !data || data.length > 4 * Math.ceil(maxBytes / 3)) return false;
  const padding = data.endsWith('==') ? 2 : Number(data.endsWith('='));
  const digits = data.slice(0, data.length - padding);
  const remainder = digits.length % 4;
  if (!digits || /[^A-Za-z0-9+/]/.test(digits) || remainder === 1
    || (padding && padding !== 4 - remainder)) return false;
  const tail = BASE64.indexOf(digits.at(-1));
  if ((remainder === 2 && (tail & 15)) || (remainder === 3 && (tail & 3))) return false;
  return Math.floor(digits.length * 3 / 4) <= maxBytes;
}

function sanitizeEvent(raw, maxFrameBytes) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  const { type, actionId, status, frameId, width, height, x, y, stage, reason, mediaType, data } = raw;
  switch (type) {
    case 'action-start': {
      const action = shortText(raw.action);
      const app = shortText(raw.app);
      if (isId(actionId) && action) return { type, actionId, action, ...(app && { app }) };
      break;
    }
    case 'action-end':
      if (isId(actionId) && ['completed', 'failed', 'cancelled'].includes(status)) return { type, actionId, status };
      break;
    case 'frame':
      if (isId(frameId) && MEDIA_TYPES.includes(mediaType) && Number.isSafeInteger(width) && Number.isSafeInteger(height)
        && positive(width) && positive(height) && validFrameData(data, maxFrameBytes)) {
        return { type, frameId, mediaType, width, height, data };
      }
      break;
    case 'cursor':
      if (positive(width) && positive(height) && Number.isFinite(x) && Number.isFinite(y)
        && x >= 0 && x <= width && y >= 0 && y <= height && (frameId === undefined || isId(frameId))) {
        return { type, ...(frameId !== undefined && { frameId }), x, y, width, height };
      }
      break;
    case 'handoff': {
      if (!['waiting', 'resumed', 'cancelled'].includes(stage)) break;
      const detail = shortText(raw.detail);
      return { type, stage, ...(['authentication', 'captcha', 'other'].includes(reason) && { reason }), ...(detail && { detail }) };
    }
    case 'status':
      if (['running', 'waiting', 'cancelled', 'unavailable'].includes(status)) return { type, status };
      break;
  }
}

export function createLiveFeedHub({
  pollTimeoutMs = 2000, doneRetentionMs = 15_000, maxEventsPerCall = 64,
  maxBufferBytesPerCall = 2 * 1024 * 1024, maxResponseBytes = 512 * 1024, maxLiveFrameBytes = 256 * 1024,
  nominalFrameIntervalMs = 500, burstFrameIntervalMs = 250, maxWaitersPerCall = 8, maxTotalWaiters = 64,
  now = () => Date.now(), timers = globalThis, logger,
} = {}) {
  const sessions = new Map();
  const stats = { activeCalls: 0, retainedCalls: 0, activeWaiters: 0, droppedFrames: 0,
    coalescedFrames: 0, droppedEvents: 0, maxBatchBytes: 0, totalPushes: 0, totalPolls: 0 };
  let disposed = false;
  const find = (sessionId, callId) => sessions.get(sessionId)?.get(callId);
  const schedule = (callback, delay) => {
    const timer = timers.setTimeout(callback, delay);
    timer?.unref?.();
    return timer;
  };

  function batch(call, after) {
    const firstAvailableSeq = call.trimmed ? call.entries[0]?.event.seq : undefined;
    const result = { version: 1, state: call.state, events: [], ...(firstAvailableSeq && { firstAvailableSeq }) };
    let bytes = byteSize(result);
    for (const { event, bytes: size } of call.entries) {
      if (event.seq <= after) continue;
      const added = size + Number(result.events.length > 0);
      if (bytes + added > maxResponseBytes) break;
      result.events.push(event);
      bytes += added;
    }
    return { result, bytes };
  }

  function measured({ result, bytes = byteSize(result) }) {
    stats.maxBatchBytes = Math.max(stats.maxBatchBytes, bytes);
    return result;
  }

  function wake(call) {
    for (const waiter of call.waiters) waiter();
  }

  function countDrop(type) {
    stats.droppedEvents += 1;
    if (type === 'frame') stats.droppedFrames += 1;
  }

  function remove(call, index, coalescing = false) {
    const [entry] = call.entries.splice(index, 1);
    call.bytes -= entry.bytes;
    call.trimmed = true;
    if (coalescing && entry.event.type === 'frame') stats.coalescedFrames += 1;
    else countDrop(entry.event.type);
  }

  function cancelPendingFrame(call) {
    if (!call.pendingFrame) return;
    timers.clearTimeout(call.frameTimer);
    call.pendingFrame = undefined;
  }

  function trim(call) {
    for (;;) {
      const pending = call.pendingFrame;
      if (call.entries.length + Number(Boolean(pending)) <= maxEventsPerCall
        && call.bytes + (pending?.bytes ?? 0) <= maxBufferBytesPerCall) return;
      const index = call.entries.findIndex(expendable);
      if (index !== -1) remove(call, index);
      else if (pending) {
        cancelPendingFrame(call);
        countDrop('frame');
      } else remove(call, 0);
    }
  }

  function makeEntry(call, payload, seq) {
    const event = Object.freeze({ version: 1, sessionId: call.sessionId, callId: call.callId, seq,
      type: payload.type, sentAt: now(), ...payload });
    return { event, bytes: byteSize(event) };
  }

  // Reserve the envelope with a buffer-prefix marker so a retained event can always advance the cursor.
  function canFit(entry) {
    const envelopeBytes = byteSize({ version: 1, state: 'active', events: [], firstAvailableSeq: entry.event.seq });
    return entry.bytes <= maxBufferBytesPerCall && envelopeBytes + entry.bytes <= maxResponseBytes;
  }

  function append(call, entry) {
    const { type, seq } = entry.event;
    if (!canFit(entry)) {
      countDrop(type);
      return;
    }
    call.seq = seq;
    if (type === 'frame' || type === 'cursor') {
      const index = call.entries.findIndex(({ event }) => event.type === type);
      if (index !== -1) remove(call, index, true);
    }
    call.entries.push(entry);
    call.bytes += entry.bytes;
    trim(call);
    if (call.entries.includes(entry)) wake(call);
  }

  function publishFrame(call, payload, time) {
    const entry = makeEntry(call, payload, call.seq + 1);
    call.lastFrameAt = time;
    call.frameCredit -= nominalFrameIntervalMs;
    append(call, entry);
  }

  function pushFrame(call, payload) {
    const time = now();
    const sinceFrame = time - call.lastFrameAt;
    // A two-frame allowance permits a short burst. Refills enforce the nominal rate under sustained load.
    call.frameCredit = Math.min(2 * nominalFrameIntervalMs, call.frameCredit + Math.max(0, time - call.creditAt));
    call.creditAt = time;
    const delay = Math.max(burstFrameIntervalMs - sinceFrame, nominalFrameIntervalMs - call.frameCredit);
    if (call.pendingFrame) {
      cancelPendingFrame(call);
      stats.coalescedFrames += 1;
    }
    if (delay <= 0) {
      publishFrame(call, payload, time);
      return;
    }
    // Budget even an unpublished frame. Its sequence will be assigned only when it is visible.
    const entry = makeEntry(call, payload, Number.MAX_SAFE_INTEGER);
    if (!canFit(entry)) {
      countDrop('frame');
      return;
    }
    call.pendingFrame = { payload, bytes: entry.bytes };
    call.frameTimer = schedule(() => {
      const { payload: latest } = call.pendingFrame;
      call.pendingFrame = undefined;
      pushFrame(call, latest);
    }, delay);
    trim(call);
  }

  function markDone(call) {
    if (call.state === 'active') {
      call.state = 'done';
      stats.activeCalls -= 1;
      stats.retainedCalls += 1;
      if (call.pendingFrame) {
        cancelPendingFrame(call);
        countDrop('frame');
      }
      wake(call);
    }
  }

  function removeCall(call) {
    markDone(call);
    if (call.retentionTimer !== undefined) timers.clearTimeout(call.retentionTimer);
    const calls = sessions.get(call.sessionId);
    calls.delete(call.callId);
    if (!calls.size) sessions.delete(call.sessionId);
    stats.retainedCalls -= 1;
  }

  const hub = {
    beginCall(sessionId, callId) {
      if (disposed || !isId(sessionId) || !isId(callId)) return;
      const previous = find(sessionId, callId);
      if (previous) removeCall(previous);
      if (!sessions.has(sessionId)) sessions.set(sessionId, new Map());
      sessions.get(sessionId).set(callId, {
        sessionId, callId, state: 'active', seq: 0, bytes: 0, entries: [], waiters: new Set(),
        lastFrameAt: -Infinity, creditAt: now(), frameCredit: 2 * nominalFrameIntervalMs,
      });
      stats.activeCalls += 1;
    },
    push(sessionId, callId, rawEvent) {
      stats.totalPushes += 1;
      const call = find(sessionId, callId);
      if (call?.state !== 'active') return;
      const payload = sanitizeEvent(rawEvent, maxLiveFrameBytes);
      if (!payload) {
        countDrop(rawEvent?.type);
        return;
      }
      if (payload.type === 'frame') pushFrame(call, payload);
      else append(call, makeEntry(call, payload, call.seq + 1));
    },
    endCall(sessionId, callId) {
      const call = find(sessionId, callId);
      if (call?.state !== 'active') return;
      markDone(call);
      call.retentionTimer = schedule(() => removeCall(call), doneRetentionMs);
    },
    async poll({ sessionId, callId, after = 0, signal }) {
      stats.totalPolls += 1;
      const call = find(sessionId, callId);
      if (!call) return measured({ result: absent() });
      const available = batch(call, after);
      if (available.result.events.length || call.state === 'done' || signal?.aborted) return measured(available);
      if (call.waiters.size >= maxWaitersPerCall || stats.activeWaiters >= maxTotalWaiters) {
        throw Object.assign(new Error('LiveFeed waiter limit reached'), { status: 429 });
      }
      return new Promise(resolve => {
        const finish = () => {
          if (!call.waiters.delete(finish)) return;
          stats.activeWaiters -= 1;
          timers.clearTimeout(timer);
          signal?.removeEventListener('abort', finish);
          resolve(measured(batch(call, after)));
        };
        const timer = schedule(finish, pollTimeoutMs);
        call.waiters.add(finish);
        stats.activeWaiters += 1;
        signal?.addEventListener('abort', finish, { once: true });
      });
    },
    clearSession(sessionId) {
      const calls = sessions.get(sessionId);
      if (calls) for (const call of calls.values()) removeCall(call);
    },
    dispose() {
      disposed = true;
      for (const sessionId of sessions.keys()) hub.clearSession(sessionId);
    },
    getStats: () => ({ ...stats }),
  };
  return hub;
}

function pollQuery(requestUrl) {
  const url = new URL(requestUrl, 'http://localhost');
  decodeURIComponent(url.search);
  const names = new Set();
  for (const name of url.searchParams.keys()) {
    if (!['sessionId', 'callId', 'after'].includes(name) || names.has(name)) return;
    names.add(name);
  }
  const sessionId = url.searchParams.get('sessionId');
  const callId = url.searchParams.get('callId');
  const rawAfter = url.searchParams.get('after') ?? '0';
  const after = Number(rawAfter);
  if (isId(sessionId) && isId(callId) && /^\d+$/.test(rawAfter) && Number.isSafeInteger(after)) return { sessionId, callId, after };
}

export function registerLiveFeedRoutes(ctx, { liveFeed, logger }) {
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: PATH,
    async handler(req, res) {
      res.setHeader('cache-control', 'no-store');
      const rejected = ctx.connection.requestRejection(req);
      if (rejected !== undefined) return res.writeHead(rejected).end();
      let admission;
      if (typeof ctx.connection.admit === 'function') {
        admission = ctx.connection.admit(req);
        if (admission?.peer?.principal?.kind !== 'owner') return res.writeHead(admission?.rejection ?? 403).end();
      }
      if (req.method !== 'GET') return res.writeHead(405, { allow: 'GET' }).end();
      let query;
      try { query = pollQuery(req.url); } catch { /* invalid request URL */ }
      if (!query) return res.writeHead(400).end();

      const controller = new AbortController();
      const abort = () => controller.abort();
      const onRequestClose = () => {
        // A complete IncomingMessage can close while its response is still being produced.
        if (!req.complete || req.socket?.destroyed) abort();
      };
      const onResponseClose = () => { if (!res.writableEnded) abort(); };
      req.once('close', onRequestClose);
      req.once('aborted', abort);
      res.once('close', onResponseClose);
      const signal = admission?.peer?.signal ? AbortSignal.any([controller.signal, admission.peer.signal]) : controller.signal;
      try {
        if (req.aborted || res.destroyed) abort();
        if (signal.aborted) return;
        const result = await liveFeed.poll({ ...query, signal });
        if (!signal.aborted) return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result));
      } catch (error) {
        if (signal.aborted) return;
        if (error?.status === 429) return res.writeHead(429).end();
        logger?.warn?.('LiveFeed long-poll failed');
        return res.writeHead(500).end();
      } finally {
        req.removeListener('close', onRequestClose);
        req.removeListener('aborted', abort);
        res.removeListener('close', onResponseClose);
        if (signal.aborted && !res.destroyed && !res.writableEnded) res.destroy();
      }
    },
  }), `cxu: ${PATH}`);
}

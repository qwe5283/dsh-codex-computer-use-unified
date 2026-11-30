import { DEFAULT_CONFIG, buildBrowserWireConfig, buildComputerWireConfig, getFixedConfigFingerprint } from '../config.mjs';
import { ERROR_CODES, FAILURE_STAGES, UnifiedError } from './errors.mjs';
import { normalizeRequestMeta } from './ids.mjs';
import { WorkerChannel } from './ipc.mjs';

const emptyTurn = () => ({ ran: 0, errors: [] });
const failure = (code, message) => new UnifiedError(message, { code });
const stopped = reason => reason instanceof UnifiedError ? reason
  : failure(ERROR_CODES.WORKER_STOPPED, reason || '工作进程已停止。');
const aborted = () => failure(ERROR_CODES.CALL_ABORTED, '调用在派发前已取消。');
const nativeStopped = () => failure(ERROR_CODES.CODEX_COMPUTER_USE_STOPPED, 'Codex 原生运行时已停止本轮 Computer Use。');
const nonEmpty = value => typeof value === 'string' && Boolean(value.trim());

function validateCall(sessionId, { turnId, callId, signal }) {
  if (!nonEmpty(sessionId) || !nonEmpty(turnId) || !nonEmpty(callId)) {
    throw failure(ERROR_CODES.INVALID_ARGUMENT, 'IPC 调用需要有效的会话、轮次与工具调用标识。');
  }
  if (signal?.aborted) throw aborted();
}

class SerialQueue {
  constructor(onIdle = () => {}) {
    this.onIdle = onIdle;
    this.waiting = [];
    this.running = null;
  }

  push(meta, run) {
    const future = Promise.withResolvers();
    const job = { ...meta, ...future, run, dispatched: false, invalid: null };
    job.onAbort = () => this.invalidate(candidate => candidate === job, aborted());
    job.signal?.addEventListener('abort', job.onAbort, { once: true });
    this.waiting.push(job);
    this.#advance();
    return future.promise;
  }

  invalidate(select, error) {
    for (const job of this.waiting.filter(select)) {
      this.waiting.splice(this.waiting.indexOf(job), 1);
      job.signal?.removeEventListener('abort', job.onAbort);
      job.reject(error);
    }
    if (this.running && !this.running.dispatched && select(this.running)) this.running.invalid ??= error;
  }

  #advance() {
    if (this.running) return;
    const job = this.waiting.shift();
    if (!job) { this.onIdle(); return; }
    this.running = job;
    void Promise.resolve().then(() => {
      checkJob(job);
      return job.run(job);
    }).then(job.resolve, job.reject).finally(() => {
      job.signal?.removeEventListener('abort', job.onAbort);
      this.running = null;
      this.#advance();
    });
  }
}

function checkJob(job) {
  if (job.invalid) throw job.invalid;
  if (job.signal?.aborted) throw aborted();
}

function recordTurn(map, sessionId, turnId) {
  if (!map.has(sessionId)) map.set(sessionId, new Set());
  map.get(sessionId).add(turnId);
}

function snapshot(config) {
  return Object.freeze({ ...config, ...(Array.isArray(config?.allowedApps) ? { allowedApps: Object.freeze([...config.allowedApps]) } : {}) });
}

function getChannelStatus(slot) {
  const channel = slot?.channel;
  const state = channel?.state ?? (slot ? 'starting' : 'stopped');
  return {
    state, running: state === 'idle' || state === 'busy',
    initialized: slot?.initialized === true,
    quarantined: Boolean(channel?.stopError),
    diagnostic: channel?.diagnostic ?? null,
  };
}

export class PerSessionPool {
  constructor({ maxSessions = 8, createBroker, ...channelOptions } = {}) {
    if (!Number.isInteger(maxSessions) || maxSessions < 1 || maxSessions > 8) throw new RangeError('maxSessions must be between 1 and 8');
    this.maxSessions = maxSessions;
    this.createBroker = createBroker;
    this.channelOptions = channelOptions;
    this.slots = new Map();
    this.endedTurns = new Map();
    this.disposed = false;
  }

  async call(sessionId, action, args = {}, options = {}) {
    validateCall(sessionId, options);
    if (this.disposed) throw stopped('浏览器 worker 池已卸载。');
    const { turnId, signal } = options;
    if (this.endedTurns.get(sessionId)?.has(turnId)) throw stopped('本轮浏览器调用已结束。');
    let slot = this.slots.get(sessionId);
    if (!slot) {
      if (this.slots.size >= this.maxSessions) throw failure(ERROR_CODES.IPC_POOL_LIMIT, '浏览器 worker 池已满，请停止闲置会话后再试。');
      slot = { sessionId };
      slot.queue = new SerialQueue(() => {
        if ((!slot.channel || slot.channel.state === 'stopped') && this.slots.get(sessionId) === slot && !slot.closing) {
          this.slots.delete(sessionId);
        }
      });
      this.slots.set(sessionId, slot);
    }
    if (slot.closing || (slot.channel?.state === 'stopping' && !slot.replacing)) throw slot.channel?.stopError ?? stopped();
    const config = snapshot(options.config ?? buildBrowserWireConfig(DEFAULT_CONFIG));
    const fingerprint = getFixedConfigFingerprint('browser', config);
    return slot.queue.push({ sessionId, turnId, signal }, async job => {
      if (slot.ending) await slot.ending;
      checkJob(job);
      if (slot.channel && slot.fingerprint !== fingerprint) {
        slot.replacing = true;
        try { await slot.channel.stop(stopped('浏览器 worker 的固定配置已变更。')); }
        finally { slot.replacing = false; }
        slot.channel = null;
        checkJob(job);
      }
      let created = false;
      if (!slot.channel) {
        created = true;
        await this.#start(slot, fingerprint, job);
      }
      let revokeGrant;
      try {
        checkJob(job);
        if (slot.closing || slot.channel.state !== 'idle') throw slot.channel.stopError ?? stopped();
        const value = await slot.channel.call(action, args, {
          ...options, sessionId, config, accessEnv: slot.accessEnv,
          beforeSend() {
            const ids = normalizeRequestMeta(sessionId, turnId);
            if (slot.turnId !== turnId) slot.broker.revokeAll();
            if (options.grantAccess === true) revokeGrant = slot.broker.grantTurn({
              sessionId: ids.session_id, turnId: ids.turn_id, ttlMs: Math.max(4 * config.timeoutMs, 30 * 60 * 1000),
            });
            checkJob(job);
            slot.turnId = turnId;
            job.dispatched = true;
          },
        });
        slot.initialized = true;
        return value;
      } catch (error) {
        if (!job.dispatched) revokeGrant?.();
        if (!job.dispatched && created && !slot.queue.waiting.length) await slot.channel.stop(error);
        if (slot.channel.state === 'stopped') this.#remove(slot);
        throw error;
      }
    });
  }

  async #start(slot, fingerprint, job) {
    let broker;
    let closing;
    const interrupted = Promise.withResolvers();
    slot.initialized = false;
    slot.fingerprint = fingerprint;
    const channel = new WorkerChannel({ ...this.channelOptions, surface: 'browser', onStopping: reason => {
      if (!slot.replacing || slot.closing) {
        slot.queue.invalidate(() => true, reason);
        void channel.stopTask.then(() => this.#remove(slot), () => {});
      }
      interrupted.resolve(reason);
      try { broker?.revokeAll(); } catch {}
      closing ??= Promise.resolve().then(() => broker?.close());
      return closing.catch(error => { closing = null; throw error; });
    } });
    slot.channel = channel;
    const onAbort = () => {
      if (!slot.queue.waiting.length) void channel.stop(aborted()).catch(() => {});
    };
    job.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      if (typeof this.createBroker !== 'function') throw new Error('缺少 Browser Access broker 工厂。');
      broker = this.createBroker(slot.sessionId);
      slot.broker = broker;
      const started = await Promise.race([Promise.resolve(broker.start()).then(() => true), interrupted.promise]);
      if (started !== true) throw started;
      if (channel.state !== 'starting') throw channel.stopError ?? stopped();
      slot.accessEnv = Object.freeze({ ...broker.getEnv() });
      channel.start();
    } catch (cause) {
      const error = cause instanceof UnifiedError ? cause : new UnifiedError('无法准备 Browser Access broker。', {
        stage: FAILURE_STAGES.BROWSER_ACCESS_AUTH, cause,
      });
      await channel.stop(error);
      this.#remove(slot);
      throw error;
    } finally {
      job.signal?.removeEventListener('abort', onAbort);
    }
  }

  #remove(slot) {
    if (this.slots.get(slot.sessionId) === slot) this.slots.delete(slot.sessionId);
  }

  endTurn(sessionId, turnId) {
    if (!nonEmpty(sessionId) || !nonEmpty(turnId)) return Promise.resolve(emptyTurn());
    recordTurn(this.endedTurns, sessionId, turnId);
    const slot = this.slots.get(sessionId);
    if (!slot) return Promise.resolve(emptyTurn());
    const reason = stopped('本轮浏览器调用已结束。');
    slot.queue.invalidate(job => job.turnId === turnId, reason);
    if (!slot.channel || slot.turnId !== turnId) return Promise.resolve(emptyTurn());
    if (slot.ending) return slot.ending;
    if (slot.channel.state !== 'idle') return this.stopSession(sessionId, reason).then(emptyTurn);
    slot.ending = (async () => {
      try {
        const result = await slot.channel.endTurn(sessionId, turnId);
        slot.broker.revokeAll();
        slot.turnId = null;
        return result;
      } finally {
        slot.ending = null;
        if (slot.channel.state === 'stopped') this.#remove(slot);
      }
    })();
    return slot.ending;
  }

  async stopSession(sessionId, reason) {
    const slot = this.slots.get(sessionId);
    if (!slot) return false;
    slot.closing = true;
    slot.queue.invalidate(() => true, stopped(reason));
    await slot.channel?.stop(stopped(reason));
    this.#remove(slot);
    return true;
  }

  forgetSession(sessionId) {
    if (!this.slots.has(sessionId)) this.endedTurns.delete(sessionId);
  }

  async stopAll(reason) {
    const results = await Promise.allSettled([...this.slots.keys()].map(id => this.stopSession(id, reason)));
    const failed = results.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
    return results.filter(result => result.value === true).length;
  }

  getSessionStatus(sessionId) {
    const slot = this.slots.get(sessionId);
    return {
      ...getChannelStatus(slot), sessionId, turnId: slot?.turnId ?? null,
      activeSessions: this.slots.size,
      brokerActive: Boolean(slot?.broker?.started && !slot?.broker?.closed),
      brokerStats: slot?.broker?.stats ? { ...slot.broker.stats } : null,
    };
  }

  async dispose() {
    this.disposed = true;
    await this.stopAll('浏览器 worker 池已卸载。');
    this.endedTurns.clear();
  }
}

export class SingleOwnerPool {
  constructor(channelOptions = {}) {
    this.channelOptions = channelOptions;
    this.queue = new SerialQueue();
    this.owner = null;
    this.disposed = false;
    this.endedTurns = new Map();
    this.nativeLocks = new Map();
  }

  async call(sessionId, action, args = {}, options = {}) {
    validateCall(sessionId, options);
    if (this.disposed) throw stopped('电脑 worker 池已卸载。');
    const { turnId, signal } = options;
    this.#checkTurn(sessionId, turnId);
    const config = snapshot(options.config ?? buildComputerWireConfig(DEFAULT_CONFIG));
    const fingerprint = getFixedConfigFingerprint('computer', config);
    return this.queue.push({ sessionId, turnId, signal }, async job => {
      let owner = this.owner;
      if (owner?.ending) await owner.ending;
      checkJob(job);
      this.#checkTurn(sessionId, turnId);
      owner = this.owner;
      if (owner?.channel.stopError) throw owner.channel.stopError;
      if (owner?.channel.state === 'stopping') {
        await owner.channel.stopTask;
        this.#remove(owner);
        owner = this.owner;
      }
      if (owner && (owner.sessionId !== sessionId || owner.fingerprint !== fingerprint || owner.turnId !== turnId)) {
        owner.keepQueue = true;
        await owner.channel.stop(stopped('电脑 worker 正在切换会话、轮次或固定配置。'));
        this.#remove(owner);
        owner = null;
      }
      checkJob(job);
      this.#checkTurn(sessionId, turnId);
      if (!owner) owner = this.#newOwner(sessionId, turnId, fingerprint);
      try {
        const value = await owner.channel.call(action, args, {
          ...options, sessionId, config, beforeSend() { job.dispatched = true; },
        });
        owner.initialized = true;
        return value;
      } finally {
        if (owner.channel.state === 'starting') await owner.channel.stop();
        if (owner.channel.state === 'stopped') this.#remove(owner);
      }
    });
  }

  #newOwner(sessionId, turnId, fingerprint) {
    const owner = { sessionId, turnId, fingerprint };
    owner.channel = new WorkerChannel({ ...this.channelOptions, surface: 'computer', onStopping: reason => {
      if (reason.code === ERROR_CODES.CODEX_COMPUTER_USE_STOPPED) recordTurn(this.nativeLocks, sessionId, turnId);
      if (!owner.keepQueue) {
        this.queue.invalidate(job => job.sessionId === sessionId, reason);
        void owner.channel.stopTask.then(() => this.#remove(owner), () => {});
      }
    } });
    this.owner = owner;
    return owner;
  }

  #remove(owner) { if (this.owner === owner) this.owner = null; }

  #checkTurn(sessionId, turnId) {
    if (this.nativeLocks.get(sessionId)?.has(turnId)) throw nativeStopped();
    if (this.endedTurns.get(sessionId)?.has(turnId)) throw stopped('本轮电脑调用已结束。');
  }

  endTurn(sessionId, turnId) {
    if (!nonEmpty(sessionId) || !nonEmpty(turnId)) return Promise.resolve(emptyTurn());
    recordTurn(this.endedTurns, sessionId, turnId);
    const owner = this.owner;
    const reason = stopped('本轮电脑调用已结束。');
    this.queue.invalidate(job => job.sessionId === sessionId && job.turnId === turnId, reason);
    if (owner?.sessionId !== sessionId || owner.turnId !== turnId) return Promise.resolve(emptyTurn());
    if (owner.ending) return owner.ending;
    owner.keepQueue = true;
    owner.ending = (async () => {
      try {
        return owner.channel.state === 'idle' ? await owner.channel.endTurn(sessionId, turnId) : emptyTurn();
      } finally {
        try { await owner.channel.stop(reason); }
        finally {
          owner.ending = null;
          if (owner.channel.state === 'stopped') this.#remove(owner);
        }
      }
    })();
    return owner.ending;
  }

  async stopSession(sessionId, reason) {
    const error = stopped(reason);
    this.queue.invalidate(job => job.sessionId === sessionId, error);
    const owner = this.owner;
    if (!owner || owner.sessionId !== sessionId) return false;
    owner.keepQueue = false;
    await owner.channel.stop(error);
    this.#remove(owner);
    return true;
  }

  forgetSession(sessionId) {
    if (this.owner?.sessionId === sessionId) return;
    this.endedTurns.delete(sessionId);
    this.nativeLocks.delete(sessionId);
  }

  async stopAll(reason) {
    this.queue.invalidate(() => true, stopped(reason));
    return this.owner ? this.stopSession(this.owner.sessionId, reason) : false;
  }

  release(sessionId, turnId) {
    const owner = this.owner;
    if (owner?.sessionId !== sessionId || owner.turnId !== turnId) return Promise.resolve(false);
    return this.endTurn(sessionId, turnId).then(() => true);
  }

  getStatus() {
    const owner = this.owner;
    return { ...getChannelStatus(owner), owner: owner?.sessionId ?? null, turnId: owner?.turnId ?? null };
  }

  async dispose() {
    this.disposed = true;
    await this.stopAll('电脑 worker 池已卸载。');
    this.endedTurns.clear();
    this.nativeLocks.clear();
  }
}

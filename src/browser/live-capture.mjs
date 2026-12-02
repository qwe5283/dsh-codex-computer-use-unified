import { getImageDimensions, normalizeImageInput } from '../shared/images.mjs';

const PRIORITY = new Set(['action-start', 'action-end', 'handoff', 'status']);
const LIVE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

/** IPC accepts one pending feed at a time. Keep boundaries, coalesce preview. */
export class FeedEmitter {
  constructor(feed = () => true, { timers = globalThis } = {}) {
    this.feed = feed;
    this.timers = timers;
    this.priority = [];
  }

  emit(event) {
    if (this.closed) return;
    if (PRIORITY.has(event.type)) {
      if (this.priority.length === 32) this.priority.shift();
      this.priority.push(event);
    } else if (event.type === 'cursor' && event.frameId && this.preview?.type === 'frame'
      && event.frameId === this.preview.frameId) {
      // A cursor referring to a queued frame must follow it, not replace it.
      this.frameCursor = event;
    } else {
      this.preview = event;
      this.frameCursor = undefined;
    }
    if (!this.retryTimer) this.drain();
  }

  drain() {
    let event;
    let progressed = false;
    while ((event = this.priority[0] ?? this.preview)) {
      try {
        if (this.feed(event) !== false) {
          progressed = true;
          if (this.priority.length) this.priority.shift();
          else {
            this.preview = this.frameCursor;
            this.frameCursor = undefined;
          }
          continue;
        }
      } catch {
        this.close();
        return;
      }
      this.retryTimer = this.timers.setTimeout(() => {
        this.retryTimer = undefined;
        this.drain();
      }, progressed ? 1 : 4);
      this.retryTimer?.unref?.();
      return;
    }
    this.finishFlush?.();
  }

  flushPending(timeoutMs = 40) {
    if (this.closed || (!this.priority.length && !this.preview)) return Promise.resolve();
    return this.flush ??= new Promise(resolve => {
      const timer = this.timers.setTimeout(() => this.finishFlush?.(), timeoutMs);
      timer?.unref?.();
      this.finishFlush = () => {
        this.timers.clearTimeout(timer);
        this.finishFlush = this.flush = undefined;
        resolve();
      };
    });
  }

  discardPreview() {
    this.preview = this.frameCursor = undefined;
  }

  close() {
    this.closed = true;
    if (this.retryTimer) this.timers.clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.discardPreview();
    this.priority.length = 0;
    this.finishFlush?.();
  }
}

const COMMAND_ALIASES = new Map(Object.entries({
  list_browsers: 'browsers_list', get_browser: 'browser_get', get_default_browser: 'browser_get',
  get_browser_for_url: 'browser_get', create_tab: 'tab_new', get_tab: 'tab_get',
  browser_user_claim_tab: 'tab_get', selected_tab: 'tab_get',
  navigate_tab_url: 'tab_goto', navigate_tab_reload: 'tab_reload',
  navigate_tab_back: 'tab_back', navigate_tab_forward: 'tab_forward',
}));
const NAVIGATION = new Set(['tab_goto', 'tab_reload', 'tab_back', 'tab_forward']);
const AX_ACTIONS = new Set(['click', 'drag', 'scroll', 'type_text', 'paste', 'press_key', 'set_value', 'select_text', 'perform_secondary_action']);
const PLAYWRIGHT_MUTATION = /^playwright_(?:locator_)?(?:click|dblclick|fill|press|type|set_checked|check|uncheck|select_option|hover|drag(?:_to)?|scroll(?:_into_view_if_needed)?|set_input_files)$/;

function readPoint(pair) {
  return Array.isArray(pair) && pair.length === 2 && Number.isFinite(pair[0]) && Number.isFinite(pair[1])
    ? { x: pair[0], y: pair[1] } : undefined;
}

function pointer(type, params) {
  if (type.startsWith('playwright_')) {
    const { x, y } = params.position ?? {};
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : readPoint([params.x, params.y]);
  }
  if (type !== 'tab_ax_action') return;
  const { kind, target, from, to } = params.action ?? {};
  if (kind === 'drag') return readPoint(to) ?? readPoint(from);
  if (kind === 'click' || kind === 'scroll') return readPoint(target);
}

const id = value => typeof value === 'string' && value ? value : Number.isSafeInteger(value) ? String(value) : undefined;
const tabKey = (browserId, tabId) => JSON.stringify([browserId, tabId]);
const label = (value, max = 256) => typeof value === 'string'
  ? value.slice(0, max).replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim() || undefined
  : undefined;

function cleanUrl(value) {
  if (typeof value !== 'string' || value.length > 8192) return;
  const url = URL.parse(value);
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) return;
  url.username = url.password = url.search = url.hash = '';
  return url.href.slice(0, 2048);
}

function browserLabel(info) {
  const name = label(info?.name) ?? label(info?.family);
  if (name && /^(?:microsoft[- ]?)?edge$/i.test(name)) return 'Microsoft Edge';
  if (name && /^(?:google[- ]?)?chrome$/i.test(name)) return 'Google Chrome';
  return name;
}

const AX_STATE_HEADER_ESCAPED_RE = /^Browser tab:\s*([^,\r\n]+),\s*Title:\s*"((?:\\.|[^"\\])*)",\s*URL:\s*"((?:\\.|[^"\\])*)"\.?\s*$/;
const AX_STATE_HEADER_LOOSE_RE = /^Browser tab:\s*([^,\r\n]+),\s*Title:\s*"(.*)",\s*URL:\s*"([^"]+)"\.?\s*$/;
const unescapeHeaderQuoted = value => value.replace(/\\(["\\])/g, '$1');

function parseAxStateHeader(summary) {
  const text = typeof summary === 'string' ? summary : typeof summary?.state === 'string' ? summary.state : undefined;
  if (!text) return;
  const firstLine = text.slice(0, 4096).split(/\r?\n/, 1)[0];
  const match = AX_STATE_HEADER_ESCAPED_RE.exec(firstLine) ?? AX_STATE_HEADER_LOOSE_RE.exec(firstLine);
  if (!match) return;
  const tabId = id(match[1].trim());
  const rawTitle = unescapeHeaderQuoted(match[2]);
  const rawUrl = unescapeHeaderQuoted(match[3]);
  return {
    ...(tabId ? { tabId } : {}),
    ...(rawTitle ? { title: rawTitle } : {}),
    ...(rawUrl ? { url: rawUrl } : {}),
  };
}

function screenshotInput(response) {
  const result = response?.result ?? response;
  return result?.screenshot ?? (typeof result === 'string' && !result.startsWith('data:')
    ? { data: result } : result);
}

export class LiveCaptureSession {
  constructor({
    feed, signal, rawBrowserRpc, browserNames = new Map(),
    sessionMemory = { browserName: undefined, tabMeta: new Map() },
    now = () => performance.now(), timers = globalThis,
    minFrameIntervalMs = 500, maxFrameWidth = 1280, maxLiveFrameBytes = 256 * 1024,
    resizeFrame, captureTimeoutMs = 1500,
  } = {}) {
    const normalizedMemory = sessionMemory && typeof sessionMemory === 'object'
      ? (sessionMemory.tabMeta instanceof Map ? sessionMemory : Object.assign(sessionMemory, { tabMeta: new Map() }))
      : { browserName: undefined, tabMeta: new Map() };
    Object.assign(this, { signal, rawBrowserRpc, browserNames, sessionMemory: normalizedMemory,
      now, timers, minFrameIntervalMs, maxFrameWidth, maxLiveFrameBytes, resizeFrame, captureTimeoutMs });
    this.emitter = new FeedEmitter(feed, { timers });
    this.lastCaptureAt = this.lastFrameAt = -Infinity;
    this.droppedOversize = this.actionCount = this.frameCount = 0;
    this.onAbort = () => {
      this.cancelCapture?.();
      this.emitter.discardPreview();
      this.emitter.emit({ type: 'status', status: 'cancelled' });
      this.emitter.finishFlush?.();
    };
    this.signal?.addEventListener('abort', this.onAbort, { once: true });
  }

  get inactive() { return this.closed || this.signal?.aborted; }

  rememberBrowser(info, fallbackId) {
    const browserId = id(info?.id) ?? id(info?.browserId) ?? id(info?.browser_id) ?? fallbackId;
    const name = browserLabel(info);
    if (browserId && name) {
      if (!this.browserNames.has(browserId) && this.browserNames.size >= 64) this.browserNames.delete(this.browserNames.keys().next().value);
      this.browserNames.set(browserId, name);
    }
    return name;
  }

  selectTab({ browserId, tabId, title, url, browser } = {}) {
    if (this.inactive) return;
    const tab_id = id(tabId);
    const browser_id = id(browserId) ?? (this.target?.tab_id === tab_id ? this.target?.browser_id : undefined);
    const name = browser ? this.rememberBrowser(browser, browser_id) : this.browserNames.get(browser_id);
    if (tab_id) {
      const key = tabKey(browser_id, tab_id);
      const tabMeta = this.sessionMemory.tabMeta;
      const remembered = tabMeta.get(key);
      if (this.target?.key !== key) {
        this.emitter.discardPreview();
        this.latestPreview = this.latestCursor = this.liveFrame = this.pendingPoint = undefined;
        this.pageTitle = remembered?.title;
        this.pageUrl = remembered?.url;
        this.browserName = name;
        this.target = { key, browser_id, tab_id };
      } else {
        if (this.pageTitle === undefined && title === undefined && remembered?.title !== undefined) this.pageTitle = remembered.title;
        if (this.pageUrl === undefined && url === undefined && remembered?.url !== undefined) this.pageUrl = remembered.url;
      }
      if (typeof title === 'string') this.pageTitle = label(title);
      if (typeof url === 'string') this.pageUrl = cleanUrl(url);
      if (typeof title === 'string' || typeof url === 'string') {
        if (this.pageTitle || this.pageUrl) {
          if (!tabMeta.has(key) && tabMeta.size >= 64) tabMeta.delete(tabMeta.keys().next().value);
          tabMeta.set(key, {
            ...(this.pageTitle ? { title: this.pageTitle } : {}),
            ...(this.pageUrl ? { url: this.pageUrl } : {}),
          });
        } else {
          tabMeta.delete(key);
        }
      }
    }
    if (name) {
      this.browserName = name;
      this.sessionMemory.browserName = name;
    }
  }

  emitCursor(point) {
    const { width, height } = this.latestPreview ?? {};
    if (!width || !height) {
      this.pendingPoint = point;
      return;
    }
    const { x, y } = point;
    if (x < 0 || x > width || y < 0 || y > height) return;
    this.latestCursor = { x, y, width, height };
    const live = this.liveFrame;
    this.emitter.emit(live ? { type: 'cursor', frameId: live.frameId,
      x: live.width === width ? x : x / width * live.width,
      y: live.height === height ? y : y / height * live.height, width: live.width, height: live.height }
      : { type: 'cursor', ...this.latestCursor });
  }

  recordImage(normalized) {
    if (this.inactive) return;
    const dims = getImageDimensions(normalized.buffer);
    if (!dims) return;
    const { width, height } = dims;
    const { mediaType, bytes } = normalized;
    const preview = { base64: normalized.buffer.toString('base64'), mediaType, width, height, bytes };
    const previous = this.latestPreview;
    this.latestPreview = preview;
    if (previous && (previous.width !== width || previous.height !== height)) this.latestCursor = undefined;
    const time = this.now();
    this.lastCaptureAt = time;

    const fits = frame => frame.width <= this.maxFrameWidth && frame.bytes <= this.maxLiveFrameBytes;
    const oversize = !fits(preview);
    const alignCursor = () => {
      if (!this.inactive && this.latestPreview === preview && this.pendingPoint) {
        const point = this.pendingPoint;
        this.pendingPoint = undefined;
        this.emitCursor(point);
      }
    };
    const publish = (frame, frameDims) => {
      if (this.inactive || this.latestPreview !== preview || this.now() - this.lastFrameAt < this.minFrameIntervalMs) return;
      const live = { frameId: `frame-${++this.frameCount}`, ...frameDims };
      this.liveFrame = live;
      this.lastFrameAt = this.now();
      this.emitter.emit({ type: 'frame', ...live, mediaType: frame.mediaType,
        data: frame === normalized ? preview.base64 : frame.buffer.toString('base64') });
      // The client hides cursors tied to a previous frame ID.
      if (!this.pendingPoint && this.latestCursor) this.emitCursor(this.latestCursor);
    };
    if (!oversize) {
      if (LIVE_TYPES.has(mediaType)) publish(normalized, dims);
    } else if (!this.resizeFrame || time - this.lastFrameAt < this.minFrameIntervalMs) {
      this.droppedOversize++;
    } else {
      return Promise.resolve().then(() => this.resizeFrame({ ...normalized, ...dims }, {
        maxWidth: this.maxFrameWidth, maxBytes: this.maxLiveFrameBytes,
      })).then(value => {
        const frame = normalizeImageInput(value, { maxImageBytes: this.maxLiveFrameBytes });
        const frameDims = getImageDimensions(frame.buffer);
        if (!frameDims || frameDims.width > this.maxFrameWidth || !LIVE_TYPES.has(frame.mediaType)) throw new Error('Invalid resized frame');
        publish(frame, frameDims);
      }).catch(() => { this.droppedOversize++; }).finally(alignCursor);
    }
    alignCursor();
  }

  async recordScreenshot(response) {
    try { await this.recordImage(normalizeImageInput(screenshotInput(response))); } catch { /* best effort */ }
  }

  async captureFrame({ browser_id, tab_id } = this.target ?? {}) {
    const time = this.now();
    if (this.inactive || !browser_id || !tab_id || !this.rawBrowserRpc
      || this.captureInFlight || time - this.lastCaptureAt < this.minFrameIntervalMs) return;
    const currentTarget = this.target;
    this.lastCaptureAt = time;
    this.captureInFlight = true;
    const params = { type: 'tab_screenshot', browser_id, tab_id, client_timeout_ms: this.captureTimeoutMs };
    const response = await new Promise(resolve => {
      const finish = value => {
        this.timers.clearTimeout(timer);
        this.cancelCapture = undefined;
        resolve(value);
      };
      const timer = this.timers.setTimeout(finish, this.captureTimeoutMs);
      timer?.unref?.();
      this.cancelCapture = finish;
      Promise.resolve().then(() => {
        if (!this.inactive) return this.rawBrowserRpc({ method: 'execute', params });
      }).then(result => {
        this.captureInFlight = false;
        finish(result);
      }, () => {
        this.captureInFlight = false;
        finish();
      });
    });
    if (response !== undefined && !this.inactive && this.target === currentTarget) await this.recordScreenshot(response);
  }

  /** Called before browser RPC; the returned observer sees its unmodified outcome. */
  observeRpc(request) {
    const params = request?.params;
    if (this.inactive || request?.method !== 'execute' || typeof params?.type !== 'string') return;
    const type = COMMAND_ALIASES.get(params.type) ?? params.type;
    const action = type === 'tab_ax_action' ? params.action?.kind : type;
    const mutation = type === 'tab_ax_action' ? AX_ACTIONS.has(action) : NAVIGATION.has(type) || PLAYWRIGHT_MUTATION.test(type);
    const boundary = mutation || ['tab_new', 'tab_screenshot', 'tab_ax_get_state'].includes(type) || type.startsWith('playwright_');
    const browserId = id(params.browser_id);
    const tabId = id(params.tab_id);
    const point = pointer(type, params);
    if (tabId && boundary) this.selectTab({ browserId, tabId });
    const actionId = boundary ? `action-${++this.actionCount}` : undefined;
    if (actionId) {
      this.lastAction = action;
      const app = this.browserNames.get(browserId) ?? this.browserName ?? this.sessionMemory.browserName
        ?? (this.browserNames.size === 1 ? this.browserNames.values().next().value : undefined);
      this.emitter.emit({ type: 'action-start', actionId, action, ...(app ? { app } : {}) });
    }
    const target = tabId && boundary ? this.target : undefined;
    return async ({ result, error, failed }) => {
      let status = failed || result?.ok === false ? 'failed' : 'completed';
      try {
        if (this.inactive || status !== 'completed') return;
        const summary = result?.result ?? result;
        if (type === 'browsers_list') {
          const list = summary?.browsers ?? summary;
          if (Array.isArray(list)) {
            for (const info of list) this.rememberBrowser(info);
            if (!this.target && list.length === 1) {
              const onlyName = browserLabel(list[0]);
              if (onlyName) {
                this.browserName = onlyName;
                this.sessionMemory.browserName = onlyName;
              }
            }
          }
        } else if (type === 'browser_get') {
          const name = this.rememberBrowser(summary?.browser ?? summary, browserId ?? id(params.id));
          if (name) {
            this.sessionMemory.browserName = name;
            if (!this.target) this.browserName = name;
          }
        } else if (type.startsWith('tab_') && (!target || target === this.target)) {
          const tab = summary?.tab ?? summary;
          const header = type === 'tab_ax_get_state' ? parseAxStateHeader(summary) : undefined;
          this.selectTab({
            browserId: browserId ?? id(tab?.browser_id ?? tab?.browserId),
            tabId: tabId ?? id(tab?.id ?? tab?.tab_id) ?? header?.tabId,
            title: tab?.title ?? header?.title ?? (NAVIGATION.has(type) ? '' : undefined),
            url: tab?.url ?? header?.url ?? (type === 'tab_goto' ? params.url : NAVIGATION.has(type) ? '' : undefined),
          });
        }
        if (target && target !== this.target) return;
        if (point) {
          this.pendingPoint = undefined;
          this.emitCursor(point);
        }
        if (type === 'tab_screenshot' || type === 'tab_ax_get_state') await this.recordScreenshot(result);
        else if (mutation && target) await this.captureFrame(target);
      } finally {
        if (this.signal?.aborted || error?.name === 'AbortError') status = 'cancelled';
        if (actionId && !this.closed) this.emitter.emit({ type: 'action-end', actionId, status });
      }
    };
  }

  preview() {
    const browserName = this.browserName ?? this.sessionMemory.browserName
      ?? (this.browserNames.size === 1 ? this.browserNames.values().next().value : undefined);
    const { pageTitle, pageUrl, lastAction, latestCursor: cursor, latestPreview: frame } = this;
    if (!browserName && !pageTitle && !pageUrl && !lastAction && !cursor && !frame) return;
    return { ...(browserName ? { browserName } : {}), ...(pageTitle ? { pageTitle } : {}),
      ...(pageUrl ? { pageUrl } : {}), ...(lastAction ? { lastAction } : {}),
      ...(cursor ? { cursor } : {}), ...(frame ? { frame } : {}) };
  }

  close() {
    this.closed = true;
    this.cancelCapture?.();
    this.signal?.removeEventListener('abort', this.onAbort);
    this.emitter.close();
  }
}

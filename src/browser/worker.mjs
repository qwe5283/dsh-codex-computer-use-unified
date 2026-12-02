import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { types } from 'node:util';
import { discoverBrowserDesktop } from '../shared/discovery.mjs';
import { BrowserUseError, ERROR_CODES, FAILURE_STAGES, OUTCOMES, UnifiedError, describeBrowserError } from '../shared/errors.mjs';
import { createWorkerProtocol } from '../shared/ipc.mjs';
import { createBrowserCua, decorateTab, listBrowserOpenTabs } from './browser-cua.mjs';
import { LiveCaptureSession } from './live-capture.mjs';
import { DEFAULT_CODEX_APP_VERSION, NodeReplAdapter, truncateText } from './node-repl-adapter.mjs';
import { ReplEvaluator, formatConsoleArgs, unwrapDisplayBridgeArg } from './repl-eval.mjs';

async function loadBrowserModules(runtime) {
  try {
    const [browserService, browserClient] = await Promise.all([
      import(pathToFileURL(runtime.serviceEntry).href),
      import(pathToFileURL(runtime.clientEntry).href),
    ]);
    if (typeof browserService.handleRpc !== 'function' || typeof browserClient.setupBrowserRuntime !== 'function') {
      throw new Error('@oai/browser-desktop 缺少所需的 service 或 client 导出。');
    }
    return { browserService, browserClient };
  } catch (cause) {
    throw new BrowserUseError('加载 @oai/browser-desktop 模块失败。', { code: ERROR_CODES.RUNTIME_DISCOVERY_FAILED, cause });
  }
}

/**
 * Documentation clip ceiling. Kept in sync with `MAX_OUTPUT_CHAR_BUDGET` in
 * `node-repl-adapter.mjs` so the native `control-chrome/SKILL.md` contract
 * (`nodeRepl.write(await browser.documentation())` must arrive complete on the first connection)
 * also holds for the `codex_browser_setup` documentation payload.
 */
const MAX_DOCUMENTATION_CHARS = 160_000;

const clipDoc = text => (typeof text === 'string' ? truncateText(text, MAX_DOCUMENTATION_CHARS) : null);

/**
 * Losslessly normalize any runtime value into strict JSON accepted by `src/shared/ipc.mjs`
 * (`isJson`), without truncating long strings (e.g., 160 KB docs) or redacting base64 payloads.
 */
export function toStrictJson(value, ancestors = new Set()) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return value;
  }
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol') {
    return undefined;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'bigint') {
    return `${value}n`;
  }
  if (ArrayBuffer.isView(value) || types.isAnyArrayBuffer(value)) {
    return `[Binary ${value.byteLength} bytes]`;
  }
  if (value instanceof Date || types.isDate(value)) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }
  if (value instanceof URL || (Object.prototype.toString.call(value) === '[object URL]' && typeof value.href === 'string')) {
    return value.href;
  }
  if (typeof value !== 'object') {
    return undefined;
  }
  if (ancestors.has(value)) {
    return '[Circular]';
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return Array.from(value, item => {
        const normalized = toStrictJson(item, ancestors);
        return normalized === undefined ? null : normalized;
      });
    }
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      const normalized = toStrictJson(v, ancestors);
      if (normalized === undefined) continue;
      if (k === '__proto__') {
        Object.defineProperty(out, k, { value: normalized, enumerable: true, writable: true, configurable: true });
      } else {
        out[k] = normalized;
      }
    }
    return out;
  } finally {
    ancestors.delete(value);
  }
}

/**
 * The only native module `codex_browser_js` may dynamically import: the Chrome/Edge
 * `browser-client.mjs` entry of the locally installed (or mirrored) Codex `chrome` plugin.
 */
const NATIVE_BROWSER_CLIENT_SUFFIX = '/scripts/browser-client.mjs';
const WINDOWS_DRIVE_PATH_RE = /^[a-z]:\//i;
const MODULE_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

/**
 * Normalize a dynamic-import specifier to a POSIX-style absolute path, or `null` when it is not a
 * whitelistable module location (relative path, `..` traversal, bare/`node:`/`data:`/`http:` URL).
 *
 * Accepted inputs: Windows absolute paths (`C:\dir\x.mjs`), POSIX absolute paths (`/dir/x.mjs`) and
 * `file:///` URLs. Backslashes are unified to `/` and comparisons are case-insensitive.
 */
export function normalizeModuleSpecifier(specifier) {
  if (typeof specifier !== 'string') return null;
  const raw = specifier.trim();
  if (!raw) return null;
  // Reject traversal before URL parsing resolves `..` away, so both raw paths and file URLs fail closed.
  if (raw.replace(/\\/g, '/').split('/').includes('..')) return null;
  let filePath = raw;
  if (/^file:\/\//i.test(raw)) {
    try {
      filePath = fileURLToPath(raw);
    } catch {
      return null;
    }
  } else if (MODULE_SCHEME_RE.test(raw) && !WINDOWS_DRIVE_PATH_RE.test(raw.replace(/\\/g, '/'))) {
    // `node:fs`, `data:...`, `https://...`, `file:relative` and every other non-path scheme.
    return null;
  }
  const unified = filePath.replace(/\\/g, '/');
  if (!WINDOWS_DRIVE_PATH_RE.test(unified) && !unified.startsWith('/')) return null;
  if (unified.split('/').includes('..')) return null;
  return unified;
}

/**
 * Controlled module loader for the browser `node:repl`.
 *
 * The native `control-chrome/SKILL.md` flow starts with
 * `const { setupBrowserRuntime } = await import("<plugin root>/scripts/browser-client.mjs")`.
 * Instead of touching the filesystem (the mirror only ships a comment-only placeholder stub) this
 * resolver hands back a frozen facade whose `setupBrowserRuntime()` returns the *already
 * initialized* worker agent, so `decorateTab`, `NodeReplAdapter`, `BrowserAccessBroker` grants and
 * `LiveCaptureSession` stay exactly as they are. Everything else is rejected as a security error.
 */
export function createNativeBrowserImportResolver({ getAgent, clientEntry }) {
  const allowedEntry = normalizeModuleSpecifier(clientEntry)?.toLowerCase() ?? null;
  return function resolveNativeBrowserModule(specifier) {
    const normalized = normalizeModuleSpecifier(specifier);
    const key = normalized?.toLowerCase() ?? null;
    if (key && (key === allowedEntry || key.endsWith(NATIVE_BROWSER_CLIENT_SUFFIX))) {
      // Arguments are intentionally ignored: the session agent is initialized once, with `decorateTab`
      // and the controlled NodeReplAdapter already installed; `globalThis.nodeRepl` is never replaced.
      return Object.freeze({ setupBrowserRuntime: async () => getAgent() });
    }
    throw new BrowserUseError(
      `拒绝在 codex_browser_js 中导入非白名单模块 ${JSON.stringify(typeof specifier === 'string' ? specifier : String(specifier))}：仅允许原生 control-chrome 的 <plugin root>/scripts/browser-client.mjs。`,
      { code: ERROR_CODES.INVALID_ARGUMENT },
    );
  };
}

export function startBrowserWorker({
  discover = discoverBrowserDesktop, load = loadBrowserModules, transport, exit, timers,
  captureMainConsole = false,
} = {}) {
  const callContext = new AsyncLocalStorage();
  let runtime, adapter, agent, evaluator, initializing, releasing;
  let codexAppVersion;
  let restoreConsole;
  const browserNames = new Map();
  const sessionMemory = { browserName: undefined, tabMeta: new Map() };

  // Native displayBridge logs in the worker's main realm, not in the REPL context.
  if (captureMainConsole) {
    const original = { log: console.log, info: console.info, warn: console.warn, error: console.error };
    for (const [method, prefix] of Object.entries({ log: '', info: '', warn: '[warn]', error: '[error]' })) {
      console[method] = (...args) => {
        if (!adapter?.activeCollector || callContext.getStore()?.collector !== adapter.activeCollector) {
          if (method === 'error') original.error.apply(console, args);
          return;
        }
        const text = (!prefix && args.length === 1 ? unwrapDisplayBridgeArg(args[0]) : null) ?? formatConsoleArgs(args);
        if (!/ExperimentalWarning:\s*WASI is an experimental feature/i.test(text)) {
          adapter.recordOutput(prefix ? `${prefix} ${text}` : text);
        }
      };
    }
    restoreConsole = () => Object.assign(console, original);
  }

  const liveCapture = () => callContext.getStore()?.capture;
  const recordMark = async (mark, handoff = false) => {
    const call = callContext.getStore();
    if (!call?.collector || call.collector !== adapter?.activeCollector || call.signal.aborted) return;
    call.capture.selectTab(mark);
    if (!handoff) {
      call.deliverables.set(mark.tabId, mark);
      return;
    }
    call.handoff = mark;
    const { reason, detail } = mark;
    const feedDetail = detail?.slice(0, 512).replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim();
    call.capture.emitter.emit({ type: 'handoff', stage: 'waiting', reason, ...(feedDetail ? { detail: feedDetail } : {}) });
    // Explicit marks may capture; fail-closed elicitation never starts another RPC.
    if (mark.tabId) await call.capture.captureFrame();
  };

  async function initialize({ config, accessEnv, sessionId, turnId, callId }, signal) {
    runtime = await discover(config);
    signal.throwIfAborted();
    const { browserService, browserClient } = await load(runtime);
    signal.throwIfAborted();
    codexAppVersion = runtime.codexAppVersion || DEFAULT_CODEX_APP_VERSION;
    try {
      adapter = new NodeReplAdapter({
        browserService, accessEnv, availableBackends: config.availableBackends, codexAppVersion,
        accessibilityWasmPath: runtime.accessibilityWasmPath,
        onElicitation: request => {
          const call = callContext.getStore();
          return !call || call.capturingPreview ? { action: 'cancel' } : call.elicit(request);
        },
        onUnsupportedElicitation: kind => {
          if (callContext.getStore()?.capturingPreview || (kind !== 'browser_auth' && kind !== 'browser_email_otp')) return;
          return recordMark({ kind: 'user-action-required', reason: 'authentication',
            detail: kind === 'browser_email_otp' ? '在浏览器中手动完成邮箱验证码验证。' : '在浏览器中手动完成登录。' }, true);
        },
        onRpc: request => {
          const call = callContext.getStore();
          if (call && !call.capturingPreview) call.rpcCount = (call.rpcCount ?? 0) + 1;
          return liveCapture()?.observeRpc(request);
        },
        onImageRecorded: image => liveCapture()?.recordImage(image),
        assertCallActive: () => callContext.getStore()?.signal.throwIfAborted(),
      });
      await adapter.install();
      signal.throwIfAborted();
      adapter.setTurnMeta({ sessionId, turnId, callId });

      const tabDeps = {
        write: value => adapter.recordOutput(typeof value === 'string' ? value : JSON.stringify(value, null, 2)),
        emitImage: image => adapter.recordImage(image),
        onAutoEmit: value => adapter.markAutoEmitted(value),
        onDeliverable: mark => recordMark(mark),
        onHandoff: mark => recordMark(mark, true),
        onTabSelected: summary => liveCapture()?.selectTab(summary),
      };
      agent = await browserClient.setupBrowserRuntime({ environment: 'codex-app', decorateTab: tab => decorateTab(tab, tabDeps) });
      signal.throwIfAborted();
      evaluator = new ReplEvaluator({
        agent, cua: createBrowserCua({ agent, ...tabDeps }), sandboxNodeRepl: adapter.createSandboxNodeRepl(),
        onLog: text => adapter.recordOutput(text),
        onImplicitImage: buf => adapter.recordImage(buf),
        shouldSuppressResult: value => adapter.wasAutoEmitted(value),
        // Native `control-chrome/SKILL.md` bootstraps with
        // `await import("<plugin root>/scripts/browser-client.mjs")`; the whitelisted resolver reuses
        // this worker's already-decorated agent instead of loading a second runtime.
        importResolver: createNativeBrowserImportResolver({ getAgent: () => agent, clientEntry: runtime.clientEntry }),
      });
    } catch (error) {
      signal.throwIfAborted();
      throw describeBrowserError(error, FAILURE_STAGES.NODE_REPL_ADAPTER);
    }
  }

  function releaseRuntime() {
    return releasing ??= (async () => {
      evaluator?.close();
      await adapter?.dispose();
      browserNames.clear();
      sessionMemory.browserName = undefined;
      sessionMemory.tabMeta.clear();
      evaluator = adapter = agent = undefined;
    })();
  }

  async function ensureInitialized(request, signal) {
    const ready = initializing ??= initialize(request, signal);
    try {
      await ready;
    } catch (error) {
      if (!signal.aborted) {
        try {
          await releaseRuntime();
          if (!signal.aborted) initializing = releasing = undefined;
        } catch (cause) {
          throw new BrowserUseError('无法清理初始化失败的浏览器运行时。', { code: ERROR_CODES.NODE_REPL_ADAPTER_FAILED, cause });
        }
      }
      throw error;
    }
    signal.throwIfAborted();
    adapter.setTurnMeta(request);
  }

  async function handleSetup(request) {
    const args = request.args || {};
    const rawBrowsers = await agent.browsers.list();
    const handleCache = new Map();

    const browsers = await Promise.all(rawBrowsers.map(async info => {
      try {
        const handle = await agent.browsers.get(info.id);
        handleCache.set(String(info.id), handle);
        const openTabs = await listBrowserOpenTabs(handle);
        return toStrictJson({ ...info, open_tabs: openTabs });
      } catch {
        return toStrictJson({ ...info, open_tabs: [] });
      }
    }));

    let documentation = null;
    let documentationSource = null;
    let documentationError = null;

    if (typeof args.doc_name === 'string' && args.doc_name.trim()) {
      try {
        documentation = clipDoc(await agent.documentation.get(args.doc_name.trim()));
        documentationSource = `agent.documentation.get(${JSON.stringify(args.doc_name.trim())})`;
      } catch (error) {
        documentationError = error.message;
      }
    } else if (args.include_docs === true) {
      let targetBrowserId = typeof args.browser_id === 'string' && args.browser_id.trim()
        ? args.browser_id.trim()
        : null;
      if (!targetBrowserId && browsers.length === 1) {
        targetBrowserId = browsers[0].id;
      }
      if (targetBrowserId) {
        try {
          const browserHandle = handleCache.get(String(targetBrowserId)) ?? await agent.browsers.get(targetBrowserId);
          documentation = clipDoc(await browserHandle.documentation());
          documentationSource = `browser(${targetBrowserId}).documentation()`;
        } catch (error) {
          documentationError = error.message;
        }
      } else if (browsers.length === 0) {
        try {
          documentation = clipDoc(await agent.documentation.get('api-use-behavior'));
          documentationSource = 'agent.documentation.get("api-use-behavior")';
        } catch (error) {
          documentationError = error.message;
        }
      }
    }

    const availableBackends = adapter.env.BROWSER_USE_AVAILABLE_BACKENDS;
    return toStrictJson({
      initialized: true,
      runtime_version: runtime.version ?? null,
      runtime_source: runtime.source ?? null,
      codex_app_version: codexAppVersion ?? null,
      available_backends: availableBackends ?? '',
      ax_enabled: true,
      browsers,
      live_browser_verified: browsers.length > 0,
      documentation_source: documentationSource,
      documentation,
      ...(documentationError ? { documentation_error: documentationError } : {}),
      quick_start: [
        '// === 速查（优先使用 cua + AX 树，单次调用尽量合并操作与状态读取）===',
        '// 1. 接管用户已打开标签页（自动命名会话、claimTab 并输出带数字编号的初始 AX 树）：',
        'const tab = await cua.getTab(tabId, { browser: "1", sessionName: "🔎 任务名" });',
        '//    或新建标签页并导航（自动准备 AX 树并输出初始 AX 树）：',
        'const tab = await cua.createBrowserTab("1", "https://example.com", { sessionName: "🔎 任务名" });',
        '// 2. 合并动作 + 状态读取（内置稳定等待与增量 diff，无需 setTimeout，勿拆成两次工具调用）：',
        'await tab.click(10);',
        'await tab.getAXState(); // 自动输出增量 AX diff；需全量树传 { disableDiffing: true }；不发射传 { emit: false }',
        '// 3. 输入与提交（AX 树末尾 `The focused UI element is <id> container` 可直接粘贴/输入）：',
        'await tab.paste(185, "要输入的内容"); // 也可传 null 使用当前焦点；或 tab.typeText(idx, text) / tab.setValue(idx, val) / tab.pressKey(null, "Return")',
        'await tab.click(196);',
        'await tab.getAXState();',
        '// 4. 任务完成需保留页面时标记交付物（需用户接手登录/验证时用 tab.markHandoff()）：',
        'await tab.markDeliverable();',
        '// === 常见易错点 ===',
        '// - tab.getAXState() / tab.click() / tab.paste() 是 tab.ax 的直接封装，与 tab.ax.write() 等价；tab.ax.get("state"|"screenshot"|"both") 参数是模式名，不接受元素编号。',
        '// - tab.playwright 是对象属性而非函数（如 tab.playwright.locator(...)、tab.playwright.evaluate(...)、tab.playwright.domSnapshot()），不要调用 tab.playwright()。',
        '// - 仅在需要视觉核对或 AX 不可用时再调用 await tab.getScreenshot()（自动保存为 DSH 图片附件）或 tab.playwright。',
        '// - REPL 支持跨调用重声明顶层 const/let；常规 AX 任务直接操作即可，无需再调 codex_browser_setup 查文档。',
      ].join('\n'),
      note: browsers.length > 0
        ? `已初始化 Browser Runtime（已启用 Tab.ax 无障碍树模式）并发现 ${browsers.length} 个可用浏览器 backend（已附带各浏览器 open_tabs 摘要）。请在 codex_browser_js 中优先使用 cua.getTab / cua.createBrowserTab 与 AX 编号操作；切勿在未授权时接管用户既有标签页。`
        : availableBackends === ''
          ? '已使用空 backend（BROWSER_USE_AVAILABLE_BACKENDS=""）完成直嵌初始化与 Browser Access 校验；当前未连接真实浏览器。'
          : '已初始化 Browser Runtime，但未发现可用外部浏览器 backend。请确认目标浏览器（如 Edge）已打开、ChatGPT 扩展已启用且 com.openai.codexextension 正常工作。',
    });
  }

  async function handleJs({ args }, call) {
    if (args.reset_repl === true) evaluator.reset();
    call.rpcCount = 0;
    const capture = call.capture = new LiveCaptureSession({
      feed: call.feed, signal: call.signal, browserNames, sessionMemory, timers,
      // Preview RPCs suppress approval prompts and bypass the client display hooks.
      rawBrowserRpc: request => callContext.run({ signal: call.signal, capturingPreview: true },
        () => adapter.rawBrowserRpc(request)),
    });
    capture.emitter.emit({ type: 'status', status: 'running' });
    call.collector = adapter.beginExecution();
    let evalOutcome, hookSummary;
    let evaluated = false;
    let evalError;
    try {
      try {
        evalOutcome = await evaluator.evaluate(args.code, { signal: call.signal });
        evaluated = true;
      } catch (error) {
        evalError = error;
      }
      call.signal.throwIfAborted();
      hookSummary = await adapter.runAfterSubmittedCodeHooks();
    } finally {
      adapter.endExecution();
      try {
        if (!call.signal.aborted) await capture.emitter.flushPending();
      } finally {
        capture.close();
      }
    }
    if (!evaluated) {
      const described = describeBrowserError(evalError);
      if (call.rpcCount === 0 && !(evalError instanceof UnifiedError) && evalError?.outcome === undefined
        && described.stage === FAILURE_STAGES.BACKEND_COMMAND && described.code !== ERROR_CODES.ACTION_OUTCOME_UNKNOWN
        && described.outcome === OUTCOMES.UNKNOWN) {
        described.outcome = OUTCOMES.NOT_EXECUTED;
      }
      throw described;
    }
    const preview = capture.preview();
    const collected = call.collector;
    return {
      ok: true,
      has_result: evalOutcome.hasValue,
      ...(evalOutcome.hasValue ? { result: evalOutcome.value } : {}),
      ...(evalOutcome.truncated ? { result_truncated: true } : {}),
      outputs: collected.outputs,
      ...(collected.outputsTruncated ? { outputs_truncated: true } : {}),
      notifications: collected.notifications,
      ...(Object.keys(collected.responseMeta).length > 0 ? { response_meta: collected.responseMeta } : {}),
      screenshots: collected.screenshots,
      ...(collected.screenshotsDropped > 0 ? { screenshots_dropped: collected.screenshotsDropped } : {}),
      ...(hookSummary.errors.length > 0 ? { hook_warnings: hookSummary.errors } : {}),
      ...(call.handoff ? { handoff: call.handoff } : {}),
      ...(call.deliverables.size ? { deliverables: [...call.deliverables.values()] } : {}),
      ...(preview ? { _cxu_preview: preview } : {}),
    };
  }

  return createWorkerProtocol('browser', {
    transport, exit, timers,
    onCall(request, hooks) {
      return callContext.run({ ...hooks, deliverables: new Map(), rpcCount: 0 }, async () => {
        if (request.action === 'js' && (typeof request.args.code !== 'string' || !request.args.code.trim())) {
          throw new BrowserUseError('codex_browser_js 需要提供非空的 code 参数。', { code: ERROR_CODES.INVALID_ARGUMENT });
        }
        try {
          await ensureInitialized(request, hooks.signal);
          const result = await (request.action === 'setup' ? handleSetup(request) : handleJs(request, callContext.getStore()));
          return toStrictJson(result) ?? null;
        } catch (error) {
          throw describeBrowserError(error);
        }
      });
    },
    onTurnEnded: request => adapter?.runTurnEnded(request) ?? { ran: 0, errors: [] },
    async onShutdown() {
      await initializing?.catch(() => {});
      try {
        await releaseRuntime();
      } finally {
        restoreConsole?.();
      }
    },
  });
}

if (import.meta.main && process.send) startBrowserWorker({ captureMainConsole: true });

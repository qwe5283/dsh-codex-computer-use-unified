import { randomUUID } from 'node:crypto';
import { UnifiedError, ERROR_CODES, OUTCOMES, isNativeStop, describeNativeError } from '../shared/errors.mjs';
import { assertNotSensitiveApp } from '../shared/security-policy.mjs';

export const READ_ACTIONS = ['list_windows', 'list_apps', 'get_window_state'];
export const INPUT_ACTIONS = ['launch_app', 'click', 'press_key', 'type_text', 'paste', 'scroll', 'set_value', 'drag', 'perform_secondary_action', 'activate_window'];
export const TEXT_MODES = ['none', 'focus', 'tree'];

function assert(ok, message) {
  if (!ok) throw new UnifiedError(message, { code: ERROR_CODES.INVALID_ARGUMENT, outcome: OUTCOMES.NOT_EXECUTED });
}

function number(value, label) {
  assert(Number.isFinite(value), `${label} 必须是有限数值。`);
  return value;
}

function integer(value, label) {
  assert(Number.isSafeInteger(value) && value >= 0, `${label} 必须是非负整数。`);
  return value;
}

function text(value, label, allowEmpty = false) {
  assert(typeof value === 'string' && (allowEmpty || value.trim().length > 0) && value.length <= 100000,
    `${label} 必须是有效文本，最长 100000 字符。`);
  return value;
}

function textMode(options = {}) {
  if (options.text_mode !== undefined) {
    assert(TEXT_MODES.includes(options.text_mode), 'text_mode 必须是 none、focus 或 tree。');
    return options.text_mode;
  }
  if (options.include_text === true) return 'tree';
  if (options.include_text === false) return 'none';
  return 'focus';
}

function checkCaptureOptions(options) {
  assert(options.include_screenshot !== false || textMode(options) !== 'none', 'include_screenshot 和 include_text 不能同时为 false。');
}

function normalizedQuery(value) {
  if (value === undefined) return '';
  assert(typeof value === 'string' && value.length <= 1000, 'query 必须是最长 1000 字符的字符串。');
  return value.trim().toLowerCase();
}

function listNote(nativeCount, filteredCount, query) {
  return nativeCount >= 40 || (query && filteredCount === 0)
    ? '原生列表可能截断为 40 条；可直接传明确的 .exe 路径或进程名启动，也可用 query 调整筛选。'
    : undefined;
}

function filterTree(tree, query, focus = false) {
  if (typeof tree !== 'string') return tree;
  let lines = tree.split(/\r?\n/);
  if (query) lines = lines.filter(line => line.toLowerCase().includes(query));
  if (focus && !query) lines = lines.filter(line => /(?:edit|input|text|button|check|combo|list|link|menu|tab|slider|spin|document|focused|editable|settable)/i.test(line));
  return lines.join('\n');
}

function clipText(value, bytes) {
  if (typeof value !== 'string' || Buffer.byteLength(value) <= bytes) return value;
  return `${Buffer.from(value).subarray(0, bytes - 4).toString('utf8').replace(/\uFFFD$/, '')}…`;
}

function projectState(state, options) {
  const mode = textMode(options);
  const query = normalizedQuery(options.query);
  if (mode === 'tree' && !query) return state;
  if (!state.accessibility) return state;
  if (mode === 'none') {
    const { accessibility, ...rest } = state;
    return rest;
  }
  if (mode === 'focus') {
    const { tree, focused_element: focused } = state.accessibility;
    const accessibility = {
      ...(typeof tree === 'string' ? { tree: clipText(filterTree(tree, query, true), 950) } : {}),
      ...(typeof focused === 'string' ? { focused_element: clipText(focused, 300) } : {}),
      note: '完整控件树可用 text_mode: tree，或传 query 筛选。',
    };
    return { ...state, accessibility };
  }
  return { ...state, accessibility: { ...state.accessibility, tree: filterTree(state.accessibility.tree, query) } };
}

function explicitlyNotSettable(accessibility, index) {
  for (const key of ['elements', 'controls', 'items', 'nodes']) {
    const values = accessibility?.[key];
    if (!Array.isArray(values)) continue;
    const element = values.find(item => item?.index === index || item?.element_index === index || item?.id === index);
    if (element && (element.settable === false || element.editable === false || element.can_set_value === false)) return true;
  }
  if (typeof accessibility?.tree !== 'string') return false;
  const line = accessibility.tree.split(/\r?\n/).find(item => new RegExp(`^\\s*${index}(?:\\s|:)`).test(item));
  if (!line) return false;
  if (/settable\s*[:=]\s*false|editable\s*[:=]\s*false|read[ -]?only/i.test(line)) return true;
  return /\b(?:button|checkbox|radio|menuitem|link)\b/i.test(line) && !/\b(?:edit|editable|settable)\b/i.test(line);
}

/** One native desktop and one observation bound to its owner. */
export class ComputerController {
  constructor(sky, { allowedApps = [], observationTtlMs = 120000, now = Date.now, capabilities = sky?.capabilities } = {}) {
    assert(Array.isArray(allowedApps) && allowedApps.every(app => typeof app === 'string'), 'allowedApps 必须是应用标识数组。');
    assert(Number.isFinite(observationTtlMs) && observationTtlMs >= 1000 && observationTtlMs <= 600000,
      'observationTtlMs 应在 1000–600000 毫秒之间。');
    this.sky = sky;
    this.allowedApps = new Set(allowedApps);
    this.ttl = observationTtlMs;
    this.now = now;
    this.capabilities = capabilities ?? {
      protocol: typeof sky?.select_text === 'function' ? 'window3' : 'window2',
      paste: typeof sky?.paste === 'function',
      disable_diff: typeof sky?.select_text === 'function',
      get_window: typeof sky?.get_window === 'function',
    };
    this.observation = null;
  }

  allowed(app) { return !this.allowedApps.size || this.allowedApps.has(app); }

  checkWindow(window) {
    assert(this.allowed(window.app), '目标应用不在插件配置的 allowedApps 中。');
    assert(!/LockApp\.exe/i.test(window.app), 'Windows 桌面已锁定，请先解锁。');
    assertNotSensitiveApp(window);
    return window;
  }

  async window(id) {
    integer(id, 'window_id');
    if (typeof this.sky.get_window === 'function') {
      let response;
      try { response = await this.sky.get_window({ id }); }
      catch (error) { if (isNativeStop(error)) throw error; }
      const window = response?.window ?? response;
      if (window?.id === id && typeof window.app === 'string') return this.checkWindow(window);
    }
    const candidates = (await this.sky.list_windows()).filter(window => window.id === id);
    assert(candidates.length === 1, '目标窗口已关闭或无法唯一确定，请重新 list_windows。');
    return this.checkWindow(candidates[0]);
  }

  async capture(owner, window, options = {}, signal) {
    signal?.throwIfAborted();
    checkCaptureOptions(options);
    this.observation = null;
    const mode = textMode(options);
    const input = {
      window, include_screenshot: options.include_screenshot !== false, include_text: mode !== 'none',
    };
    if (options.disable_diff !== undefined) {
      assert(typeof options.disable_diff === 'boolean', 'disable_diff 必须是布尔值。');
      assert(this.capabilities.disable_diff === true, '当前 Window2 运行时不支持 disable_diff。');
      input.disable_diff = options.disable_diff;
    }
    const state = await this.sky.get_window_state(input);
    signal?.throwIfAborted();
    assert(state.window?.id === window.id && state.window.app === window.app
      && (window.owner === undefined || state.window.owner === window.owner), '窗口身份已改变，请重新观察。');
    this.checkWindow(state.window);
    const id = randomUUID();
    this.observation = { id, owner, state, time: this.now() };
    return { ...projectState(state, options), observation_id: id, expires_in_ms: this.ttl };
  }

  async execute(action, args, owner, signal) {
    try {
      signal?.throwIfAborted();
      return await this.#execute(action, args, owner, signal);
    } catch (error) {
      if (isNativeStop(error)) this.observation = null;
      throw describeNativeError(error);
    }
  }

  async #execute(action, args, owner, signal) {
    text(owner, '会话标识');
    assert(args && typeof args === 'object' && !Array.isArray(args), '参数必须是对象。');
    if (action === 'list_windows') {
      const native = await this.sky.list_windows();
      const query = normalizedQuery(args.query);
      const windows = native.filter(window => this.allowed(window.app)
        && (!query || `${window.app ?? ''}\n${window.title ?? ''}`.toLowerCase().includes(query)));
      const note = listNote(native.length, windows.length, query);
      return { windows, ...(note ? { note } : {}) };
    }
    if (action === 'list_apps') {
      const native = await this.sky.list_apps();
      const query = normalizedQuery(args.query);
      const apps = native.filter(app => this.allowed(app.id)
        && (!query || `${app.id ?? ''}\n${app.displayName ?? ''}`.toLowerCase().includes(query)));
      const note = listNote(native.length, apps.length, query);
      return { apps, ...(note ? { note } : {}) };
    }
    if (action === 'get_window_state') {
      checkCaptureOptions(args);
      return this.capture(owner, await this.window(args.window_id), args, signal);
    }
    assert(INPUT_ACTIONS.includes(action), '不支持的 computer use 操作。');
    if (action === 'launch_app') {
      const app = text(args.app, 'app');
      assert(this.allowed(app), '目标应用不在 allowedApps 中。');
      assert(!/LockApp\.exe/i.test(app), '不能启动锁屏应用。');
      assertNotSensitiveApp({ app });
      return this.#perform(action, { app }, async () => ({
        windows: (await this.sky.list_windows()).filter(window => this.allowed(window.app)),
        next: '从返回窗口中选择目标，再调用 get_window_state。',
      }), signal);
    }

    checkCaptureOptions(args);
    if (args.disable_diff !== undefined) {
      assert(typeof args.disable_diff === 'boolean', 'disable_diff 必须是布尔值。');
      assert(this.capabilities.disable_diff === true, '当前 Window2 运行时不支持 disable_diff。');
    }
    const observation = this.observation;
    assert(observation && observation.owner === owner && observation.id === args.observation_id,
      '观察已失效或属于其他会话，请先 get_window_state。');
    assert(this.now() - observation.time <= this.ttl, '观察已过期，请先 get_window_state。');
    const window = observation.state.window;
    const current = await this.window(window.id);
    assert(current.app === window.app && (window.owner === undefined || current.owner === window.owner),
      '窗口所属应用已经改变，请重新观察。');
    assert(this.observation === observation, '观察已失效，请先 get_window_state。');
    assert(this.now() - observation.time <= this.ttl, '观察已过期，请先 get_window_state。');
    const input = { window: current };
    const element = () => {
      assert(observation.state.accessibility, '当前观察没有控件信息，请使用 include_text=true 重新观察。');
      return integer(args.element_index, 'element_index');
    };
    const screenshot = () => {
      const shot = observation.state.screenshots?.find(shot => shot.id === args.screenshot_id);
      assert(shot, '坐标操作必须使用本次观察返回的 screenshot_id。');
      input.screenshotId = shot.id;
      return shot;
    };
    const point = (x, y, shot) => {
      number(x, 'x');
      number(y, 'y');
      assert(x >= 0 && y >= 0 && (shot.width == null || x < shot.width) && (shot.height == null || y < shot.height),
        '坐标超出截图范围，请使用原始截图尺寸的逻辑坐标。');
    };
    switch (action) {
      case 'click': {
        const indexed = args.element_index !== undefined;
        assert(!(indexed && (args.x !== undefined || args.y !== undefined)), 'element_index 与坐标不能同时传入。');
        if (indexed) input.element_index = element();
        else {
          point(args.x, args.y, screenshot());
          Object.assign(input, { x: args.x, y: args.y });
        }
        const button = args.mouse_button ?? 'left';
        assert(['left', 'right', 'middle'].includes(button), 'mouse_button 无效。');
        const count = args.click_count ?? 1;
        assert([1, 2, 3].includes(count), 'click_count 只能是 1、2 或 3。');
        Object.assign(input, { mouse_button: button, click_count: count });
        break;
      }
      case 'press_key':
        input.key = text(args.key, 'key');
        assert(!input.key.split('+').some(key => /^(meta|windows|win|cmd|command|super|os)(_[lr])?$/i.test(key.trim())),
          '不支持 Windows / Meta 快捷键。');
        break;
      case 'type_text':
        input.text = text(args.text, 'text', true);
        break;
      case 'paste':
        assert(this.capabilities.paste === true && typeof this.sky.paste === 'function',
          '当前 Window2 运行时不支持原生 paste，请改用 type_text。');
        input.text = text(args.text, 'text', true);
        input.format = 'text';
        break;
      case 'set_value':
        input.element_index = element();
        assert(!explicitlyNotSettable(observation.state.accessibility, input.element_index),
          '目标控件明确不支持 set_value；未派发输入，请改用 click + type_text 或 paste。');
        input.value = text(args.value, 'value', true);
        break;
      case 'perform_secondary_action':
        input.element_index = element();
        input.action = text(args.secondary_action, 'secondary_action');
        break;
      case 'scroll':
        point(args.x, args.y, screenshot());
        Object.assign(input, { x: args.x, y: args.y, scrollX: number(args.scroll_x ?? 0, 'scroll_x'), scrollY: number(args.scroll_y ?? 0, 'scroll_y') });
        break;
      case 'drag': {
        const shot = screenshot();
        point(args.from_x, args.from_y, shot);
        point(args.to_x, args.to_y, shot);
        Object.assign(input, { from_x: args.from_x, from_y: args.from_y, to_x: args.to_x, to_y: args.to_y });
        break;
      }
    }
    return this.#perform(action, input, () => this.capture(owner, current, args, signal), signal);
  }

  async #perform(action, input, refresh, signal) {
    signal?.throwIfAborted();
    // Consume before dispatch so neither kind of failure permits a replay.
    this.observation = null;
    let applied = false;
    try {
      await this.sky[action](input);
      applied = true;
      signal?.throwIfAborted();
      return { action, ...await refresh() };
    } catch (cause) {
      this.observation = null;
      if (isNativeStop(cause)) throw describeNativeError(cause);
      const code = applied ? ERROR_CODES.ACTION_REFRESH_FAILED : ERROR_CODES.ACTION_OUTCOME_UNKNOWN;
      const message = applied ? '操作已执行，结果刷新失败。请重新观察，禁止重复输入。'
        : '操作结果未知，禁止自动重试。先取得新的只读观察并核实状态，再决定下一步。';
      throw new UnifiedError(message, { code, cause });
    }
  }
}

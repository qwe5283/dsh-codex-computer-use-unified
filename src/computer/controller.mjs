import { randomUUID } from 'node:crypto';
import { UnifiedError, ERROR_CODES, OUTCOMES, isNativeStop, describeNativeError } from '../shared/errors.mjs';

export const READ_ACTIONS = ['list_windows', 'list_apps', 'get_window_state'];
export const INPUT_ACTIONS = ['launch_app', 'click', 'press_key', 'type_text', 'scroll', 'set_value', 'drag', 'perform_secondary_action', 'activate_window'];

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

function checkCaptureOptions(options) {
  assert(options.include_screenshot !== false || options.include_text !== false, 'include_screenshot 和 include_text 不能同时为 false。');
}

/** One native desktop and one observation bound to its owner. */
export class ComputerController {
  constructor(sky, { allowedApps = [], observationTtlMs = 120000, now = Date.now } = {}) {
    assert(Array.isArray(allowedApps) && allowedApps.every(app => typeof app === 'string'), 'allowedApps 必须是应用标识数组。');
    assert(Number.isFinite(observationTtlMs) && observationTtlMs >= 1000 && observationTtlMs <= 600000,
      'observationTtlMs 应在 1000–600000 毫秒之间。');
    this.sky = sky;
    this.allowedApps = new Set(allowedApps);
    this.ttl = observationTtlMs;
    this.now = now;
    this.observation = null;
  }

  allowed(app) { return !this.allowedApps.size || this.allowedApps.has(app); }

  checkWindow(window) {
    assert(this.allowed(window.app), '目标应用不在插件配置的 allowedApps 中。');
    assert(!/LockApp\.exe/i.test(window.app), 'Windows 桌面已锁定，请先解锁。');
    return window;
  }

  async window(id) {
    integer(id, 'window_id');
    const candidates = (await this.sky.list_windows()).filter(window => window.id === id);
    assert(candidates.length === 1, '目标窗口已关闭或无法唯一确定，请重新 list_windows。');
    return this.checkWindow(candidates[0]);
  }

  async capture(owner, window, options = {}, signal) {
    signal?.throwIfAborted();
    checkCaptureOptions(options);
    this.observation = null;
    const state = await this.sky.get_window_state({
      window, include_screenshot: options.include_screenshot !== false, include_text: options.include_text !== false,
    });
    signal?.throwIfAborted();
    this.checkWindow(state.window);
    const id = randomUUID();
    this.observation = { id, owner, state, time: this.now() };
    return { ...state, observation_id: id, expires_in_ms: this.ttl };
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
    if (action === 'list_windows') return { windows: (await this.sky.list_windows()).filter(window => this.allowed(window.app)) };
    if (action === 'list_apps') return { apps: (await this.sky.list_apps()).filter(app => this.allowed(app.id)) };
    if (action === 'get_window_state') {
      checkCaptureOptions(args);
      return this.capture(owner, await this.window(args.window_id), args, signal);
    }
    assert(INPUT_ACTIONS.includes(action), '不支持的 computer use 操作。');
    if (action === 'launch_app') {
      const app = text(args.app, 'app');
      assert(this.allowed(app), '目标应用不在 allowedApps 中。');
      assert(!/LockApp\.exe/i.test(app), '不能启动锁屏应用。');
      return this.#perform(action, { app }, async () => ({
        windows: (await this.sky.list_windows()).filter(window => this.allowed(window.app)),
        next: '从返回窗口中选择目标，再调用 get_window_state。',
      }), signal);
    }

    checkCaptureOptions(args);
    const observation = this.observation;
    assert(observation && observation.owner === owner && observation.id === args.observation_id,
      '观察已失效或属于其他会话，请先 get_window_state。');
    assert(this.now() - observation.time <= this.ttl, '观察已过期，请先 get_window_state。');
    const window = observation.state.window;
    const current = await this.window(window.id);
    assert(current.app === window.app, '窗口所属应用已经改变，请重新观察。');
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
        assert(observation.state.accessibility?.focused_element, '请先观察并确认输入焦点，或使用 set_value 指定可编辑控件。');
        input.text = text(args.text, 'text', true);
        break;
      case 'set_value':
        input.element_index = element();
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

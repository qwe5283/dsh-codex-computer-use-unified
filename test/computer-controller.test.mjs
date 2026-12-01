import test from 'node:test';
import assert from 'node:assert/strict';
import { ComputerController, INPUT_ACTIONS, READ_ACTIONS } from '../src/computer/controller.mjs';
import { ERROR_CODES, OUTCOMES, UnifiedError } from '../src/shared/errors.mjs';
import { normalizeImageInputs } from '../src/shared/images.mjs';

function setup(options = {}) {
  const calls = [];
  const window = { id: 1, app: 'test.exe', title: '测试' };
  let sequence = 0;
  const sky = {
    list_windows: async () => [window],
    list_apps: async () => [{ id: window.app, windows: [window] }],
    get_window_state: async ({ include_screenshot, include_text }) => ({
      window,
      ...(include_text ? { accessibility: { tree: '1: edit\n2: button', focused_element: '1: edit' } } : {}),
      ...(include_screenshot ? { screenshots: [{ id: `shot-${++sequence}`, width: 300, height: 200,
        url: 'data:image/png;base64,iVBORw0KGgo=', zIndex: 0 }] } : {}),
    }),
  };
  for (const action of INPUT_ACTIONS) sky[action] = async input => { calls.push({ action, input }); };
  const controller = new ComputerController(sky, options);
  const execute = (action, args = {}, owner = 'session-a', signal) => controller.execute(action, args, owner, signal);
  const observe = (options = {}, owner) => execute('get_window_state', { window_id: 1, ...options }, owner);
  return { sky, controller, execute, observe, calls, window };
}

function failure(code, outcome, phrase) {
  return error => {
    assert(error instanceof UnifiedError);
    assert.equal(error.stage, 'backend_command');
    assert.equal(error.code, code);
    assert.equal(error.outcome, outcome);
    assert.match(error.message, phrase);
    return true;
  };
}
const invalid = phrase => failure(ERROR_CODES.INVALID_ARGUMENT, OUTCOMES.NOT_EXECUTED, phrase);
const unknown = failure(ERROR_CODES.ACTION_OUTCOME_UNKNOWN, OUTCOMES.UNKNOWN, /操作结果未知，禁止自动重试/);
const refreshFailed = failure(ERROR_CODES.ACTION_REFRESH_FAILED, OUTCOMES.EXECUTED, /已执行，结果刷新失败/);
const stopped = failure(ERROR_CODES.CODEX_COMPUTER_USE_STOPPED, OUTCOMES.NOT_EXECUTED, /已停止本轮/);

function clickArgs(state) {
  return { observation_id: state.observation_id, element_index: 2 };
}

test('控件点击使用返回窗口并立即刷新，旧观察不能重放', async () => {
  const f = setup();
  const state = await f.observe();
  const next = await f.execute('click', clickArgs(state));
  assert.deepEqual(f.calls[0], { action: 'click', input: { window: f.window, element_index: 2, mouse_button: 'left', click_count: 1 } });
  assert.equal(f.calls[0].input.window, f.window);
  assert.equal(next.expires_in_ms, 120000);
  assert.notEqual(next.observation_id, state.observation_id);
  await assert.rejects(f.execute('click', clickArgs(state)), invalid(/失效/));
  assert.equal(f.calls.length, 1);
});

test('跨会话观察不能用于操作', async () => {
  const f = setup();
  const state = await f.observe();
  await assert.rejects(f.execute('press_key', { observation_id: state.observation_id, key: 'Return' }, 'session-b'), invalid(/其他会话/));
  assert.equal(f.calls.length, 0);
});

test('其他会话的新截图使旧观察失效', async () => {
  const f = setup();
  const state = await f.observe();
  await f.observe({}, 'session-b');
  await assert.rejects(f.execute('activate_window', { observation_id: state.observation_id }), invalid(/失效/));
});

test('截图编号、坐标、鼠标键和点击次数在输入前检查', async () => {
  const f = setup();
  const state = await f.observe();
  const args = { observation_id: state.observation_id, x: 10, y: 20, screenshot_id: 'old' };
  await assert.rejects(f.execute('click', args), invalid(/screenshot_id/));
  args.screenshot_id = state.screenshots[0].id;
  await assert.rejects(f.execute('click', { ...args, x: 300 }), invalid(/超出/));
  await assert.rejects(f.execute('click', { ...args, y: -1 }), invalid(/超出/));
  await assert.rejects(f.execute('click', { ...args, y: Infinity }), invalid(/有限/));
  await assert.rejects(f.execute('click', { ...args, element_index: 2 }), invalid(/不能同时传入/));
  await assert.rejects(f.execute('click', { ...args, mouse_button: 'fourth' }), invalid(/mouse_button/));
  await assert.rejects(f.execute('click', { ...args, click_count: 4 }), invalid(/click_count/));
  await f.execute('click', { ...args, mouse_button: 'right', click_count: 2 });
  assert.deepEqual(f.calls, [{ action: 'click', input: { window: f.window, x: 10, y: 20,
    screenshotId: state.screenshots[0].id, mouse_button: 'right', click_count: 2 } }]);
});

test('未知操作结果不会保留可重放的观察', async () => {
  const f = setup();
  const state = await f.observe();
  f.sky.click = async () => { throw new Error('a native timeout'); };
  await assert.rejects(f.execute('click', clickArgs(state)), unknown);
  await assert.rejects(f.execute('click', clickArgs(state)), invalid(/失效/));
  assert.equal(f.controller.observation, null);
});

test('动作成功但截图失败明确返回已执行，旧观察已消费', async () => {
  const f = setup();
  const state = await f.observe();
  f.sky.get_window_state = async () => { throw new Error('capture failed'); };
  await assert.rejects(f.execute('click', clickArgs(state)), refreshFailed);
  await assert.rejects(f.execute('click', clickArgs(state)), invalid(/失效/));
  assert.equal(f.controller.observation, null);
  assert.equal(f.calls.length, 1);
});

test('过期观察与 Windows 键被拒绝，无 UIA 焦点仍可输入', async () => {
  let now = 0;
  const f = setup({ now: () => now, observationTtlMs: 1000 });
  const expired = await f.observe();
  now = 1001;
  await assert.rejects(f.execute('activate_window', { observation_id: expired.observation_id }), invalid(/过期/));
  const state = await f.observe();
  for (const key of ['Win+r', 'Meta_L+a', 'Windows_R+Return', 'Control_L+ Super_L +s', 'OS+s', 'Command+r']) {
    await assert.rejects(f.execute('press_key', { observation_id: state.observation_id, key }), invalid(/Windows/));
  }
  delete f.controller.observation.state.accessibility.focused_element;
  await f.execute('type_text', { observation_id: state.observation_id, text: 'hello' });
  assert.deepEqual(f.calls, [{ action: 'type_text', input: { window: f.window, text: 'hello' } }]);
});

test('允许列表同时限制窗口与应用枚举、读取和启动', async () => {
  const f = setup({ allowedApps: ['other.exe'] });
  assert.deepEqual(await f.execute('list_windows'), { windows: [] });
  assert.deepEqual(await f.execute('list_apps'), { apps: [] });
  await assert.rejects(f.observe(), invalid(/allowedApps/));
  await assert.rejects(f.execute('launch_app', { app: 'test.exe' }), invalid(/allowedApps/));
  assert.equal(f.calls.length, 0);
});

test('捕获的截图携带共享附件校验所需的图像和坐标元数据', async () => {
  const f = setup();
  const state = await f.observe();
  const [shot] = state.screenshots;
  const [image] = normalizeImageInputs([shot.url]);
  assert.equal(image.mediaType, 'image/png');
  assert.equal(image.buffer.toString('base64'), 'iVBORw0KGgo=');
  assert.deepEqual({ id: shot.id, width: shot.width, height: shot.height }, { id: 'shot-1', width: 300, height: 200 });
});

test('原生停止与 Windows 浏览器 URL 策略停止优先于普通动作错误', async () => {
  const f = setup();
  for (const message of [
    'Computer Use has been stopped for this turn because it could not determine the current browser URL on Windows.',
    'browser URL policy enforcement is not yet supported for the current Windows browser',
  ]) {
    const state = await f.observe();
    f.sky.click = async () => { throw new Error(message); };
    await assert.rejects(f.execute('click', clickArgs(state)), error => {
      stopped(error);
      assert.match(error.message, /浏览器/);
      assert.doesNotMatch(error.message, /请重新观察/);
      assert.equal(error.details.urlPolicy, true);
      return true;
    });
    assert.equal(f.controller.observation, null);
  }
});

test('无文字及截图的观察请求在动作前拒绝', async () => {
  const f = setup();
  const options = { include_screenshot: false, include_text: false };
  await assert.rejects(f.observe(options), invalid(/不能同时为 false/));
  const state = await f.observe();
  await assert.rejects(f.execute('click', { ...clickArgs(state), ...options }), invalid(/不能同时为 false/));
  assert.equal(f.calls.length, 0);
});

test('锁屏应用不能被观测、作为输入目标或启动', async () => {
  const f = setup();
  const state = await f.observe();
  f.window.app = 'C:\\Windows\\SystemApps\\LockApp.EXE';
  await assert.rejects(f.observe(), invalid(/已锁定/));
  await assert.rejects(f.execute('click', clickArgs(state)), invalid(/已锁定/));
  await assert.rejects(f.execute('launch_app', { app: f.window.app }), invalid(/锁屏应用/));
  assert.equal(f.calls.length, 0);
});

test('读取与输入检查窗口唯一性及窗口所属应用', async () => {
  const f = setup();
  const state = await f.observe();
  f.sky.list_windows = async () => [f.window, f.window];
  await assert.rejects(f.observe(), invalid(/无法唯一确定/));
  f.sky.list_windows = async () => [];
  await assert.rejects(f.execute('click', clickArgs(state)), invalid(/已关闭/));
  f.sky.list_windows = async () => [{ ...f.window, app: 'another.exe' }];
  await assert.rejects(f.execute('click', clickArgs(state)), invalid(/所属应用已经改变/));
  assert.equal(f.calls.length, 0);
});

test('输入派发前复查观察有效期及并发消费', async () => {
  let now = 0;
  const f = setup({ now: () => now, observationTtlMs: 1000 });
  const state = await f.observe();
  const list = f.sky.list_windows;
  f.sky.list_windows = async () => { now = 1001; return list(); };
  await assert.rejects(f.execute('click', clickArgs(state)), invalid(/过期/));
  f.sky.list_windows = list;
  const next = await f.observe();
  const args = clickArgs(next);
  const first = f.execute('click', args);
  const replay = assert.rejects(f.execute('click', args), invalid(/失效/));
  await Promise.all([first, replay]);
  assert.equal(f.calls.length, 1);
});

test('窗口重新核对期间收到取消时不会继续派发输入', async () => {
  const f = setup();
  const state = await f.observe();
  const cancel = new AbortController();
  f.sky.list_windows = async () => { cancel.abort(); return [f.window]; };
  await assert.rejects(f.execute('click', clickArgs(state), 'session-a', cancel.signal));
  assert.equal(f.calls.length, 0);
});

test('控件索引必须是非负整数且来源于含有控件信息的观察', async () => {
  const f = setup();
  const noTree = await f.observe({ include_text: false });
  await assert.rejects(f.execute('set_value', { ...clickArgs(noTree), value: '' }), invalid(/没有控件信息/));
  const state = await f.observe({ include_screenshot: false });
  await assert.rejects(f.execute('click', { ...clickArgs(state), element_index: -1 }), invalid(/非负整数/));
  await assert.rejects(f.execute('set_value', { ...clickArgs(state), element_index: 1.5, value: '' }), invalid(/非负整数/));
  await assert.rejects(f.execute('click', { observation_id: state.observation_id, x: 10, y: 10, screenshot_id: 'shot-1' }), invalid(/screenshot_id/));
  assert.equal(f.calls.length, 0);
});

test('各输入动作保留 Sky 的参数和新观察格式', async () => {
  const f = setup();
  const entries = [
    ['press_key', { key: 'Control_L+a' }, { key: 'Control_L+a' }],
    ['type_text', { text: '你好' }, { text: '你好' }],
    ['set_value', { element_index: 1, value: '' }, { element_index: 1, value: '' }],
    ['perform_secondary_action', { element_index: 2, secondary_action: 'Expand' }, { element_index: 2, action: 'Expand' }],
    ['activate_window', {}, {}],
    ['scroll', { x: 10, y: 20, scroll_y: -4 }, { x: 10, y: 20, scrollX: 0, scrollY: -4 }],
    ['drag', { from_x: 1, from_y: 2, to_x: 30, to_y: 40 }, { from_x: 1, from_y: 2, to_x: 30, to_y: 40 }],
  ];
  let state = await f.observe();
  for (const [action, args, native] of entries) {
    const screenshotId = state.screenshots[0].id;
    const result = await f.execute(action, { observation_id: state.observation_id, screenshot_id: screenshotId, ...args });
    assert.equal(result.action, action);
    assert.notEqual(result.observation_id, state.observation_id);
    const screenshot = action === 'scroll' || action === 'drag' ? { screenshotId } : {};
    assert.deepEqual(f.calls.at(-1), { action, input: { window: f.window, ...native, ...screenshot } });
    state = result;
  }
});

test('launch_app 成功后清掉旧观察，并刷新过滤后的窗口列表', async () => {
  const f = setup({ allowedApps: ['test.exe'] });
  const state = await f.observe();
  f.sky.list_windows = async () => [f.window, { id: 2, app: 'hidden.exe' }];
  const result = await f.execute('launch_app', { app: f.window.app });
  assert.equal(result.action, 'launch_app');
  assert.deepEqual(result.windows, [f.window]);
  assert.match(result.next, /get_window_state/);
  assert.deepEqual(f.calls, [{ action: 'launch_app', input: { app: f.window.app } }]);
  await assert.rejects(f.execute('click', clickArgs(state)), invalid(/失效/));
});

test('launch_app 失败或刷新失败分别报告未知和已执行，并清掉观察', async () => {
  for (const [method, verify] of [['launch_app', unknown], ['list_windows', refreshFailed]]) {
    const f = setup();
    const observation = await f.observe();
    f.sky[method] = async () => { throw new Error('native failure'); };
    await assert.rejects(f.execute('launch_app', { app: f.window.app }), verify);
    assert.equal(f.controller.observation, null);
    await assert.rejects(f.execute('click', clickArgs(observation)), invalid(/失效/));
  }
});

test('原生停止在应用启动、刷新与所有只读路径上都覆盖其他分类', async () => {
  const cases = [
    ['launch_app', 'launch_app', { app: 'test.exe' }],
    ['launch_app', 'list_windows', { app: 'test.exe' }],
    ['list_windows', 'list_windows', {}], ['list_apps', 'list_apps', {}],
    ['get_window_state', 'get_window_state', { window_id: 1 }],
    ['click', 'get_window_state', null],
  ];
  for (const [action, method, args] of cases) {
    const f = setup();
    const state = await f.observe();
    f.sky[method] = async () => { throw Object.assign(new Error('native stopped'), { code: 'CODEX_COMPUTER_USE_STOPPED' }); };
    await assert.rejects(f.execute(action, args ?? clickArgs(state)), stopped);
    assert.equal(f.controller.observation, null);
  }
});

test('默认 focus 保留内部树，tree、none 和 query 控制输出', async () => {
  const f = setup();
  const tree = `1: edit (settable, string)\n2: button Save\n3: pane secret\n${'4: editable 中文\n'.repeat(1500)}`;
  f.sky.get_window_state = async input => ({ window: f.window,
    ...(input.include_text ? { accessibility: { tree, focused_element: '1: edit', document_text: 'x'.repeat(2000) } } : {}),
  });
  const focus = await f.observe();
  assert.ok(Buffer.byteLength(JSON.stringify(focus.accessibility)) <= 1500);
  assert.match(focus.accessibility.tree, /2: button Save/);
  assert.doesNotMatch(focus.accessibility.tree, /pane secret/);
  assert.equal(f.controller.observation.state.accessibility.tree, tree);
  await f.execute('click', clickArgs(focus));
  assert.equal((await f.observe({ text_mode: 'tree' })).accessibility.tree, tree);
  assert.equal((await f.observe({ include_text: true })).accessibility.tree, tree);
  assert.equal((await f.observe({ text_mode: 'tree', query: 'sAvE' })).accessibility.tree, '2: button Save');
  assert.equal((await f.observe({ query: 'SECRET' })).accessibility.tree, '3: pane secret');
  assert.equal((await f.observe({ text_mode: 'none' })).accessibility, undefined);
});

test('列表 query 匹配名称与标题并说明原生 40 条截断', async () => {
  const f = setup();
  f.sky.list_apps = async () => Array.from({ length: 40 }, (_, i) => ({ id: `fixture${i}.exe`, displayName: `App ${i}` }));
  assert.match((await f.execute('list_apps')).note, /40.*\.exe/);
  assert.deepEqual((await f.execute('list_apps', { query: 'APP 39' })).apps.map(app => app.id), ['fixture39.exe']);
  assert.match((await f.execute('list_apps', { query: 'missing' })).note, /40/);
  assert.deepEqual((await f.execute('list_windows', { query: 'TEST.EXE' })).windows, [f.window]);
});

test('set_value 明确不可设值时不派发，可设值的原生根因仍保留', async () => {
  const f = setup();
  const state = await f.observe();
  await assert.rejects(f.execute('set_value', { ...clickArgs(state), value: 'x' }), invalid(/click \+ type_text/));
  assert.equal(f.calls.length, 0);
  f.sky.set_value = async () => { throw new Error('Element does not support ValuePattern'); };
  await assert.rejects(f.execute('set_value', { observation_id: state.observation_id, element_index: 1, value: 'x' }), error => {
    unknown(error);
    assert.match(error.cause.message, /ValuePattern/);
    return true;
  });
});

test('可选 get_window、paste、disable_diff 按运行时能力处理', async () => {
  const f = setup({ capabilities: { paste: true, disable_diff: true } });
  let reached = 0;
  f.sky.get_window = async ({ id }) => { assert.equal(id, f.window.id); reached++; return f.window; };
  const fullCapture = f.sky.get_window_state;
  f.sky.get_window_state = args => { assert.equal(args.disable_diff, true); return fullCapture(args); };
  f.sky.list_windows = () => assert.fail('应优先按句柄核对窗口');
  const observed = await f.observe({ disable_diff: true });
  await f.execute('paste', { observation_id: observed.observation_id, text: '测试', disable_diff: true });
  assert.equal(reached, 2);
  assert.deepEqual(f.calls[0], { action: 'paste', input: { window: f.window, text: '测试', format: 'text' } });

  const fallback = setup({ capabilities: { paste: false, disable_diff: false } });
  fallback.sky.get_window = async () => { throw new Error('not available'); };
  const state = await fallback.observe();
  await assert.rejects(fallback.execute('paste', { observation_id: state.observation_id, text: 'x' }), invalid(/type_text/));
  await assert.rejects(fallback.observe({ disable_diff: true }), invalid(/Window2/));
  assert.equal(fallback.calls.length, 0);
  fallback.sky.get_window = async () => ({ ...fallback.window, app: 'CredentialUIBroker.exe' });
  await assert.rejects(fallback.observe(), invalid(/敏感应用/));
});

test('参数、配置和只读原生错误结构化', async () => {
  const f = setup();
  assert.deepEqual(READ_ACTIONS, ['list_windows', 'list_apps', 'get_window_state']);
  assert.throws(() => new ComputerController(f.sky, { allowedApps: [1] }), invalid(/allowedApps/));
  assert.throws(() => new ComputerController(f.sky, { observationTtlMs: 999 }), invalid(/observationTtlMs/));
  await assert.rejects(f.execute('unknown'), invalid(/不支持/));
  await assert.rejects(f.execute('list_windows', []), invalid(/对象/));
  await assert.rejects(f.execute('list_windows', {}, ' '), invalid(/会话/));
  await assert.rejects(f.observe({ window_id: -1 }), invalid(/window_id/));
  f.sky.list_apps = async () => { throw Object.assign(new Error('native failure'), { code: 'E_NATIVE' }); };
  await assert.rejects(f.execute('list_apps'), {
    code: ERROR_CODES.BACKEND_COMMAND_FAILED, outcome: OUTCOMES.NOT_EXECUTED, details: { nativeCode: 'E_NATIVE' },
  });
});

import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const [{ text: source }] = (await build({
  entryPoints: [fileURLToPath(new URL('../client/src/computer/activity-map.ts', import.meta.url))],
  bundle: true, write: false, format: 'esm', platform: 'node',
})).outputFiles
const { formatComputerActivity } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)

const format = (toolKey, args, state = 'active', locale = 'en', options = {}) => formatComputerActivity({ toolKey, args, state, locale, ...options })

const actionCases = [
  ['click', ['Clicking', 'Clicking in Notepad', 'Clicked', 'Clicked in Notepad'], ['正在点击', '正在 Notepad 中点击', '已点击', '已在 Notepad 中点击']],
  ['drag', ['Dragging', 'Dragging in Notepad', 'Dragged', 'Dragged in Notepad'], ['正在拖动', '正在 Notepad 中拖动', '已拖动', '已在 Notepad 中拖动']],
  [['get_app_state', 'get_state', 'get_window_state'], ['Looking', 'Looking at Notepad', 'Looked', 'Looked at Notepad'], ['正在查看', '正在查看 Notepad', '已查看', '已查看 Notepad']],
  [['perform_accessibility_action', 'perform_secondary_action'], ['Performing accessibility action', 'Performing accessibility action in Notepad', 'Performed accessibility action', 'Performed accessibility action in Notepad'], ['正在执行辅助功能操作', '正在 Notepad 中执行辅助功能操作', '已执行辅助功能操作', '已在 Notepad 中执行辅助功能操作']],
  ['press_key', ['Pressing key', 'Pressing key in Notepad', 'Pressed key', 'Pressed key in Notepad'], ['正在按键', '正在 Notepad 中按键', '已按下按键', '已在 Notepad 中按下按键']],
  [['list_apps', 'list_mac_apps'], Array(4).fill('List apps'), Array(4).fill('列出应用')],
  ['list_windows', ['Checking open windows', 'Checking open windows', 'Checked open windows', 'Checked open windows'], ['正在查看窗口列表', '正在查看窗口列表', '已查看窗口列表', '已查看窗口列表']],
  ['launch_app', ['Opening', 'Opening Notepad', 'Opened', 'Opened Notepad'], ['正在打开应用', '正在打开 Notepad', '已打开应用', '已打开 Notepad']],
  ['activate_window', ['Switching window', 'Switching to Notepad', 'Switched window', 'Switched to Notepad'], ['正在切换窗口', '正在切换到 Notepad', '已切换窗口', '已切换到 Notepad']],
  ['status', ['Checking computer use status', 'Checking computer use status', 'Checked computer use status', 'Checked computer use status'], ['正在检查电脑操控状态', '正在检查电脑操控状态', '已检查电脑操控状态', '已检查电脑操控状态']],
  ['stop', ['Stopping computer use', 'Stopping computer use', 'Stopped computer use', 'Stopped computer use'], ['正在停止电脑操控', '正在停止电脑操控', '已停止电脑操控', '已停止电脑操控']],
]

for (const [keys, en, zh] of actionCases) {
  for (const key of [keys].flat()) {
    test(`${key} formats both phases with and without an app in each locale`, () => {
      for (const [locale, expected] of [['en', en], ['zh-CN', zh]]) {
        assert.deepEqual([
          format(key, {}, 'active', locale), format(key, { app: 'Notepad' }, 'active', locale),
          format(key, {}, 'completed', locale), format(key, { app: 'Notepad' }, 'completed', locale),
        ], expected)
      }
    })
  }
}

const detailCases = [
  ['type_text', 'text', 'hi',
    ['Typing text', 'Typing text in Notepad', 'Typing text “hi”', 'Typing text “hi” in Notepad'],
    ['已输入文本', '已在 Notepad 中输入文本', '已输入文本“hi”', '已在 Notepad 中输入文本“hi”']],
  ['set_value', 'value', 'hi',
    ['Setting value', 'Setting value in Notepad', 'Setting to “hi”', 'Setting to “hi” in Notepad'],
    ['已设置值', '已在 Notepad 中设置值', '已设为“hi”', '已在 Notepad 中设为“hi”']],
  ['scroll', 'direction', 'up',
    ['Scrolling', 'Scrolling in Notepad', 'Scrolling up', 'Scrolling up in Notepad'],
    ['已滚动', '已在 Notepad 中滚动', '已向上滚动', '已在 Notepad 中向上滚动']],
]

for (const [key, field, value, en, zh] of detailCases) {
  test(`${key} selects the four detail and app variants`, () => {
    const cases = [{}, { app: 'Notepad' }, { [field]: value }, { [field]: value, app: 'Notepad' }]
    assert.deepEqual(cases.map(args => format(key, args)), en)
    assert.deepEqual(cases.map(args => format(key, args, 'completed', 'zh')), zh)
  })
}

test('detail truncates after 48 characters, removes trailing whitespace and rejects non-strings', () => {
  const exact = 'a'.repeat(48)
  assert.equal(format('type_text', { text: exact }), `Typing text “${exact}”`)
  assert.equal(format('type_text', { text: `${exact}z` }), `Typing text “${exact}…”`)
  assert.equal(format('type_text', { text: `  ${'a'.repeat(47)}\t\nz  ` }), `Typing text “${'a'.repeat(47)}…”`)
  assert.equal(format('type_text', { text: '  Hi\t\n there   ' }, 'completed', 'zh'), '已输入文本“Hi there”')
  assert.equal(format('type_text', { text: ' \n \t ' }), 'Typing text')
  assert.equal(format('type_text', { text: 123, app: 'Notepad' }), 'Typing text in Notepad')
  assert.equal(format('type_text', { text: '🎉'.repeat(49) }), `Typing text “${'🎉'.repeat(48)}…”`)
})

test('set_value aliases use nullish precedence', () => {
  assert.equal(format('set_value', { value: 'one', targetValue: 'two', target_value: 'three' }), 'Setting to “one”')
  assert.equal(format('set_value', { value: null, targetValue: 'two', target_value: 'three' }), 'Setting to “two”')
  assert.equal(format('set_value', { targetValue: null, target_value: 'three' }), 'Setting to “three”')
  assert.equal(format('set_value', { value: '', targetValue: 'two' }), 'Setting value')
  assert.equal(format('set_value', { value: false, targetValue: 'two' }), 'Setting value')
})

test('scroll direction accepts cardinal directions, or derives the dominant finite pixel delta', () => {
  for (const [direction, zh] of [['up', '上'], ['down', '下'], ['left', '左'], ['right', '右']]) {
    assert.equal(format('scroll', { direction: `  ${direction.toUpperCase()} ` }), `Scrolling ${direction}`)
    assert.equal(format('scroll', { direction }, 'active', 'zh'), `正在向${zh}滚动`)
  }
  assert.equal(format('scroll', { direction: 'diagonal', app: 'Notepad' }), 'Scrolling in Notepad')
  assert.equal(format('scroll', { direction: 'up down', scroll_y: 24 }), 'Scrolling')
  assert.equal(format('scroll', { direction: 4 }), 'Scrolling')
  assert.equal(format('scroll', { scroll_x: 120, scroll_y: -20 }), 'Scrolling right')
  assert.equal(format('scroll', { scroll_x: -20 }), 'Scrolling left')
  assert.equal(format('scroll', { scroll_x: 20, scroll_y: -80 }), 'Scrolling up')
  assert.equal(format('scroll', { scroll_x: Infinity, scroll_y: 24 }), 'Scrolling down')
  assert.equal(format('scroll', { scroll_x: 0, scroll_y: '5' }), 'Scrolling')
  assert.equal(format('scroll', { scroll_x: -10, scroll_y: 20 }, 'completed', 'en', { detail: 'left down' }), 'Scrolled down')
  assert.equal(format('scroll', { direction: 'up', scroll_y: 20 }, 'completed', 'en', { detail: 'left down' }), 'Scrolled up')
})

test('app lookup normalizes strings, honors field precedence, and caps names at 120 characters', () => {
  const keys = ['app', 'currentApp', 'current_app', 'targetAppName', 'target_app_name', 'appName', 'app_name', 'bundleId', 'bundle_id', 'appId', 'app_id', 'displayName', 'display_name']
  for (let index = 0; index < keys.length; index++) {
    const args = Object.fromEntries(keys.slice(index).map((key, offset) => [key, offset ? 'Other name' : '  Microsoft\t Edge  ']))
    assert.equal(format('click', args), 'Clicking in Microsoft Edge')
  }
  const objectKeys = ['displayName', 'display_name', 'appName', 'app_name', 'name', 'title', 'bundleId', 'bundle_id', 'appId', 'app_id']
  for (let index = 0; index < objectKeys.length; index++) {
    const app = Object.fromEntries(objectKeys.slice(index).map((key, offset) => [key, offset ? 'Other name' : '记事本']))
    assert.equal(format('click', { app, currentApp: 'Other app' }), 'Clicking in 记事本')
  }
  assert.equal(format('click', { app: 'a'.repeat(121) }), `Clicking in ${'a'.repeat(120)}`)
  assert.equal(format('click', { app: { name: ' ' }, appName: 'Notepad' }), 'Clicking in Notepad')
})

test('Windows identifiers use readable display names or the localized App fallback', () => {
  const ids = ['process:42', 'C:\\Windows\\System32\\notepad.EXE', 'notepad.exe', '"C:\\Program Files\\App.exe"', 'Microsoft.WindowsNotepad_8wekyb3d8bbwe!App', 'Microsoft.AutoGenerated.{ABCDEF00-0000-0000-0000-ABCDEF000000}']
  for (const app of ids) {
    assert.equal(format('launch_app', { app }), 'Opening App')
    assert.equal(format('activate_window', { app }, 'completed', 'zh'), '已切换到 应用')
    assert.equal(format('click', { app, display_name: '  Microsoft Edge  ' }), 'Clicking in Microsoft Edge')
    assert.equal(format('click', { app: { appId: app, displayName: '记事本' } }, 'completed', 'zh'), '已在 记事本 中点击')
    assert.equal(format('click', { appName: app, currentApp: { name: app, displayName: app }, displayName: 'Notepad' }), 'Clicking in Notepad')
  }
  assert.equal(format('click', { app: 'Notepad', displayName: 'Other app' }), 'Clicking in Notepad')
  assert.equal(format('click', { app: 'process:42' }, 'completed', 'en', { platform: 'macos' }), 'Clicked in process:42')
})

test('failed uses completed copy, cancelled uses the localized stop label, and unknown keys stay null', () => {
  assert.equal(format('click', {}, 'failed'), 'Clicked')
  assert.equal(format('click', { app: 'Notepad' }, 'cancelled'), 'Stopped')
  assert.equal(format('list_apps', {}, 'cancelled', 'zh'), '已停止')
  assert.equal(format('unknown', {}, 'active'), null)
  assert.equal(format('unknown', {}, 'cancelled'), null)
  assert.equal(format('constructor', {}, 'completed'), null)
})

import { approvalMessages } from './approval/messages'
import { settingsMessages } from './settings/messages'

export type ComputerLocale = 'en' | 'zh'

export const namespace = 'cxu-unified'

// Each pair holds the active and completed templates. The key suffix identifies
// which placeholders the template needs.
const actions = {
  click: [['Clicking', 'Clicked'], ['正在点击', '已点击']],
  clickWithApp: [['Clicking in {appName}', 'Clicked in {appName}'], ['正在 {appName} 中点击', '已在 {appName} 中点击']],
  drag: [['Dragging', 'Dragged'], ['正在拖动', '已拖动']],
  dragWithApp: [['Dragging in {appName}', 'Dragged in {appName}'], ['正在 {appName} 中拖动', '已在 {appName} 中拖动']],
  look: [['Looking', 'Looked'], ['正在查看', '已查看']],
  lookWithApp: [['Looking at {appName}', 'Looked at {appName}'], ['正在查看 {appName}', '已查看 {appName}']],
  accessibility: [['Performing accessibility action', 'Performed accessibility action'], ['正在执行辅助功能操作', '已执行辅助功能操作']],
  accessibilityWithApp: [['Performing accessibility action in {appName}', 'Performed accessibility action in {appName}'], ['正在 {appName} 中执行辅助功能操作', '已在 {appName} 中执行辅助功能操作']],
  key: [['Pressing key', 'Pressed key'], ['正在按键', '已按下按键']],
  keyWithApp: [['Pressing key in {appName}', 'Pressed key in {appName}'], ['正在 {appName} 中按键', '已在 {appName} 中按下按键']],
  scroll: [['Scrolling', 'Scrolled'], ['正在滚动', '已滚动']],
  scrollWithApp: [['Scrolling in {appName}', 'Scrolled in {appName}'], ['正在 {appName} 中滚动', '已在 {appName} 中滚动']],
  scrollWithDetail: [['Scrolling {detail}', 'Scrolled {detail}'], ['正在向{detail}滚动', '已向{detail}滚动']],
  scrollWithDetailAndApp: [['Scrolling {detail} in {appName}', 'Scrolled {detail} in {appName}'], ['正在 {appName} 中向{detail}滚动', '已在 {appName} 中向{detail}滚动']],
  set: [['Setting value', 'Set value'], ['正在设置值', '已设置值']],
  setWithApp: [['Setting value in {appName}', 'Set value in {appName}'], ['正在 {appName} 中设置值', '已在 {appName} 中设置值']],
  setWithDetail: [['Setting to “{detail}”', 'Set to “{detail}”'], ['正在设为“{detail}”', '已设为“{detail}”']],
  setWithDetailAndApp: [['Setting to “{detail}” in {appName}', 'Set to “{detail}” in {appName}'], ['正在 {appName} 中设为“{detail}”', '已在 {appName} 中设为“{detail}”']],
  type: [['Typing text', 'Typed text'], ['正在输入文本', '已输入文本']],
  typeWithApp: [['Typing text in {appName}', 'Typed text in {appName}'], ['正在 {appName} 中输入文本', '已在 {appName} 中输入文本']],
  typeWithDetail: [['Typing text “{detail}”', 'Typed text “{detail}”'], ['正在输入文本“{detail}”', '已输入文本“{detail}”']],
  typeWithDetailAndApp: [['Typing text “{detail}” in {appName}', 'Typed text “{detail}” in {appName}'], ['正在 {appName} 中输入文本“{detail}”', '已在 {appName} 中输入文本“{detail}”']],
  paste: [['Pasting text', 'Pasted text'], ['正在粘贴文本', '已粘贴文本']],
  pasteWithApp: [['Pasting text in {appName}', 'Pasted text in {appName}'], ['正在 {appName} 中粘贴文本', '已在 {appName} 中粘贴文本']],
  apps: [['List apps', 'List apps'], ['列出应用', '列出应用']],
  windows: [['Checking open windows', 'Checked open windows'], ['正在查看窗口列表', '已查看窗口列表']],
  launch: [['Opening', 'Opened'], ['正在打开应用', '已打开应用']],
  launchWithApp: [['Opening {appName}', 'Opened {appName}'], ['正在打开 {appName}', '已打开 {appName}']],
  activate: [['Switching window', 'Switched window'], ['正在切换窗口', '已切换窗口']],
  activateWithApp: [['Switching to {appName}', 'Switched to {appName}'], ['正在切换到 {appName}', '已切换到 {appName}']],
  js: [['Using the computer', 'Used the computer'], ['正在操作电脑', '已操作电脑']],
  jsWithApp: [['Using {appName}', 'Used {appName}'], ['正在操作 {appName}', '已操作 {appName}']],
  status: [['Checking computer use status', 'Checked computer use status'], ['正在检查电脑操控状态', '已检查电脑操控状态']],
  stop: [['Stopping computer use', 'Stopped computer use'], ['正在停止电脑操控', '已停止电脑操控']],
} as const

const failedActions = {
  click: ['Failed to click', '点击失败'],
  clickWithApp: ['Failed to click in {appName}', '在 {appName} 中点击失败'],
  drag: ['Failed to drag', '拖动失败'],
  dragWithApp: ['Failed to drag in {appName}', '在 {appName} 中拖动失败'],
  look: ['Failed to read the screen', '查看失败'],
  lookWithApp: ['Failed to read {appName}', '查看 {appName} 失败'],
  accessibility: ['Accessibility action failed', '辅助功能操作失败'],
  accessibilityWithApp: ['Accessibility action failed in {appName}', '在 {appName} 中执行辅助功能操作失败'],
  key: ['Failed to press key', '按键失败'],
  keyWithApp: ['Failed to press key in {appName}', '在 {appName} 中按键失败'],
  scroll: ['Failed to scroll', '滚动失败'],
  scrollWithApp: ['Failed to scroll in {appName}', '在 {appName} 中滚动失败'],
  scrollWithDetail: ['Failed to scroll {detail}', '向{detail}滚动失败'],
  scrollWithDetailAndApp: ['Failed to scroll {detail} in {appName}', '在 {appName} 中向{detail}滚动失败'],
  set: ['Failed to set value', '设置值失败'],
  setWithApp: ['Failed to set value in {appName}', '在 {appName} 中设置值失败'],
  setWithDetail: ['Failed to set “{detail}”', '设置“{detail}”失败'],
  setWithDetailAndApp: ['Failed to set “{detail}” in {appName}', '在 {appName} 中设置“{detail}”失败'],
  type: ['Failed to type text', '输入文本失败'],
  typeWithApp: ['Failed to type text in {appName}', '在 {appName} 中输入文本失败'],
  typeWithDetail: ['Failed to type text “{detail}”', '输入文本“{detail}”失败'],
  typeWithDetailAndApp: ['Failed to type text “{detail}” in {appName}', '在 {appName} 中输入文本“{detail}”失败'],
  paste: ['Failed to paste text', '粘贴文本失败'],
  pasteWithApp: ['Failed to paste text in {appName}', '在 {appName} 中粘贴文本失败'],
  apps: ['Failed to list apps', '列出应用失败'],
  windows: ['Failed to check open windows', '查看窗口列表失败'],
  launch: ['Failed to open app', '打开应用失败'],
  launchWithApp: ['Failed to open {appName}', '打开 {appName} 失败'],
  activate: ['Failed to switch window', '切换窗口失败'],
  activateWithApp: ['Failed to switch to {appName}', '切换到 {appName} 失败'],
  js: ['Computer operation failed', '电脑操作失败'],
  jsWithApp: ['Operation failed in {appName}', '操作 {appName} 失败'],
  status: ['Failed to check computer use status', '检查电脑操控状态失败'],
  stop: ['Failed to stop computer use', '停止电脑操控失败'],
} as const

const copy = {
  'shell.title': ['Codex Computer Use', 'Codex 电脑使用'],
  'shell.description': ['Unified computer and browser use for DeepSeek Harness.', '为 DeepSeek Harness 提供统一的电脑与浏览器使用体验。'],
  'activity.title.computer': ['Computer use', '电脑操控'],
  'activity.title.browser': ['Browser use', '浏览器操控'],
  'activity.inspect': ['Inspect', '查看'],
  'activity.stopped': ['Stopped', '已停止'],
  'activity.failed': ['Computer operation failed', '电脑操作失败'],
  'activity.titleFailed': ['{title} (failed)', '{title}（失败）'],
  'activity.unknownApp': ['App', '应用'],
  'activity.up': ['up', '上'],
  'activity.down': ['down', '下'],
  'activity.left': ['left', '左'],
  'activity.right': ['right', '右'],
  'details.input': ['Input', '输入'],
  'details.output': ['Output', '输出'],
  'details.args': ['Parameters', '参数'],
  'details.result': ['Result', '结果'],
  'details.error': ['Error', '错误'],
  'details.screenshot': ['Computer screenshot', '电脑截图'],
  'details.zoomIn': ['Enlarge screenshot', '放大截图'],
  'details.zoomOut': ['Shrink screenshot', '缩小截图'],
  'details.imageError': ['Could not load the screenshot', '无法加载截图'],
  'browser.provider': ['Browser', '浏览器'],
  'browser.title.active': ['Using the browser', '正在使用浏览器'],
  'browser.title.completed': ['Used the browser', '已使用浏览器'],
  'browser.title.failed': ['Browser use failed', '浏览器操作失败'],
  'browser.title.idle': ['Browser use stopped', '已停止浏览器操作'],
  'browser.state.active': ['In progress', '进行中'],
  'browser.state.handoff': ['Waiting for you', '等待你操作'],
  'browser.state.completed': ['Completed', '已完成'],
  'browser.state.failed': ['Failed', '失败'],
  'browser.state.idle': ['Inactive', '未运行'],
  'browser.preview.loading': ['Waiting for a browser preview', '正在等待浏览器预览'],
  'browser.preview.empty': ['No browser preview available', '暂无浏览器预览'],
  'browser.preview.error': ["Couldn't load browser screenshot", '无法加载浏览器截图'],
  'browser.preview.alt': ['Browser screenshot', '浏览器截图'],
  'browser.handoff.title': ['Needs your input', '需要你操作'],
  'browser.handoff.authentication': ['Complete sign-in', '完成登录'],
  'browser.handoff.captcha': ['Complete verification', '完成验证'],
  'browser.handoff.other': ['Take over', '接管操作'],
  'browser.handoff.instruction': ['Continue in the external browser. This preview is read-only.', '请在外部浏览器中继续操作。此处仅供预览。'],
  'browser.panel.title': ['Browser preview', '浏览器预览'],
  'browser.panel.open': ['Open browser', '打开浏览器'],
  'browser.panel.opened': ['Browser open in side panel', '已在侧栏中打开浏览器'],
  'browser.panel.close': ['Close preview and return to chat', '关闭预览并返回对话'],
  'browser.activity.setup.active': ['Connecting to the browser', '正在连接浏览器'],
  'browser.activity.setup.completed': ['Connected to the browser', '已连接浏览器'],
  'browser.activity.status.active': ['Checking browser status', '正在检查浏览器状态'],
  'browser.activity.status.completed': ['Checked browser status', '已检查浏览器状态'],
  'browser.activity.stop.active': ['Stopping browser use', '正在停止浏览器使用'],
  'browser.activity.stop.completed': ['Stopped browser use', '已停止浏览器使用'],
} as const

function buildDictionary(language: 0 | 1): Record<string, string> {
  const dictionary = Object.fromEntries(Object.entries(copy).map(([key, translations]) => [key, translations[language]])) as Record<string, string>
  for (const [action, templates] of Object.entries(actions)) {
    const [active, completed] = templates[language]
    dictionary[`activity.${action}.active`] = active
    dictionary[`activity.${action}.completed`] = completed
  }
  for (const [action, templates] of Object.entries(failedActions)) dictionary[`activity.${action}.failed`] = templates[language]
  return dictionary
}

export const messages: Record<ComputerLocale, Record<string, string>> = {
  en: { ...buildDictionary(0), ...approvalMessages.en, ...settingsMessages.en },
  zh: { ...buildDictionary(1), ...approvalMessages.zh, ...settingsMessages.zh },
}

export function computerLocale(locale: string): ComputerLocale {
  return /^zh(?:[-_]|$)/i.test(locale) ? 'zh' : 'en'
}

export function translateComputer(locale: string, key: string, values: Record<string, string> = {}): string {
  const template = messages[computerLocale(locale)][key] ?? key
  return template.replace(/\{(\w+)\}/g, (match, name) => values[name] ?? match)
}

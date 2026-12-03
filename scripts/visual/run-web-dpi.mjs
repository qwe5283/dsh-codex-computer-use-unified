import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { zstdDecompressSync } from 'node:zlib'
import { childLine, stopProcessTree, waitFor, withChrome } from './chrome.mjs'
import {
  captureDpi, checkPortClosed, chromeProfiles, clean, closeServer, directoryRemoved, inspect,
  locales, processIds, processTree, resize, scales, startServer, themes,
} from './run-dpi-matrix.mjs'

const repo = resolve(import.meta.dirname, '../..')
const cli = process.env.CXU_DSH_CLI ?? 'D:\\Program Files\\DeepSeek Harness\\resources\\runtime\\cli\\bin\\dsh.cmd'
const plugin = 'dsh-codex-computer-use-unified'
const viewport = { width: 1380, height: 1040 }
const activityRow = '[data-cxu="activity-row"]'
const card = '[data-cxu="browser-card"]'
const openPreview = `${card} .cxu-browser-card-open`
const pane = '[data-cxu="browser-preview-pane"]'
const settings = '.cxu-settings'
const modal = '[data-shortcut-modal="settings"]'
const approval = '.cxu-approval-guard[data-cxu-approval-kind="confirm"] [data-approval-key]'
const textbox = '[role="textbox"][contenteditable="true"]'
const inputs = 'button, [role="button"], [role="tab"], [role="option"], [role^="menuitem"]'
const marker = '[data-p6-qa-target]'
const report = { cells: [], screenshots: [], fixtureCalls: [], errors: [], fixtureErrors: [] }
const tools = new Map([
  ['P6_QA_COMPUTER', ['codex_computer_read', { action: 'status' }]],
  ['P6_QA_BROWSER_STATUS', ['codex_browser_status', {}]],
  ['P6_QA_CONFIRM', ['codex_computer_js', { title: 'Verify confirmation prompt', code: 'nodeRepl.write("DPI fixture")',
    confirm: true, reason: 'P6 DPI QA' }]],
])
const issued = new Set()
let imageSize

const fixture = createServer(async (request, response) => {
  try {
    assert.equal(request.method, 'POST')
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname
    if (pathname === '/v1/files') {
      const bytes = chunks.reduce((size, chunk) => size + chunk.length, 0)
      assert.ok(bytes > 0 && bytes < 1024 * 1024, 'Expected the local synthetic image upload')
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        id: `file_${randomUUID()}`, type: 'file', filename: 'p6-fixture.png', mime_type: 'image/png',
        size_bytes: bytes, created_at: new Date().toISOString(), downloadable: false,
      }))
      return
    }
    assert.match(pathname, /\/messages$/)
    const body = JSON.parse(Buffer.concat(chunks))
    const last = body.messages.at(-1)
    const contentText = JSON.stringify(last?.content) ?? ''
    const prompts = [...new Set(contentText.match(/\bP6_QA_(?:COMPUTER|BROWSER_STATUS|FRAME|CONFIRM)\b/g))]
    const prompt = prompts.length === 1 ? prompts[0] : undefined
    const toolResult = contentText.includes('"type":"tool_result"')
    let content = { type: 'text', text: toolResult ? 'P6_QA_DONE' : 'P6 local QA fixture' }
    if (!toolResult && last?.role === 'user' && tools.has(prompt) && body.tools?.length) {
      const [name, input] = tools.get(prompt)
      assert.ok(body.tools.some(tool => tool.name === name), `Fixture tool unavailable: ${name}`)
      assert.ok(!issued.has(prompt), `Duplicate fixture tool request: ${name}`)
      issued.add(prompt)
      content = { type: 'tool_use', id: 'toolu_' + randomUUID().replaceAll('-', ''), name, input }
    }
    const isTool = content.type === 'tool_use'
    report.fixtureCalls.push({ type: content.type, ...(isTool && { tool: content.name }), ...(toolResult && { result: true }) })
    const stop_reason = isTool ? 'tool_use' : 'end_turn'
    const usage = { input_tokens: 10, output_tokens: 3 }
    const message = { id: `msg_${randomUUID()}`, type: 'message', role: 'assistant', model: body.model,
      content: [], stop_reason: null, stop_sequence: null, usage }
    if (!body.stream) {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...message, content: [content], stop_reason }))
      return
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    const emit = (type, fields = {}) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`)
    emit('message_start', { message })
    emit('content_block_start', { index: 0, content_block: isTool ? { ...content, input: {} } : { type: 'text', text: '' } })
    emit('content_block_delta', { index: 0, delta: isTool ? { type: 'input_json_delta', partial_json: JSON.stringify(content.input) }
      : { type: 'text_delta', text: content.text } })
    emit('content_block_stop', { index: 0 })
    emit('message_delta', { delta: { stop_reason, stop_sequence: null }, usage })
    emit('message_stop')
    response.end()
  } catch (error) {
    report.fixtureErrors.push(clean(error.message))
    response.writeHead(500).end()
  }
})

function environment(page) {
  return inspect(page, () => ({ dpr: devicePixelRatio, lang: document.documentElement.lang,
    dark: document.body.hasAttribute('data-ds-dark-theme') }))
}

function controlList(page) {
  return inspect(page, inputs => [...document.querySelectorAll(inputs)]
    .filter(el => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0)
    .map(el => [el.getAttribute('aria-label'), el.textContent.trim().slice(0, 80), el.getAttribute('aria-haspopup')]), inputs)
}

async function selectControl(page, re, selector = inputs, timeout = 6000) {
  await waitFor(() => inspect(page, (source, flags, selector, marker) => {
    document.querySelector(marker)?.removeAttribute('data-p6-qa-target')
    const re = new RegExp(source, flags)
    const el = [...document.querySelectorAll(selector)].find(el => {
      const box = el.getBoundingClientRect()
      return box.width > 0 && box.height > 0 && getComputedStyle(el).visibility === 'visible'
        && !el.disabled && el.getAttribute('aria-disabled') !== 'true'
        && re.test(el.getAttribute('aria-label') || el.textContent.trim())
    })
    el?.setAttribute('data-p6-qa-target', '')
    return Boolean(el)
  }, re.source, re.flags, selector, marker), `visible ${re}`, timeout)
}

async function clickLabel(page, re, selector, timeout) {
  await selectControl(page, re, selector, timeout)
  await page.click(marker)
}

async function settingsOpen(page, section) {
  if (!await inspect(page, modal => !!document.querySelector(modal), modal)) {
    await clickLabel(page, /^(账号菜单|Account menu)$/)
    await clickLabel(page, /^(设置|Settings)(Ctrl|$)/)
  }
  const labels = { computer: /^(电脑操控|Computer use)$/, browser: /^(浏览器操控|Browser use)$/,
    general: /^(通用设置|General)$/ }
  await clickLabel(page, labels[section], '[role="dialog"] button, [role="dialog"] [role="tab"]')
}

async function settingsClose(page) {
  await clickLabel(page, /^(关闭|关闭设置|Close|Close settings)$/i, '[role="dialog"] button')
  await waitFor(() => inspect(page, modal => !document.querySelector(modal), modal), 'settings closed')
}

async function setLocale(page, locale) {
  const english = locale === 'en'
  await settingsOpen(page, 'general')
  await clickLabel(page, /^(跟随系统|系统默认|系统|System default|System|Follow system|中文|English)$/i, `${modal} button[aria-haspopup="menu"]`)
  await clickLabel(page, english ? /^English$/ : /^中文$/)
  await waitFor(() => inspect(page, (modal, english) => [...document.querySelectorAll(`${modal} button[aria-haspopup="menu"]`)]
    .some(el => el.textContent.trim() === (english ? 'English' : '中文')), modal, english), `host locale control ${locale}`)
  await settingsClose(page)
}

async function setTheme(page, theme) {
  await settingsOpen(page, 'general')
  await clickLabel(page, theme === 'dark' ? /^(深色|暗色|Dark)$/i : /^(浅色|亮色|Light)$/i, `${modal} :is(button, [role="radio"])`)
  await waitFor(async () => (await environment(page)).dark === (theme === 'dark'), `host theme ${theme}`)
  await settingsClose(page)
}

async function dismissOnboarding(page) {
  for (let step = 0; step < 6; step++) {
    const clicked = await inspect(page, () => {
      const button = [...document.querySelectorAll('button')].find(el => {
        if (el.disabled || el.getAttribute('aria-disabled') === 'true'
          || !/^(继续|Continue)$/.test(el.textContent.trim())) return false
        const { x, y, width, height } = el.getBoundingClientRect()
        return width > 0 && height > 0 && el.contains(document.elementFromPoint(x + width / 2, y + height / 2))
      })
      button?.click()
      return Boolean(button)
    })
    if (!clicked) return
    await delay(300)
  }
}

async function sendPrompt(page, text) {
  await waitFor(async () => {
    await dismissOnboarding(page)
    return scrollToHit(page, textbox)
  }, 'hit-testable composer')
  await page.click(textbox)
  await page.send('Input.insertText', { text })
  await clickLabel(page, /^(发送消息|Send message)$/, 'button')
}

async function done(page, total) {
  await waitFor(() => inspect(page, total => document.body?.innerText.split('\n').filter(line => line.trim() === 'P6_QA_DONE').length >= total
    && ![...document.querySelectorAll('button')].some(el => /^(停止生成|Stop generating)$/.test(el.getAttribute('aria-label') ?? '')), total),
  `completed fixture turn ${total}`, 28000)
}

async function scrollToHit(page, selector) {
  return inspect(page, selector => {
    const el = document.querySelector(selector)
    if (!el) return false
    el.scrollIntoView({ block: 'center', behavior: 'instant' })
    const r = el.getBoundingClientRect()
    return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
  }, selector)
}

async function clickStable(page, selector) {
  const point = await waitFor(() => inspect(page, async selector => {
    const el = document.querySelector(selector)
    if (!el) return null
    el.scrollIntoView({ block: 'nearest', behavior: 'instant' })
    const center = () => {
      const { x, y, width, height } = el.getBoundingClientRect()
      return { x: x + width / 2, y: y + height / 2 }
    }
    const before = center()
    for (let frame = 0; frame < 4; frame++) await new Promise(requestAnimationFrame)
    const current = center()
    return Math.hypot(current.x - before.x, current.y - before.y) < .25
      && el.contains(document.elementFromPoint(current.x, current.y)) ? current : null
  }, selector), `stable ${selector}`)
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', buttons: 1, clickCount: 1 })
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 })
}

async function openGroup(page, selector) {
  const hitTest = () => scrollToHit(page, selector)
  if (await hitTest()) return
  const labels = /^(已完成|Completed|Worked for|已调用工具|Called tools|Tools called|Used tools)/
  // Several turns independently collapse their tool groups. Open the last matching control before the target.
  for (let step = 0; step < 6; step++) {
    const found = await inspect(page, (selector, marker, source) => {
      document.querySelector(marker)?.removeAttribute('data-p6-qa-target')
      const target = document.querySelector(selector)
      const controls = [...document.querySelectorAll('button, [role="button"], summary')].filter(el => {
        const box = el.getBoundingClientRect()
        return box.width > 0 && box.height > 0 && getComputedStyle(el).visibility === 'visible'
          && new RegExp(source).test(el.getAttribute('aria-label') || el.textContent.trim())
          && el.getAttribute('aria-expanded') !== 'true'
      })
      const before = target ? controls.filter(el => el.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING) : controls
      const control = [...before].reverse().find(el => {
        el.scrollIntoView({ block: 'center', behavior: 'instant' })
        const box = el.getBoundingClientRect()
        return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
      })
      control?.setAttribute('data-p6-qa-target', '')
      return Boolean(control)
    }, selector, marker, labels.source)
    if (!found) break
    await page.click(marker)
    await delay(380)
    if (await hitTest()) return
  }
  await waitFor(hitTest, `visible ${selector}`, 3500)
}

async function findActivity(page, summaries) {
  return waitFor(() => inspect(page, (activityRow, summaries) => {
    const row = [...document.querySelectorAll(activityRow)].find(el =>
      summaries.includes(el.querySelector('.cxu-activity-summary')?.textContent))
    const id = row?.closest('[data-chat-call-id]')?.dataset.chatCallId
    return id ? `[data-chat-call-id="${CSS.escape(id)}"] ${activityRow}` : null
  }, activityRow, summaries), summaries.join(' / '))
}

async function activityState(page, activity, expanded) {
  const hit = `${activity} .cxu-activity-hit`
  await openGroup(page, hit)
  const state = () => inspect(page, activity => {
    const row = document.querySelector(activity)
    const reveal = row?.querySelector('.cxu-activity-reveal')
    if (!reveal) return null
    const [argsText, statusText] = [...row.querySelectorAll('.cxu-io-text')].map(el => el.textContent)
    return { expanded: row.dataset.expanded, ariaExpanded: row.querySelector('.cxu-activity-hit').getAttribute('aria-expanded'),
      state: row.dataset.state, summary: row.querySelector('.cxu-activity-summary').textContent, inert: reveal.inert,
      height: reveal.getBoundingClientRect().height, settled: reveal.dataset.settled === 'true',
      args: JSON.parse(argsText), runtimeFound: JSON.parse(statusText).runtime_found,
      labels: [...row.querySelectorAll('.cxu-io-label')].map(el => el.textContent) }
  }, activity)
  const requested = String(expanded)
  if ((await state())?.expanded !== requested) await page.click(hit)
  return waitFor(async () => {
    const row = await state()
    return row?.state === 'completed' && row.expanded === requested && row.ariaExpanded === requested
      && (expanded ? !row.inert && row.height > 0 && row.settled : row.inert && row.height === 0) && row
  }, `computer activity ${expanded ? 'expanded' : 'collapsed'}`, 3500)
}

async function image(page, root, source = 'blob') {
  return waitFor(() => inspect(page, async (root, source) => {
    const img = document.querySelector(`${root} img.cxu-browser-frame:not([aria-hidden="true"])`)
    if (!img?.complete || !img.naturalWidth || !img.src.startsWith(`${source}:`) || !img.getBoundingClientRect().width) return null
    const bytes = await (await fetch(img.src)).arrayBuffer()
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    return { size: [img.naturalWidth, img.naturalHeight], source,
      sha256: Array.from(hash, value => value.toString(16).padStart(2, '0')).join('') }
  }, root, source), `decoded ${source} frame in ${root}`, 9000)
}

async function measure(page, root, sub = '', key = root) {
  const result = await inspect(page, (root, sub) => {
    const el = document.querySelector(root)
    if (!el) throw Error(`Missing ${root}`)
    const nodes = [el, ...(sub ? el.querySelectorAll(sub) : [])]
    const invalid = nodes.filter(el => el.scrollWidth > el.clientWidth + 1)
      .map(el => ({ className: el.className, clientWidth: el.clientWidth, scrollWidth: el.scrollWidth }))
    const box = el.getBoundingClientRect()
    const width = document.documentElement.clientWidth
    const text = el.innerText
    const strings = [text, ...[...el.querySelectorAll('[aria-label], [title]')].flatMap(el => {
      if (!el.getClientRects().length) return []
      return [el.getAttribute('aria-label'), el.getAttribute('title')]
    })].filter(Boolean)
    const keys = strings.flatMap(text => [...text.matchAll(/(?:^|[\x20\t\n"(])((?:cxu|settings|approval)\.[\w.-]+)/g)].map(match => match[1]))
    return { rect: [box.x, box.y, box.width, box.height], visible: box.width > 0 && box.height > 0
      && getComputedStyle(el).visibility === 'visible' && box.left >= -1 && box.right <= width + 1,
    count: nodes.length, overflow: invalid, keys, text }
  }, root, sub)
  assert.ok(result.visible, `${key} bounds ${JSON.stringify(result.rect)}`)
  return result
}

function checkText(measured, labels, name) {
  for (const label of labels) assert.ok(measured.text.includes(label), `${name} missing ${label}`)
  const { count, rect, overflow, keys } = measured
  return { count, rect, overflow, keys }
}

async function settingsCheck(page, side, zh) {
  await settingsOpen(page, side)
  const labels = side === 'computer' ? (zh ? ['Windows 权限与运行时状态', '已授权应用', '桌面状态栏', '状态栏强调色']
    : ['Windows permissions and runtime', 'Authorized apps', 'Desktop status bar', 'Overlay accent color'])
    : (zh ? ['默认浏览器 backend', '扩展与运行时诊断', '已授权站点与浏览器访问']
      : ['Default browser backend', 'Extension and runtime diagnostics', 'Authorized sites and browser access'])
  await waitFor(() => inspect(page, (settings, label) => document.querySelector(settings)?.innerText.includes(label), settings, labels.at(-1)), `${side} settings loaded`, 12000)
  const view = await measure(page, settings, '.cxu-settings-card, .cxu-settings-row, .cxu-settings-panel, fieldset', side)
  const dialog = await measure(page, '[role="dialog"]')
  return { ...checkText(view, labels, side), dialog: checkText(dialog, [], 'settings dialog') }
}

async function route(page, path) {
  return inspect(page, async path => {
    const response = await fetch(path, { cache: 'no-store' })
    if (!response.ok) throw Error(`QA endpoint ${path}: HTTP ${response.status}`)
    return response.json()
  }, path)
}

async function waitApproval(page) {
  await waitFor(() => inspect(page, approval => document.querySelector(approval)?.dataset.approvalKey?.startsWith('question:'), approval), 'native confirm card', 20000)
}

async function rejectApproval(page) {
  await selectControl(page, /^(拒绝|Reject)$/, `${approval} button`)
  await waitFor(() => scrollToHit(page, marker), 'Reject is the trusted pointer hit')
  await inspect(page, marker => {
    window.__p6Reject = null
    document.addEventListener('click', event => {
      if (event.target.closest(marker)) window.__p6Reject = event.isTrusted
    }, { capture: true, once: true })
  }, marker)
  await clickStable(page, marker)
  assert.equal(await page.evaluate('window.__p6Reject'), true)
  await done(page, 4)
  assert.equal(await inspect(page, approval => document.querySelector(approval) === null, approval), true)
  assert.equal((await route(page, '/cxu/settings/computer/v1')).runtime.workerRunning, false)
  return { trusted: true, desktopWorkerRunning: false }
}

async function capture(page, dpr, file) {
  const result = await captureDpi(page, dpr, undefined, viewport)
  if (!file) return result
  await page.screenshot(file)
  const screenshot = { ...result, file }
  report.screenshots.push(screenshot)
  return screenshot
}

async function exercise(page, url) {
  const origin = new URL(url).origin
  page.on('Runtime.exceptionThrown', ({ exceptionDetails }) => report.errors.push({ type: 'exception', text: clean(exceptionDetails.exception?.description ?? exceptionDetails.text) }))
  page.on('Runtime.consoleAPICalled', ({ type, args }) => {
    if (type === 'error' || type === 'assert') report.errors.push({ type, text: clean(args.map(arg => arg.value ?? arg.description).join(' ')) })
  })
  page.on('Log.entryAdded', ({ entry }) => { if (entry.level === 'error') report.errors.push({ type: 'browser', text: clean(entry.text) }) })
  await page.send('Log.enable')
  await resize(page, 1, viewport.width, viewport.height)
  await page.send('Emulation.setUserAgentOverride', { userAgent: await page.evaluate('navigator.userAgent'), acceptLanguage: 'zh-CN,zh' })
  await page.send('Page.navigate', { url })
  await waitFor(() => inspect(page, origin => location.origin === origin && !location.search.includes('token=') && !!document.body, origin), 'Web authentication')
  await dismissOnboarding(page)
  const browserConfig = await route(page, '/cxu/settings/browser/v1')
  assert.equal(browserConfig.config.availableBackends, '', 'Only the empty backend may run')
  const uiConfig = await route(page, '/cxu/ui-config/v1')
  assert.deepEqual(Object.keys(uiConfig).sort(), ['overlay', 'version'])
  assert.equal(uiConfig.version, 1)
  assert.equal(uiConfig.overlay.enabled, true)
  assert.equal(uiConfig.overlay.accentColor, '#339cff')
  const art = await inspect(page, () => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 640, height: 360 })
    const context = canvas.getContext('2d')
    context.scale(2, 2)
    context.fillStyle = '#246bb2'; context.fillRect(0, 0, 320, 180)
    context.fillStyle = '#fff'; context.fillRect(20, 20, 280, 140)
    context.fillStyle = '#194f85'; context.fillRect(20, 20, 280, 36)
    context.fillStyle = '#fff'; context.font = 'bold 19px system-ui'; context.fillText('P6 · Synthetic preview', 34, 45)
    context.fillStyle = '#99b9d9'; context.fillRect(34, 80, 140, 7); context.fillRect(34, 106, 110, 7)
    return canvas.toDataURL('image/png')
  })
  imageSize = [640, 360]
  tools.set('P6_QA_FRAME', ['codex_browser_js', { code: `await nodeRepl.emitImage(${JSON.stringify(art)}); await new Promise(resolve => setTimeout(resolve, 3200));`,
    confirm: false, timeout_ms: 15000, reason: 'P6 synthetic PNG, empty backend' }])
  await clickLabel(page, /^(新建会话|New session|New chat)$/)
  await sendPrompt(page, 'P6_QA_COMPUTER')
  await done(page, 1)
  const activity = await findActivity(page, ['已检查电脑操控状态', 'Checked computer use status'])
  const collapsed = await activityState(page, activity, false)
  const expanded = await activityState(page, activity, true)
  assert.deepEqual(expanded.args, { action: 'status' })
  assert.equal(expanded.runtimeFound, true)
  await activityState(page, activity, false)
  await sendPrompt(page, 'P6_QA_BROWSER_STATUS')
  await done(page, 2)
  const browserActivity = await findActivity(page, ['已检查浏览器状态', 'Checked browser status'])
  await openGroup(page, `${browserActivity} .cxu-activity-hit`)
  await sendPrompt(page, 'P6_QA_FRAME')
  const live = await image(page, `${card}[data-collapsed="false"][data-state="active"]`, 'data')
  await done(page, 3)
  await openGroup(page, openPreview)
  const terminal = await image(page, card)
  assert.deepEqual(terminal.size, imageSize)
  assert.equal(terminal.sha256, live.sha256)
  const timeOrigin = await page.evaluate('performance.timeOrigin')
  const sessionPath = await page.evaluate('location.pathname')
  await page.send('Page.reload', { ignoreCache: true })
  await waitFor(() => inspect(page, before => performance.timeOrigin !== before && document.readyState === 'complete', timeOrigin).catch(() => false), 'new document after reload', 20000)
  await done(page, 3)
  assert.equal(await page.evaluate('location.pathname'), sessionPath)
  const replay = await activityState(page, activity, true)
  assert.deepEqual(replay.args, expanded.args)
  assert.equal(replay.runtimeFound, expanded.runtimeFound)
  await activityState(page, activity, false)
  await openGroup(page, openPreview)
  assert.deepEqual(await image(page, card), terminal)
  report.replay = { collapsed, expanded, replay, liveImage: live, terminalImage: terminal }

  await sendPrompt(page, 'P6_QA_CONFIRM')
  await waitApproval(page)
  assert.equal((await route(page, '/cxu/settings/computer/v1')).runtime.workerRunning, false)
  const approvalKey = await inspect(page, selector => document.querySelector(selector).dataset.approvalKey, approval)
  let matrixError
  try {
    for (const dpr of scales) for (const locale of locales) for (const theme of themes) {
      const cell = { dpr, locale, theme }
      report.cells.push(cell)
      const errorStart = report.errors.length
      const zh = locale === 'zh-CN'
      const slug = `${Math.round(dpr * 100)}-${theme}-${zh ? 'zh' : 'en'}`
      await resize(page, dpr, viewport.width, viewport.height)
      await setLocale(page, locale)
      await setTheme(page, theme)
      cell.environment = await environment(page)
      assert.equal(cell.environment.dpr, dpr)
      assert.equal(cell.environment.dark, theme === 'dark')
      assert.match(cell.environment.lang, zh ? /^zh\b/i : /^en\b/i)
      const openRow = await activityState(page, activity, true)
      assert.deepEqual(openRow.labels, zh ? ['输入', '输出'] : ['Input', 'Output'])
      cell.computer = checkText(await measure(page, activity, '.cxu-activity-header, .cxu-io-card'),
        zh ? ['电脑操控', '已检查电脑操控状态'] : ['Computer use', 'Checked computer use status'], 'computer activity')
      if (slug === '150-dark-zh') await capture(page, dpr, 'p11-web-dpi-150-activity-dark-zh.png')
      await activityState(page, activity, false)
      await openGroup(page, `${browserActivity} .cxu-activity-hit`)
      cell.browserStatus = checkText(await measure(page, browserActivity), [zh ? '已检查浏览器状态' : 'Checked browser status'], 'browser activity')
      await openGroup(page, openPreview)
      cell.browser = checkText(await measure(page, card), [zh ? '已使用浏览器' : 'Used the browser'], 'browser card')
      assert.deepEqual(await image(page, card), terminal)
      const size = await inspect(page, card => {
        const { width, height } = document.querySelector(`${card} .cxu-browser-preview`).getBoundingClientRect()
        return [width, height]
      }, card)
      assert.deepEqual(size, [54, 36], 'browser thumbnail CSS size')
      cell.browser.thumbnail = size
      await clickStable(page, openPreview)
      await waitFor(() => inspect(page, pane => {
        const rect = document.querySelector(pane)?.getBoundingClientRect()
        return rect?.width > 0 && rect.right <= innerWidth + 1
      }, pane), 'browser sidebar entered viewport')
      assert.deepEqual(await image(page, pane), terminal)
      cell.preview = checkText(await measure(page, pane), zh ? ['浏览器预览', '已完成'] : ['Browser preview', 'Completed'], 'browser preview')
      assert.equal(await inspect(page, card => document.querySelector(card).dataset.panelOpen, card), 'true')
      cell.screenshot = await capture(page, dpr, new Set(['100-light-zh', '125-dark-en', '150-light-en', '150-dark-zh']).has(slug) ? `p11-web-dpi-${slug}.png` : undefined)
      await clickStable(page, `${pane} .cxu-browser-panel-close`)
      await waitFor(() => inspect(page, card => document.querySelector(card)?.dataset.panelOpen === 'false', card), 'browser preview closed')
      assert.ok(await scrollToHit(page, `${approval} button`), 'approval visible')
      const native = await measure(page, approval, 'button')
      cell.approval = checkText(native, [zh ? '拒绝' : 'Reject', zh ? '确认执行' : 'Confirm action', 'P6 DPI QA'], 'native approval')
      const actions = await inspect(page, approval => {
        const el = document.querySelector(approval)
        return { key: el.dataset.approvalKey, labels: [...el.querySelectorAll('button:not([aria-haspopup="dialog"])')].map(btn => btn.innerText.trim()),
          slot: el.closest('[data-slot]')?.dataset.slot }
      }, approval)
      assert.deepEqual(actions, { key: approvalKey, labels: zh ? ['拒绝', '确认执行'] : ['Reject', 'Confirm action'], slot: 'conversation.composer' })
      cell.approval.labels = actions.labels
      if (slug === '150-dark-en') await capture(page, dpr, 'p11-web-dpi-150-approval-dark-en.png')
      cell.computerSettings = await settingsCheck(page, 'computer', zh)
      if (slug === '125-light-zh') await capture(page, dpr, 'p11-web-dpi-125-settings-light-zh.png')
      cell.browserSettings = await settingsCheck(page, 'browser', zh)
      if (slug === '150-dark-en') await capture(page, dpr, 'p11-web-dpi-150-settings-browser-dark-en.png')
      await settingsClose(page)
      cell.errors = report.errors.length - errorStart
      const panels = [cell.computer, cell.browserStatus, cell.browser, cell.preview, cell.approval,
        cell.computerSettings, cell.computerSettings.dialog, cell.browserSettings, cell.browserSettings.dialog]
      cell.overflow = panels.reduce((count, panel) => count + panel.overflow.length, 0)
      cell.bareKeys = panels.reduce((count, panel) => count + panel.keys.length, 0)
      cell.ok = cell.overflow === 0 && cell.bareKeys === 0 && cell.errors === 0
    }
  } catch (error) {
    matrixError = error
    report.matrixFailure = clean(error.stack ?? error)
    report.visibleControls = await controlList(page).catch(() => [])
  } finally {
    if (await inspect(page, modal => !!document.querySelector(modal), modal)) await settingsClose(page)
    const close = `${pane} .cxu-browser-panel-close`
    if (await inspect(page, close => !!document.querySelector(close), close)) {
      await clickStable(page, close)
      await waitFor(() => inspect(page, card => document.querySelector(card)?.dataset.panelOpen === 'false', card), 'sidebar closed before reject')
    }
    report.rejected = await rejectApproval(page)
  }
  if (matrixError) throw matrixError
}

// DSH v4 stores independent Zstd frames in one journal. Wait until the final frame is committed.
function journalFrames(bytes) {
  const records = []
  let offset = 0
  while (offset + 5 <= bytes.length) {
    const start = offset
    assert.equal(bytes.readUInt32LE(offset), 0xfd2fb528, 'DSH journal Zstd magic')
    const descriptor = bytes[offset + 4], single = Boolean(descriptor & 32)
    offset += 5 + Number(!single) + [0, 1, 2, 4][descriptor & 3] + [single ? 1 : 0, 2, 4, 8][descriptor >> 6]
    let final = false
    while (!final && offset + 3 <= bytes.length) {
      const header = bytes.readUIntLE(offset, 3)
      final = Boolean(header & 1)
      const type = (header >> 1) & 3
      assert.notEqual(type, 3)
      offset += 3 + (type === 1 ? 1 : header >> 3)
    }
    offset += descriptor & 4
    if (!final || offset > bytes.length) break
    records.push(...zstdDecompressSync(bytes.subarray(start, offset)).toString('utf8').trim().split('\n').filter(Boolean).map(JSON.parse))
  }
  return records
}

async function audit(home) {
  const directory = join(home, 'sessions')
  const names = (await readdir(directory, { recursive: true })).filter(name => basename(name) === 'session.v4.jsonl.zstd')
  const journals = (await Promise.all(names.map(async file => ({ session: basename(dirname(file)),
    records: journalFrames(await readFile(join(directory, file))) })))).filter(journal => journal.records.some(record => record.type === 'tool/call'))
  assert.equal(journals.length, 1, 'all QA tools ran in the same isolated session')
  const { session, records } = journals[0]
  const calls = records.filter(record => record.type === 'tool/call')
  const results = records.filter(record => record.type === 'tool/result')
  const expected = ['P6_QA_COMPUTER', 'P6_QA_BROWSER_STATUS', 'P6_QA_FRAME', 'P6_QA_CONFIRM'].map(key => tools.get(key))
  assert.deepEqual(calls.map(call => call.data.name), expected.map(([name]) => name))
  const entries = calls.map((call, index) => {
    assert.deepEqual(JSON.parse(call.data.arguments), expected[index][1])
    const result = results.find(record => record.data.message?.toolCallId === call.data.callId)
    assert.ok(result)
    const { message, meta } = result.data
    if (index === 3) {
      assert.equal(message.isError, true)
      assert.ok(message.content.some(item => item.type === 'text' && item.text.includes('用户未批准本次操作')))
    } else {
      assert.equal(meta.cxu.status, 'completed')
      if (index === 2) {
        assert.deepEqual([meta.cxu.frameRef?.width, meta.cxu.frameRef?.height], imageSize)
        assert.equal(meta.cxu.frameRef.attachmentId, `sha256:${report.replay.terminalImage.sha256}`)
      }
    }
    return { tool: call.data.name, callSeq: call.seq, resultSeq: result.seq,
      ...(index === 3 ? { decision: 'denied' } : { status: meta.cxu.status }),
      ...(index === 2 && { frame: imageSize, attachment: meta.cxu.frameRef.attachmentId }) }
  })
  return { session, entries }
}

const home = await mkdtemp(join(tmpdir(), 'p6-dpi-web-'))
const tag = `p6-dpi-web-chrome-${randomUUID()}`
const markers = [basename(home), tag]
let dsh, port, fixturePort, ownedPids = []
try {
  fixturePort = await startServer(fixture)
  const profile = join(home, 'profiles', 'web')
  await mkdir(join(profile, 'node_modules'), { recursive: true })
  const linked = join(profile, 'node_modules', plugin)
  await symlink(repo, linked, 'junction')
  assert.equal((await realpath(linked)).toLowerCase(), repo.toLowerCase())
  await writeFile(join(profile, 'package.json'), JSON.stringify({ name: 'dsh-profile-web', private: true,
    dependencies: { [plugin]: `link:${repo.replaceAll('\\', '/')}` },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', plugin], patchReload: 'live' } } }))
  await writeFile(join(profile, 'cordis.yml'), '[]\n')
  await writeFile(join(profile, 'cordis.patch.yml'), `- id: llm-deepseek
  config:
    baseURL: http://127.0.0.1:${fixturePort}
    apiKeyEnv: CXU_P6_FIXTURE_KEY
- id: permission
  config:
    presets:
      danger-full-access:
        sandbox: danger-full-access
        approval: never
    defaultPreset: danger-full-access
- id: ${plugin}
  name: ${plugin}
  config:
    toolActivation: always
    browser:
      availableBackends: ''
      approvalTimeoutMs: 8000
    computer:
      legacyTools: true
      approvalTimeoutMs: 600000
`)
  const patch = join(home, 'launch-marker.yml')
  await writeFile(patch, '[]\n')
  dsh = spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `""${cli}" --profile web --patch "${patch}" --host 127.0.0.1 --port 0 --no-open 2>&1"`], {
    cwd: repo, env: { ...process.env, DSH_HOME: home, DSH_PERMISSION_MODE: 'danger-full-access', CXU_P6_FIXTURE_KEY: 'sk-local-p6-dpi-fixture' },
    stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, windowsVerbatimArguments: true,
  })
  const url = await childLine(dsh, dsh.stdout, line => /http:\/\/127\.0\.0\.1:\d+\/\?token=[\w.%~+-]+/.exec(line)?.[0], 'isolated DSH Web startup', 45000)
  dsh.stdout.resume()
  port = Number(new URL(url).port)
  assert.ok(port && port !== fixturePort && port !== 3080)
  report.launch = { profile: 'web', cliPort: 0, port, fixturePort, noOpen: true, isolatedHome: basename(home), browserBackend: '' }
  await withChrome(async page => {
    try { await exercise(page, url) }
    catch (error) {
      report.visibleControls ??= await controlList(page).catch(() => [])
      throw error
    } finally { ownedPids = processIds(await processTree(markers, [dsh.pid])) }
  }, { tag })
  report.audit = await audit(home)
  assert.deepEqual((await readdir(home, { recursive: true })).filter(name => /computer-home-/.test(name)), [], 'Desktop worker home')
  report.desktopWorkerHomes = 0
  assert.deepEqual(report.errors, [])
  assert.deepEqual(report.fixtureErrors, [])
  assert.equal(report.cells.filter(cell => cell.ok).length, 12)
} catch (error) {
  report.failure = clean(error.stack ?? error)
  process.exitCode = 1
} finally {
  const result = await Promise.allSettled([stopProcessTree(dsh), fixture.listening ? closeServer(fixture) : undefined])
  try {
    const failures = result.filter(item => item.status === 'rejected')
    assert.deepEqual(failures, [])
    assert.ok(basename(home).startsWith('p6-dpi-web-') && resolve(home).startsWith(resolve(tmpdir()) + '\\'))
    await rm(home, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 })
    report.cleanup = { webClosed: port ? await checkPortClosed(port) : null, fixtureClosed: fixturePort ? await checkPortClosed(fixturePort) : null,
      processTree: await processTree(markers, dsh?.pid ? [...ownedPids, dsh.pid] : []),
      dshHomeRemoved: await directoryRemoved(home), chromeProfiles: await chromeProfiles(tag) }
    assert.deepEqual(report.cleanup.processTree, [])
    assert.deepEqual(report.cleanup.chromeProfiles, [])
    assert.equal(report.cleanup.dshHomeRemoved, true)
  } catch (error) {
    report.cleanupFailure = clean(error.stack ?? error)
    process.exitCode = 1
  }
}
console.log(JSON.stringify(report))

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { createConnection } from 'node:net'
import { childLine, stopProcessTree, waitFor, withChrome } from './chrome.mjs'

const port = 3080
const origin = `http://127.0.0.1:${port}`
const cli = process.env.CXU_DSH_CLI ?? 'D:\\Program Files\\DeepSeek Harness\\resources\\runtime\\cli\\bin\\dsh.cmd'

function listening() {
  return new Promise(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port })
    socket.setTimeout(1000)
    const finish = value => { socket.destroy(); resolve(value) }
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
    socket.once('timeout', () => finish(false))
  })
}

async function openWeb(page, url) {
  await page.send('Page.navigate', { url })
  await waitFor(() => page.evaluate(`location.origin === ${JSON.stringify(origin)} && !location.search.includes('token=') && !!document.body`), 'Web authentication')
}

async function clickLabel(page, selector, pattern, timeout) {
  const target = '[data-cxu-qa-control]'
  await waitFor(() => page.evaluate(`(() => {
    document.querySelector(${JSON.stringify(target)})?.removeAttribute('data-cxu-qa-control');
    const re = ${pattern};
    const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(el =>
      el.getBoundingClientRect().width > 0 && re.test(el.getAttribute('aria-label') || el.textContent.trim()));
    if (el) el.setAttribute('data-cxu-qa-control', '');
    return Boolean(el);
  })()`), String(pattern), timeout)
  await page.click(target)
}

const activity = '[data-cxu="activity-row"]'
const hit = `${activity} .cxu-activity-hit`
const composer = '[role="textbox"][contenteditable="true"]'

async function observe(page) {
  const endpoints = new Map()
  const errors = []
  const clean = value => String(value ?? '').replace(/([?&]token=)[^\s&]+/gi, '$1[redacted]')
  page.on('Runtime.exceptionThrown', ({ exceptionDetails }) => errors.push(clean(exceptionDetails.exception?.description ?? exceptionDetails.text)))
  page.on('Runtime.consoleAPICalled', ({ type, args }) => {
    if (type === 'error' || type === 'assert') errors.push(clean(args.map(arg => arg.value ?? arg.description).join(' ')))
  })
  page.on('Log.entryAdded', ({ entry }) => {
    if (entry.level === 'error') errors.push(clean(entry.text))
  })
  page.on('Network.requestWillBeSent', ({ requestId, request }) => {
    const { pathname } = new URL(request.url)
    if (pathname === '/cxu/ui-config/v1' || pathname === '/cxu/ui-state/v1') {
      const payload = request.postData && JSON.parse(request.postData)
      endpoints.set(requestId, { pathname, method: request.method, payload })
    }
  })
  page.on('Network.responseReceived', ({ requestId, response }) => {
    if (endpoints.has(requestId)) endpoints.get(requestId).status = response.status
  })
  page.on('Network.loadingFinished', ({ requestId }) => {
    const entry = endpoints.get(requestId)
    if (!entry) return
    if (entry.pathname === '/cxu/ui-config/v1' && entry.method === 'GET' && entry.status === 200) {
      void page.send('Network.getResponseBody', { requestId }).then(({ body }) => {
        entry.config = JSON.parse(body)
      }).catch(() => {})
    }
  })
  await page.send('Network.enable')
  await page.send('Log.enable')
  return { endpoints, errors }
}

async function readActivity(page) {
  return page.evaluate(`(() => {
    const row = document.querySelector(${JSON.stringify(activity)});
    if (!row) return null;
    const reveal = row.querySelector('.cxu-activity-reveal');
    const labels = [...row.querySelectorAll('.cxu-io-label')].map(el => el.textContent);
    const [argsText, statusText] = [...row.querySelectorAll('.cxu-io-text')].map(el => el.textContent);
    const parse = value => { try { return JSON.parse(value); } catch { return null; } };
    const args = parse(argsText);
    const status = parse(statusText);
    const style = getComputedStyle(row);
    const token = name => style.getPropertyValue(name).trim();
    return { slot: row.closest('[data-slot="tool.call.toolview"]')?.dataset.slot ?? null,
      title: row.querySelector('.cxu-activity-title')?.textContent,
      summary: row.querySelector('.cxu-activity-summary')?.textContent,
      state: row.dataset.state, expanded: row.dataset.expanded,
      ariaExpanded: row.querySelector('.cxu-activity-hit')?.getAttribute('aria-expanded'),
      labels, args: args?.action === 'status' ? {action: args.action} : null,
      status: status && {runtime_found: status.runtime_found, runtime_loaded: status.runtime_loaded,
        native_call_verified: status.native_call_verified, platform: status.platform, runtime_version: status.runtime_version},
      statusTextSize: statusText?.length, detailsHeight: reveal?.getBoundingClientRect().height, inert: reveal?.inert,
      overflow: reveal && getComputedStyle(reveal).overflow, settled: reveal?.dataset.settled === 'true',
      bodyDark: document.body.hasAttribute('data-ds-dark-theme'),
      text: token('--cxu-text'), hostText: token('--dsw-alias-label-primary'),
      surface: token('--cxu-surface'), hostSurface: token('--dsw-alias-bg-base') };
  })()`)
}

async function sendStatus(page) {
  await waitFor(() => page.evaluate(`Boolean(document.querySelector(${JSON.stringify(composer)}))`), 'new session composer')
  await page.click(composer)
  await page.send('Input.insertText', { text: 'P2-G 只读验收。请只调用一次 codex_computer_read，参数严格为 {"action":"status"}。不要调用其他工具或访问、操作、激活桌面。收到状态后只回复 CXU_P2_STATUS_OK。' })
  await clickLabel(page, 'button', /^(发送消息|Send message)$/)
}

async function toolGroupHitGeometry(page) {
  return page.evaluate(`(() => {
    const hit = document.querySelector(${JSON.stringify(hit)});
    if (!hit) return null;
    const describe = el => {
      const css = getComputedStyle(el);
      return { tag: el.tagName, className: el.getAttribute('class'), rect: el.getBoundingClientRect().toJSON(),
        overflow: css.overflow, pointerEvents: css.pointerEvents, zIndex: css.zIndex, opacity: css.opacity };
    };
    const ancestors = [];
    for (let el = hit; el && el !== document.body; el = el.parentElement) {
      ancestors.push(describe(el));
      if (/V4vHZW_column/.test(el.getAttribute('class') ?? '')) break;
    }
    const r = hit.getBoundingClientRect();
    const point = [r.x + r.width / 2, r.y + r.height / 2];
    return { ancestors, point, elements: document.elementsFromPoint(...point).map(el => [el.tagName, el.getAttribute('class')]) };
  })()`)
}

async function openToolGroup(page) {
  const hitTest = () => page.evaluate(`(() => {
    const hit = document.querySelector(${JSON.stringify(hit)});
    if (!hit) return false;
    hit.scrollIntoView({block: 'nearest'});
    const r = hit.getBoundingClientRect();
    return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === hit;
  })()`)
  const before = await toolGroupHitGeometry(page)
  for (const pattern of [/^(已完成|Completed|Worked for)/, /^(已调用工具|Called tools|Tools called|Used tools)/]) {
    if (await hitTest()) break
    if (await clickLabel(page, 'button, [role="button"], summary', pattern, 1800).then(() => true, () => false)) await delay(400)
  }
  try {
    await waitFor(hitTest, 'ActivityRow in the historical tool group', 1500)
    return { before, after: await toolGroupHitGeometry(page) }
  } catch (error) {
    const buttons = await page.evaluate(`[...document.querySelectorAll('button,[role="button"],summary')].filter(el => el.getClientRects().length)
      .map(el => [el.getAttribute('aria-expanded'), el.getAttribute('aria-label'), el.textContent.trim().slice(0, 100)])
      .filter(item => item[0] !== null || /工具|tool|已完成|Completed/i.test(item[2]))`)
    throw new Error(`${error.message} ${JSON.stringify({ buttons, row: await readActivity(page), geometry: await toolGroupHitGeometry(page) })}`)
  }
}

async function setExpanded(page, expanded) {
  const desired = String(expanded)
  let interaction
  if ((await readActivity(page))?.expanded !== desired) {
    interaction = await page.evaluate(`(() => {
      const hit = document.querySelector(${JSON.stringify(hit)});
      hit.scrollIntoView({block: 'center'});
      const r = hit.getBoundingClientRect();
      const target = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      window.__cxuQaClick = undefined;
      document.addEventListener('click', event => { window.__cxuQaClick = {
        trusted: event.isTrusted, hit: event.target === hit, tag: event.target.tagName, class: event.target.className,
      }; }, {capture: true, once: true});
      return { target: target?.className, bounds: r.toJSON(), disabled: hit.disabled, pointer: getComputedStyle(hit).pointerEvents };
    })()`)
    await page.click(hit)
  }
  try {
    return await waitFor(async () => {
      const row = await readActivity(page)
      return row?.expanded === desired && row.ariaExpanded === desired
        && (expanded ? !row.inert && row.detailsHeight > 0 && row.settled && row.overflow === 'visible'
          : row.inert && row.detailsHeight === 0 && row.overflow === 'hidden') && row
    }, expanded ? 'ActivityRow expanded' : 'ActivityRow collapsed', 1500)
  } catch (error) {
    const click = await page.evaluate('window.__cxuQaClick')
    throw new Error(`${error.message} ${JSON.stringify({ interaction, click, row: await readActivity(page) })}`)
  }
}

async function capture(page, filename) {
  const region = await page.evaluate(`(() => {
    const row = document.querySelector(${JSON.stringify(activity)});
    const header = row.querySelector('.cxu-activity-hit');
    header.scrollIntoView({block: 'start', inline: 'nearest', behavior: 'instant'});
    const r = row.getBoundingClientRect();
    const h = header.getBoundingClientRect();
    if (document.elementFromPoint(h.x + h.width / 2, h.y + h.height / 2) !== header) throw Error('ActivityRow header is clipped before screenshot');
    const x = Math.max(0, Math.floor(r.left - 18));
    const y = Math.max(0, Math.floor(r.top - 7));
    return { x, y, width: Math.min(innerWidth - x, Math.ceil(r.width + 36)),
      height: Math.min(innerHeight - y, Math.ceil(r.height + 21), 407), scale: 1 };
  })()`)
  await page.screenshot(filename, false, region)
}

async function setColorScheme(page, scheme) {
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] })
  return waitFor(async () => {
    const row = await readActivity(page)
    return row?.bodyDark === (scheme === 'dark') && row
  }, `DSH system theme ${scheme}`, 2500)
}

if (await listening()) throw new Error(`Port ${port} is already occupied`)
const dsh = spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `""${cli}" --profile web --no-open 2>&1"`], {
  stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, windowsVerbatimArguments: true,
})
try {
  const url = await childLine(dsh, dsh.stdout, line => line.match(/http:\/\/127\.0\.0\.1:3080\/\?token=[\w.%~+-]+/)?.[0], 'DSH Web startup', 45000)
  dsh.stdout.resume()
  const evidence = await withChrome(async page => {
    const evidence = await observe(page)
    const userAgent = await page.evaluate('navigator.userAgent')
    await page.send('Emulation.setUserAgentOverride', { userAgent, acceptLanguage: 'zh-CN,zh' })
    await openWeb(page, url)
    await clickLabel(page, 'button', /^(新建会话|New session|New chat)$/)
    await sendStatus(page)
    const statusDone = `document.body.innerText.split('\\n').some(line => line.trim() === 'CXU_P2_STATUS_OK')
      && ![...document.querySelectorAll('button')].some(el => /^(停止生成|Stop generating)$/.test(el.getAttribute('aria-label') || ''))`
    await waitFor(() => page.evaluate(statusDone), 'completed status turn', 55000)
    const groups = await openToolGroup(page)
    const live = await setExpanded(page, false)
    const expanded = await setExpanded(page, true)
    const collapsed = await setExpanded(page, false)
    const light = await setColorScheme(page, 'light')
    await capture(page, 'p2-web-activity-light.png')
    await page.send('Emulation.setUserAgentOverride', { userAgent, acceptLanguage: 'en-US,en' })
    await page.send('Page.reload')
    await waitFor(() => page.evaluate(statusDone), 'saved status turn after page refresh', 20000)
    const replayGroups = await openToolGroup(page)
    const replay = await setExpanded(page, true)
    const dark = await setColorScheme(page, 'dark')
    await capture(page, 'p2-web-activity-dark.png')
    await setColorScheme(page, 'light')
    const endpoints = [...evidence.endpoints.values()]
    const report = { live, expanded, collapsed, replay, light, dark, endpoints, errors: evidence.errors }
    if (process.argv.includes('--group-geometry')) report.toolGroups = { live: groups, replay: replayGroups }
    assert.equal(live.slot, 'tool.call.toolview')
    assert.equal(live.state, 'completed')
    assert.equal(live.title, '电脑操控')
    assert.equal(live.summary, '已检查电脑操控状态')
    for (const row of [light, dark]) {
      assert.ok(row.hostText && row.hostSurface, 'DSH theme tokens must be available')
      assert.equal(row.text, row.hostText)
      assert.equal(row.surface, row.hostSurface)
    }
    assert.notEqual(light.surface, dark.surface)
    assert.equal(replay.slot, 'tool.call.toolview')
    assert.equal(replay.title, 'Computer use')
    assert.equal(replay.summary, 'Checked computer use status')
    assert.deepEqual(expanded.labels, ['输入', '输出'])
    assert.deepEqual(replay.labels, ['Input', 'Output'])
    assert.deepEqual(replay.args, { action: 'status' })
    assert.deepEqual(replay.status, expanded.status)
    assert.equal(replay.statusTextSize, expanded.statusTextSize)
    assert.ok(replay.status?.runtime_found)
    const config = endpoints.find(v => v.config)?.config
    assert.ok(config, 'missing authenticated UI config response')
    assert.deepEqual(Object.keys(config).sort(), ['overlay', 'version'])
    assert.equal(config.version, 1)
    assert.equal(typeof config.overlay.enabled, 'boolean')
    assert.match(config.overlay.accentColor, /^#[0-9a-f]{6}$/i)
    assert.ok(config.overlay.locale)
    assert.match(config.overlay.direction, /^(ltr|rtl)$/)
    assert.ok(endpoints.some(v => v.method === 'POST' && v.status === 200 && v.payload?.colorScheme === 'dark'))
    assert.equal(evidence.errors.length, 0)
    return report
  })
  console.log(JSON.stringify(evidence))
} finally {
  await stopProcessTree(dsh)
  await waitFor(async () => !await listening(), 'port 3080 to close', 5000)
}

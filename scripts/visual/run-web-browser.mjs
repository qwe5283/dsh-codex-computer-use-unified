import assert from 'node:assert/strict'
import { spawn, execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { stat, readFile, readdir, realpath, mkdtemp, writeFile, rm } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { tmpdir, homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { zstdDecompressSync } from 'node:zlib'
import { childLine, stopProcessTree, waitFor, withChrome } from './chrome.mjs'

const repo = fileURLToPath(new URL('../../', import.meta.url))
const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
const cli = process.env.CXU_DSH_CLI ?? 'D:\\Program Files\\DeepSeek Harness\\resources\\runtime\\cli\\bin\\dsh.cmd'
const plugin = 'dsh-codex-computer-use-unified'
const css = {
  activity: '[data-cxu="activity-row"]', card: '[data-cxu="browser-card"]',
  header: 'button.cxu-browser-header-hit', summaryOpen: '.cxu-browser-card-open', pane: '[data-cxu="browser-preview-pane"]',
  composer: '[role="textbox"][contenteditable="true"]', group: 'button, [role="button"], summary',
}
const feedPath = '/cxu/livefeed/v1'
const report = { checks: {}, screenshots: [] }
const clean = text => String(text ?? '').replace(/([?&]token=)[^\s&"'<>]+/gi, '$1[redacted]').replace(/data:image\/[^;,\s]+;base64,[\w+/=]+/g, '[synthetic PNG]')
const mark = (name, detail) => { report.checks[name] = detail }
const run = promisify(execFile)
const near = (a, b) => Math.abs(a - b) <= 1

async function newerThan(directory, mtime) {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const file = join(directory, item.name)
    if (item.isDirectory()) await newerThan(file, mtime)
    else assert.ok((await stat(file)).mtimeMs <= mtime, `Rebuild lib/client.js before the run: ${file}`)
  }
}

async function processTree(marker, rootPid = 0) {
  const quote = value => `'${value.replaceAll("'", "''")}'`
  // Report PID/name only; never echo any command line or its credentials.
  const powershell = `$ps = @(Get-CimInstance Win32_Process -ErrorAction Stop); $ids = @(); if (${rootPid} -gt 0) { $ids += ${rootPid} }; foreach ($p in $ps) { if ($p.Name -in @('chrome.exe','cmd.exe','DeepSeek Harness.exe','node.exe','dsh.exe') -and $p.CommandLine -and $p.CommandLine.Contains(${quote(marker)})) { $ids += [int]$p.ProcessId } }; do { $n = $ids.Count; foreach ($p in $ps) { if ($ids -contains [int]$p.ParentProcessId -and $ids -notcontains [int]$p.ProcessId) { $ids += [int]$p.ProcessId } } } while ($n -ne $ids.Count); foreach ($p in $ps) { if ($ids -contains [int]$p.ProcessId -and $p.ProcessId -ne $PID) { "$($p.ProcessId):$($p.Name)" } }`
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', powershell], { windowsHide: true, timeout: 12000 })
  return stdout.trim().split(/\r?\n/).filter(Boolean)
}

function listening(port) {
  return new Promise(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port })
    const finish = value => { socket.destroy(); resolve(value) }
    socket.setTimeout(500)
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
    socket.once('timeout', () => finish(false))
  })
}

async function openControl(page, selector, pattern, timeout = 8000) {
  const target = '[data-cxu-qa-control]'
  await waitFor(() => page.evaluate(`(() => {
    document.querySelector(${JSON.stringify(target)})?.removeAttribute('data-cxu-qa-control');
    const candidates = [...document.querySelectorAll(${JSON.stringify(selector)})].filter(el => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility === 'visible'
        && ${pattern}.test(el.getAttribute('aria-label') || el.textContent.trim());
    });
    const el = candidates.at(-1);
    if (el) el.setAttribute('data-cxu-qa-control', '');
    return Boolean(el);
  })()`), String(pattern), timeout)
  await page.click(target)
}

async function openGroup(page, target) {
  const hit = () => page.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(target)});
    if (!el) return false;
    el.scrollIntoView({block: 'center', behavior: 'instant'});
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  })()`)
  for (const pattern of [/^(已完成|Completed|Worked for)/, /^(已调用工具|Called tools|Tools called|Used tools)/]) {
    if (await hit()) return
    if (await openControl(page, css.group, pattern, 1300).then(() => true, () => false)) await delay(400)
  }
  try {
    await waitFor(hit, `unclipped ${target}`, 2500)
  } catch (error) {
    const diagnosis = await page.evaluate(`(() => {
      const target = document.querySelector(${JSON.stringify(target)});
      const ancestors = [];
      for (let el = target; el && el !== document.body && ancestors.length < 12; el = el.parentElement) {
        const r = el.getBoundingClientRect(), s = getComputedStyle(el);
        ancestors.push([el.tagName, el.getAttribute('class'), r.x,r.y,r.width,r.height,s.overflow]);
      }
      return { ancestors, visibleButtons: [...document.querySelectorAll(${JSON.stringify(css.group)})].filter(el => el.getBoundingClientRect().height > 0)
        .map(el => [el.getAttribute('aria-expanded'), el.getAttribute('aria-label'), el.textContent.trim().slice(0,65)])
        .filter(item => item[0] !== null || /^(已完成|Completed|Worked for|已调用工具|Called tools|Tools called|Used tools)/.test(item[2])) };
    })()`)
    throw new Error(`${error.message}: ${JSON.stringify({ ...diagnosis, card: await inspectCard(page) })}`)
  }
}

async function closePane(page, label) {
  const selector = `${css.pane} .cxu-browser-panel-close`
  const point = await waitFor(() => page.evaluate(`(async () => {
    const button = document.querySelector(${JSON.stringify(selector)});
    if (!button) return null;
    const xy = () => { const r = button.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; };
    const before = xy();
    for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
    const current = xy();
    return Math.hypot(before.x-current.x,before.y-current.y) < 0.25
      && button.contains(document.elementFromPoint(current.x,current.y)) ? current : null;
  })()`), `${label} close button stable and hit-testable`, 3200)
  await page.evaluate(`(() => {
    window.__cxuCloseHit = null;
    document.addEventListener('click', event => {
      window.__cxuCloseHit = { trusted: event.isTrusted, target: event.target.closest('button')?.className };
    }, { capture: true, once: true });
  })()`)
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', buttons: 1, clickCount: 1 })
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 })
  const click = await page.evaluate('window.__cxuCloseHit')
  assert.deepEqual(click, { trusted: true, target: 'cxu-browser-panel-close' }, `${label} close input missed; coordinates ${JSON.stringify(point)}`)
  await waitFor(async () => (await inspectCard(page))?.panelOpen === 'false', `closing ${label} resets panelOpen`, 3000)
  return click
}

async function sendPrompt(page, text) {
  await waitFor(() => page.evaluate(`Boolean(document.querySelector(${JSON.stringify(css.composer)}))`), 'QA composer')
  await page.click(css.composer)
  await page.send('Input.insertText', { text })
  await openControl(page, 'button', /^(发送消息|Send message)$/)
}

function done(page, marker, timeout = 55000) {
  return waitFor(() => page.evaluate(`document.body?.innerText.split('\\n').some(line => line.trim() === ${JSON.stringify(marker)})
    && ![...document.querySelectorAll('button')].some(el => /^(停止生成|Stop generating)$/.test(el.getAttribute('aria-label') || ''))`), `completed ${marker}`, timeout)
}

async function inspectCard(page, selector = css.card) {
  return page.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const img = el.querySelector('img.cxu-browser-frame:not([aria-hidden="true"])');
    const view = el.querySelector('.cxu-browser-preview, .cxu-browser-pane-preview');
    const heading = el.querySelector('.cxu-browser-title, .cxu-browser-pane-heading');
    const placeholder = el.querySelector('.cxu-browser-panel-placeholder');
    const bounds = view?.getBoundingClientRect();
    const styles = getComputedStyle(el);
    const hostRadius = el.dataset.summaryFrame === 'true' ? '--dsw-radius-lg' : '--dsw-radius-xl';
    const pixel = img && img.complete && img.naturalWidth ? (() => {
      const c = document.createElement('canvas'); c.width = c.height = 1;
      const g = c.getContext('2d'); g.drawImage(img, 0, 0, 1, 1);
      return Array.from(g.getImageData(0, 0, 1, 1).data);
    })() : null;
    return { ...el.dataset, slot: el.closest('[data-slot]')?.dataset.slot, heading: heading?.textContent,
      view: bounds && [bounds.width,bounds.height], image: img && { dimensions: [img.naturalWidth,img.naturalHeight], pixel,
        kind: new URL(img.src).protocol, objectFit: getComputedStyle(img).objectFit }, bodyDark: document.body.hasAttribute('data-ds-dark-theme'),
      placeholder: placeholder && { visible: placeholder.dataset.visible === 'true', text: placeholder.textContent,
        hidden: placeholder.getAttribute('aria-hidden'), bottomHidden: el.querySelector('.cxu-browser-preview-content')?.getAttribute('aria-hidden') },
      header: el.querySelector('.cxu-browser-header-hit')?.tagName, openTarget: Boolean(el.querySelector('.cxu-browser-card-open')),
      radius: styles.getPropertyValue('--cxu-browser-card-radius').trim(), hostRadius: styles.getPropertyValue(hostRadius).trim(),
      paneState: el.querySelector('.cxu-browser-pane-state')?.textContent };
  })()`)
}

async function observe(page) {
  const errors = [], requests = new Map(), frames = [], inFlight = new Set()
  let reloaded = false
  page.on('Runtime.exceptionThrown', ({ exceptionDetails }) => errors.push(clean(exceptionDetails.exception?.description ?? exceptionDetails.text)))
  page.on('Runtime.consoleAPICalled', ({ type, args }) => {
    if (type === 'error' || type === 'assert') errors.push(clean(args.map(arg => arg.value ?? arg.description).join(' ')))
  })
  page.on('Log.entryAdded', ({ entry }) => { if (entry.level === 'error') errors.push(clean(entry.text)) })
  page.on('Network.requestWillBeSent', ({ requestId, request }) => {
    const url = new URL(request.url)
    if (url.pathname === feedPath) requests.set(requestId, { after: Number(url.searchParams.get('after')), reloaded })
  })
  page.on('Network.responseReceived', ({ requestId, response }) => { if (requests.has(requestId)) requests.get(requestId).status = response.status })
  page.on('Network.loadingFinished', ({ requestId }) => {
    const request = requests.get(requestId)
    if (!request || request.status !== 200) return
    const work = page.send('Network.getResponseBody', { requestId }).then(({ body }) => {
      const response = JSON.parse(body)
      for (const event of response.events) if (event.type === 'frame') {
        const { seq, sessionId, callId, frameId, width, height, sentAt } = event
        frames.push({ seq, sessionId, callId, frameId, width, height, sentAt, feedState: response.state })
      }
    }).catch(error => { request.inspectError = clean(error.message) })
    inFlight.add(work)
    void work.finally(() => inFlight.delete(work))
  })
  await page.send('Network.enable')
  await page.send('Log.enable')
  return { errors, requests, frames, setReloaded() { reloaded = true }, flush: () => Promise.all([...inFlight]) }
}

async function authProbe(page, origin) {
  const cookie = (await page.send('Network.getCookies', { urls: [origin] })).cookies
    .map(({ name, value }) => `${name}=${value}`).join('; ')
  assert.ok(cookie, 'isolated Web launch did not set a cookie')
  const ids = `sessionId=qa-${randomUUID()}&callId=absent&after=0`
  const request = (query, headers) => fetch(`${origin}${feedPath}?${query}`, { headers, redirect: 'error', signal: AbortSignal.timeout(4000) })
  const [anonymous, allowed, bad] = await Promise.all([request(ids), request(ids, { cookie }), request('sessionId=qa&after=-1', { cookie })])
  const result = { anonymous: anonymous.status, authenticated: allowed.status, invalid: bad.status,
    cacheControl: allowed.headers.get('Cache-Control'), body: await allowed.json() }
  assert.ok([401, 403].includes(result.anonymous))
  assert.equal(result.authenticated, 200)
  assert.equal(result.invalid, 400)
  assert.equal(result.cacheControl, 'no-store')
  assert.deepEqual(result.body, { version: 1, state: 'absent', events: [] })
  mark('auth', result)
}

async function screenshot(page, filename, selector, { paired } = {}) {
  const clip = await page.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    el.scrollIntoView({block:'center', behavior:'instant'});
    const box = el.getBoundingClientRect();
    const other = ${paired ? `document.querySelector(${JSON.stringify(paired)})?.getBoundingClientRect()` : 'null'};
    const x = Math.max(0, Math.floor(Math.min(box.left, other?.left ?? box.left) - 10));
    const y = Math.max(0, Math.floor(Math.min(box.top, other?.top ?? box.top) - 8));
    return { x, y, width: Math.min(innerWidth - x, Math.ceil(Math.max(box.right, other?.right ?? box.right) - x + 8)),
      height: Math.min(innerHeight - y, Math.ceil(Math.max(box.bottom, other?.bottom ?? box.bottom) - y + 8)), scale: 1 };
  })()`)
  await page.screenshot(filename, false, clip)
  report.screenshots.push(filename)
}

async function art(page) {
  return page.evaluate(`(() => {
    const c = document.createElement('canvas'); c.width = 64; c.height = 36;
    const g = c.getContext('2d');
    return ['#2864c8','#24a065'].map((color,i) => {
      g.fillStyle = color; g.fillRect(0,0,64,36);
      g.fillStyle = '#fff'; g.fillRect(5,5,20,20); g.fillStyle = color;
      g.font = 'bold 16px system-ui'; g.fillText(i === 0 ? 'A' : 'B',9,21);
      return c.toDataURL('image/png');
    });
  })()`)
}

// The DSH v4 journal stores its JSONL records in independent, concatenated Zstd frames.
function journalFrames(buffer) {
  const values = []
  let offset = 0
  while (offset < buffer.length) {
    const start = offset
    if (buffer.length - offset < 5) break
    assert.equal(buffer.readUInt32LE(offset), 0xfd2fb528, 'invalid Zstd journal frame magic')
    const descriptor = buffer[offset + 4], single = Boolean(descriptor & 32), checksum = Boolean(descriptor & 4)
    const dictionary = [0, 1, 2, 4][descriptor & 3]
    const contentLength = [single ? 1 : 0, 2, 4, 8][descriptor >> 6]
    offset += 5 + Number(!single) + dictionary + contentLength
    let final = false
    while (!final && buffer.length - offset >= 3) {
      const header = buffer.readUIntLE(offset, 3)
      final = Boolean(header & 1)
      const blockType = (header >> 1) & 3
      assert.notEqual(blockType, 3, 'invalid Zstd block type')
      offset += 3 + (blockType === 1 ? 1 : header >> 3)
    }
    offset += checksum ? 4 : 0
    if (!final || offset > buffer.length) break // A concurrently appended final frame is not visible yet.
    const text = zstdDecompressSync(buffer.subarray(start, offset)).toString('utf8')
    values.push(...text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line)))
  }
  return values
}

async function readOwnJournal(sessionId, callId, code) {
  assert.match(sessionId, /^session-[a-f\d-]+$/i)
  const roots = await readdir(join(home, 'sessions'), { withFileTypes: true })
  const repoRoots = roots.filter(entry => entry.isDirectory() && entry.name.toLowerCase().includes(basename(resolve(repo)).toLowerCase()))
  let records
  for (const entry of repoRoots) {
    const journal = await readFile(join(home, 'sessions', entry.name, sessionId, 'session.v4.jsonl.zstd')).catch(error => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (journal) { records = journalFrames(journal); break }
  }
  assert.ok(records?.length, 'expected persisted QA session journal')
  const tools = records.filter(record => record.type === 'tool/call')
  const results = records.filter(record => record.type === 'tool/result')
  assert.deepEqual(tools.map(record => record.data.name), ['codex_browser_status', 'codex_browser_js'], 'the QA session must execute only these two tools')
  const [statusCall, jsCall] = tools
  assert.equal(jsCall.data.callId, callId, 'durable tool identity must match LiveFeed')
  const status = results.find(record => record.data.message?.toolCallId === statusCall.data.callId)
  const js = results.find(record => record.data.message?.toolCallId === callId)
  assert.ok(status && js, 'missing tool results in the persisted QA session')
  assert.deepEqual(JSON.parse(statusCall.data.arguments), {})
  const args = JSON.parse(jsCall.data.arguments)
  assert.ok(args.code === code && args.confirm === false, 'persisted REPL arguments differ from the requested synthetic script')
  assert.deepEqual(status.data.meta?.cxu, { version: 1, surface: 'browser', action: 'status', status: 'completed' })
  const meta = js.data.meta.cxu
  const attachments = js.data.message?.content?.filter(item => item.type === 'image').map(item => item.attachment) ?? []
  assert.equal(meta.surface, 'browser')
  assert.equal(meta.status, 'completed')
  assert.equal(meta.version, 1)
  assert.ok(meta.frameRef?.attachmentId, 'missing block.meta.cxu.frameRef')
  assert.ok(!JSON.stringify(meta).includes('base64'))
  assert.equal(attachments.length, 2)
  assert.equal(meta.frameRef.attachmentId, attachments.at(-1).attachmentId, 'must persist the last captured frame')
  return { status: { callSeq: statusCall.seq, resultSeq: status.seq, meta: status.data.meta.cxu },
    js: { callSeq: jsCall.seq, resultSeq: js.seq, meta, attachmentIds: attachments.map(ref => ref.attachmentId) } }
}

async function exercise(page, url) {
  const origin = new URL(url).origin
  const tracking = await observe(page)
  const userAgent = await page.evaluate('navigator.userAgent')
  const language = acceptLanguage => page.send('Emulation.setUserAgentOverride', { userAgent, acceptLanguage })
  const theme = value => page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] })
  await language('zh-CN,zh')
  await theme('light')
  await page.send('Page.navigate', { url })
  await waitFor(() => page.evaluate(`location.origin === ${JSON.stringify(origin)} && !location.search.includes('token=') && !!document.body`), 'Web authentication')
  await authProbe(page, origin)
  await openControl(page, 'button', /^(新建会话|New session|New chat)$/)
  await sendPrompt(page, 'P3-G QA 只读验证。只调用一次 codex_browser_status，参数 {}。不要调用其它工具，不要访问桌面或浏览器标签页。成功后仅回复 CXU_P3_STATUS_OK。')
  await done(page, 'CXU_P3_STATUS_OK')
  await openGroup(page, `${css.activity} .cxu-activity-hit`)
  const status = await page.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(css.activity)}); const header = el.querySelector('.cxu-activity-header');
    const title = el.querySelector('.cxu-activity-title');
    const { width, height } = el.querySelector('.cxu-activity-leading').getBoundingClientRect();
    const icon = el.querySelector('.cxu-activity-icon-idle svg').getBoundingClientRect();
    return { state: el.dataset.state, expanded: el.dataset.expanded, slot: el.closest('[data-slot]')?.dataset.slot,
      title: title.textContent, summary: el.querySelector('.cxu-activity-summary').textContent,
      leading: [width, height], icon: [icon.width, icon.height],
      rowHeight: header.getBoundingClientRect().height, fontSize: getComputedStyle(title).fontSize };
  })()`)
  assert.equal(status.state, 'completed')
  assert.equal(status.expanded, 'false')
  assert.equal(status.slot, 'tool.call.toolview')
  assert.match(status.title, /^(浏览器操控|Browser use)$/)
  assert.match(status.summary, /^(已检查浏览器状态|Checked browser status)$/)
  assert.deepEqual(status.leading, [16, 16])
  assert.deepEqual(status.icon, [14, 14])
  assert.equal(status.fontSize, '13px')
  assert.ok(near(status.rowHeight, 24), 'status must be compact')
  mark('status', status)
  await screenshot(page, 'p3-web-browser-status.png', css.activity + ' .cxu-activity-header')

  const [first, second] = await art(page)
  const code = `await nodeRepl.emitImage(${JSON.stringify(first)}); await new Promise(r=>setTimeout(r,2600)); await nodeRepl.emitImage(${JSON.stringify(second)}); await new Promise(r=>setTimeout(r,5100)); nodeRepl.write("CXU_P3_REPL_DONE");`
  await sendPrompt(page, `P3-G no-tab QA: only call codex_browser_js once. Use the JSON args byte-for-byte, including confirm:false, and don't call any other tool. This code emits only two synthetic PNGs, waits to let CDP capture them, and does not access any external browser/desktop/tabs. When the tool finishes reply only CXU_P3_BROWSER_OK. Arguments: ${JSON.stringify({ code, timeout_ms: 20000, confirm: false, reason: 'P3-G synthetic PNG fixture; empty backend; no browser tabs or desktop access' })}`)
  async function live(color, label) {
    return waitFor(async () => {
      if (await page.evaluate('!![...document.querySelectorAll(\'[role="dialog"], [data-slot*="question"]\')].find(el => /浏览器访问授权|Browser Access 授权|允许本次 DSH 会话/.test(el.textContent))')) {
        throw new Error('Browser Access requested manual approval; left unanswered (QA never approves)')
      }
      const card = await inspectCard(page)
      if (card?.state === 'failed') throw new Error(`Browser JS failed: ${clean(card.heading)}`)
      return card?.state === 'active' && card.turnEnded === 'false' && card.image?.kind === 'data:'
        && color(card.image.pixel) && card
    }, label, 50000)
  }
  const isBlue = pixel => pixel && pixel[2] > pixel[1] + 35
  const isGreen = pixel => pixel && pixel[1] > pixel[2] + 25
  const a = await live(isBlue, 'first active blue frame')
  assert.equal(a.radius, a.hostRadius || '12px')
  mark('firstLive', a)
  await screenshot(page, 'p3-web-browser-live.png', css.card)
  const b = await live(isGreen, 'second active green frame')
  mark('secondLive', b)
  await screenshot(page, 'p3-web-browser-live-next.png', css.card)
  await tracking.flush()
  const frames = [...new Map(tracking.frames.map(frame => [frame.seq, frame])).values()].sort((x, y) => x.seq - y.seq)
  assert.equal(frames.length, 2, 'expected two distinct LiveFeed frame events')
  assert.ok(frames.every(f => f.width === 64 && f.height === 36 && f.feedState === 'active'))
  assert.equal(frames[0].callId, frames[1].callId)
  assert.ok(frames[1].sentAt - frames[0].sentAt > 600)
  mark('framePolls', frames)

  let activePanelIssue
  try {
    await page.click(`${css.card} ${css.header}`)
    await waitFor(async () => {
      const card = await inspectCard(page), pane = await inspectCard(page, css.pane)
      return card?.placeholder?.visible && pane?.image?.pixel
    }, 'running card’s panel-open placeholder and decoded pane frame', 1500)
    const activeCard = await inspectCard(page)
    const pane = await inspectCard(page, css.pane)
    assert.equal(pane.slot, 'sidebar.right.pane.tab')
    assert.equal(activeCard.panelOpen, 'true')
    assert.equal(activeCard.placeholder.bottomHidden, 'true')
    assert.match(activeCard.placeholder.text, /Browser open in side panel|已在侧栏中打开浏览器/)
    assert.ok(pane?.image?.pixel, 'right sidebar did not show the running frame')
    mark('activePanel', { card: activeCard, pane })
    await screenshot(page, 'p3-web-browser-panel-live.png', css.pane, { paired: css.card })
    mark('activePanelClose', await closePane(page, 'running pane'))
  } catch (error) { activePanelIssue = clean(error.message); mark('activePanelFailure', activePanelIssue) }

  await done(page, 'CXU_P3_BROWSER_OK')
  await openGroup(page, `${css.card} ${css.summaryOpen}`)
  const summary = await waitFor(async () => {
    const c = await inspectCard(page)
    return c?.state === 'completed' && c.image?.pixel && c.image.kind !== 'data:' && c
  }, 'attachment-backed terminal summary', 6500)
  function assertSummary(c) {
    assert.equal(c.slot, 'tool.call.toolview')
    assert.equal(c.state, 'completed')
    assert.equal(c.collapsed, 'true')
    assert.equal(c.radius, c.hostRadius || '10px')
    assert.equal(c.turnEnded, 'true')
    assert.deepEqual(c.image.dimensions, [64, 36])
    assert.deepEqual(c.image.pixel, b.image.pixel, 'summary must use the latest successfully captured live frame')
    assert.ok(near(c.view[0], 54) && near(c.view[1], 36))
    assert.equal(c.image.objectFit, 'cover')
  }
  assertSummary(summary)
  mark('summary', summary)
  await screenshot(page, 'p3-web-browser-summary.png', css.card)
  const journal = await readOwnJournal(frames[0].sessionId, frames[0].callId, code)
  mark('journal', journal)
  const attachmentDigest = () => page.evaluate(`(async () => {
    const image = document.querySelector('${css.card} img.cxu-browser-frame:not([aria-hidden="true"])');
    if (!image?.src.startsWith('blob:')) throw Error('Expected DSH attachment object URL');
    const bytes = await (await fetch(image.src)).arrayBuffer();
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return 'sha256:' + Array.from(digest, n => n.toString(16).padStart(2,'0')).join('');
  })()`)
  assert.equal(await attachmentDigest(), journal.js.meta.frameRef.attachmentId, 'terminal image must match persisted frameRef bytes')

  await language('en-US,en')
  await theme('dark')
  tracking.setReloaded()
  await page.send('Page.reload', { ignoreCache: true })
  await done(page, 'CXU_P3_BROWSER_OK', 18000)
  await openGroup(page, `${css.card} ${css.summaryOpen}`)
  const replay = await waitFor(async () => {
    const card = await inspectCard(page)
    return card?.image?.pixel && card.bodyDark && card.heading === 'Used the browser' && card
  }, 'dark English historical attachment replay', 8000)
  assertSummary(replay)
  assert.deepEqual(replay.image.pixel, summary.image.pixel)
  const digest = await attachmentDigest()
  assert.equal(digest, journal.js.meta.frameRef.attachmentId, 'reloaded image must match the persisted frameRef bytes')
  mark('replay', { ...replay, attachmentDigest: digest })
  await screenshot(page, 'p3-web-browser-replay.png', css.card)
  await page.click(`${css.card} ${css.summaryOpen}`)
  const pane = await waitFor(async () => {
    const side = await inspectCard(page, css.pane)
    return side?.image?.pixel && side
  }, 'opened persisted preview in right sidebar', 6500)
  const panelCard = await inspectCard(page)
  assert.equal(pane.slot, 'sidebar.right.pane.tab')
  assert.equal(panelCard.panelOpen, 'true')
  assert.equal(panelCard.openTarget, false)
  assert.deepEqual(pane.image.pixel, replay.image.pixel)
  mark('historicalPanel', { pane, card: panelCard })
  await screenshot(page, 'p3-web-browser-sidebar.png', css.pane, { paired: css.card })
  mark('historicalPanelClose', await closePane(page, 'persisted pane'))
  await delay(1100) // Let any erroneous polling effect run before checking the negative assertion.
  await tracking.flush()
  const requests = [...tracking.requests.values()]
  mark('network', { polls: requests.length, replayPolls: requests.filter(req => req.reloaded).length, consoleErrors: tracking.errors })
  assert.ok(requests.some(req => req.status === 200), 'missing actual authenticated LiveFeed traffic')
  assert.equal(requests.filter(req => req.reloaded).length, 0, 'result replay must not poll LiveFeed')
  assert.deepEqual(tracking.errors, [])
  assert.equal(activePanelIssue, undefined)
}

const patchDirectory = await mkdtemp(join(tmpdir(), 'cxu-p3-web-'))
const tag = `cxu-p3-${randomUUID()}`
let dsh, port
try {
  const client = join(repo, 'lib', 'client.js')
  const bundle = await readFile(client)
  assert.ok(bundle.includes('cxu-browser-preview') && bundle.includes('cxu/livefeed/v1'))
  await newerThan(join(repo, 'client', 'src'), (await stat(client)).mtimeMs)
  const linked = await realpath(join(home, 'profiles', 'web', 'node_modules', plugin))
  assert.equal(resolve(linked).toLowerCase(), resolve(repo).toLowerCase())
  mark('bundle', { bytes: bundle.length, sha256: createHash('sha256').update(bundle).digest('hex'), linked })
  const patch = join(patchDirectory, 'no-external-backend.yml')
  await writeFile(patch, `- id: ${plugin}\n  name: ${plugin}\n  config:\n    browser:\n      availableBackends: ''\n      approvalTimeoutMs: 8000\n`)
  dsh = spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `""${cli}" --profile web --patch "${patch}" --host 127.0.0.1 --port 0 --no-open 2>&1"`], {
    cwd: repo, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, windowsVerbatimArguments: true,
  })
  const url = await childLine(dsh, dsh.stdout, line => /http:\/\/127\.0\.0\.1:\d+\/\?token=[\w.%~+-]+/.exec(line)?.[0], 'DSH Web startup', 45000)
  dsh.stdout.resume()
  port = Number(new URL(url).port)
  assert.ok(port && port !== 63649 && port !== 3080)
  mark('launch', { profile: 'web', port, backend: 'empty', noOpen: true })
  await withChrome(page => exercise(page, url), { tag })
} catch (error) {
  report.failure = clean(error.stack ?? error.message)
  process.exitCode = 1
} finally {
  try {
    await stopProcessTree(dsh)
    if (port) await waitFor(async () => !await listening(port), 'temporary Web port to close', 5000)
    const dshRemainder = dsh ? await processTree(basename(patchDirectory), dsh.pid) : []
    const chromeRemainder = await processTree(tag)
    mark('cleanup', { portClosed: port ? !await listening(port) : null, dshRemainder, chromeRemainder })
    assert.deepEqual([...dshRemainder, ...chromeRemainder], [], 'QA child processes survived teardown')
  } catch (error) {
    report.cleanupFailure = clean(error.message)
    process.exitCode = 1
  } finally {
    assert.ok(basename(patchDirectory).startsWith('cxu-p3-web-') && resolve(patchDirectory).startsWith(resolve(tmpdir()) + '\\'))
    await rm(patchDirectory, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 })
  }
}
console.log(JSON.stringify(report))

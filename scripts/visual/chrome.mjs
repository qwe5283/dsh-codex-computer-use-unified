import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const visualDir = new URL('../../.tmp/visual/', import.meta.url)
const evidenceDir = new URL('../../docs/validation-assets/', import.meta.url)

export function childLine(child, stream, extract, label, timeout = 20000) {
  return new Promise((resolve, reject) => {
    const lines = createInterface({ input: stream })
    const timer = setTimeout(() => finish(new Error(`${label} timed out`)), timeout)
    const onExit = code => finish(new Error(`${label} exited (${code})`))
    function finish(error, value) {
      clearTimeout(timer)
      lines.close()
      child.off('exit', onExit)
      child.off('error', finish)
      if (error) reject(error)
      else resolve(value)
    }
    child.on('exit', onExit)
    child.on('error', finish)
    lines.on('line', line => {
      const value = extract(line)
      if (value) finish(null, value)
    })
  })
}

export async function stopProcessTree(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return
  const quit = once(child, 'exit')
  if (process.platform === 'win32') {
    const kill = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    await once(kill, 'exit')
  } else {
    child.kill()
  }
  await Promise.race([quit, delay(5000, undefined, { ref: false }).then(() => {
    if (child.exitCode === null && child.signalCode === null) throw new Error(`Process ${child.pid} did not exit`)
  })])
}

class Connection {
  constructor(socket) {
    this.socket = socket
    this.pending = new Map()
    this.listeners = new Map()
    this.nextId = 0
    socket.addEventListener('message', ({ data }) => {
      const message = JSON.parse(data)
      if ('id' in message) {
        const request = this.pending.get(message.id)
        if (!request) return
        if (message.error) request.reject(new Error(`${request.method}: ${message.error.message}`))
        else request.resolve(message.result)
        return
      }
      for (const handle of this.listeners.get(message.method) ?? []) handle(message.params, message.sessionId)
    })
    socket.addEventListener('close', () => {
      for (const request of this.pending.values()) request.reject(new Error(`Chrome closed before ${request.method} replied`))
    })
  }

  on(method, listener) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set())
    const entries = this.listeners.get(method)
    entries.add(listener)
    return () => entries.delete(listener)
  }

  send(method, params = {}, sessionId) {
    const id = ++this.nextId
    let timer
    return new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`CDP timeout: ${method}`)), 15000)
      this.pending.set(id, { method, resolve, reject })
      try {
        this.socket.send(JSON.stringify({ id, method, params, sessionId }))
      } catch (error) {
        reject(error)
      }
    }).finally(() => {
      clearTimeout(timer)
      this.pending.delete(id)
    })
  }
}

async function openSocket(url) {
  const socket = new WebSocket(url)
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.close()
      reject(new Error('Chrome WebSocket did not connect'))
    }, 10000)
    socket.addEventListener('open', () => { clearTimeout(timer); resolve() }, { once: true })
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Chrome WebSocket failed')) }, { once: true })
  })
  return socket
}

export async function waitFor(operation, label, timeout = 10000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const result = await operation()
    if (result) return result
    await delay(30)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

function page(connection, sessionId) {
  const send = (method, params) => connection.send(method, params, sessionId)
  const on = (method, listener) => connection.on(method, (value, source) => {
    if (source === sessionId) listener(value)
  })
  const evaluate = async expression => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (exceptionDetails) throw new Error(result.description || exceptionDetails.text)
    return result.value
  }
  const point = selector => evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw Error('Missing browser input target');
    el.scrollIntoView({block: 'nearest', inline: 'nearest'});
    const {x,y,width,height} = el.getBoundingClientRect();
    return {x:x+width/2,y:y+height/2};
  })()`)
  const mouse = async (selector, click) => {
    const position = await point(selector)
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...position })
    if (click) {
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...position, button: 'left', buttons: 1, clickCount: 1 })
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...position, button: 'left', clickCount: 1 })
    }
  }
  const press = async (key, windowsVirtualKeyCode, modifiers = 0, code = key) => {
    for (const type of ['rawKeyDown', 'keyUp']) {
      await send('Input.dispatchKeyEvent', { type, key, code, modifiers, windowsVirtualKeyCode })
    }
  }
  return {
    send, on, evaluate, press,
    hover: selector => mouse(selector, false),
    click: selector => mouse(selector, true),
    async screenshot(filename, fullPage = false, region) {
      const metrics = fullPage ? await send('Page.getLayoutMetrics') : null
      const clip = metrics ? { ...metrics.cssContentSize, scale: 1 } : region
      const { data } = await send('Page.captureScreenshot', { format: 'png', clip, captureBeyondViewport: fullPage })
      await mkdir(evidenceDir, { recursive: true })
      await writeFile(new URL(filename, evidenceDir), Buffer.from(data, 'base64'))
    },
  }
}

export async function withChrome(work, { tag = 'chrome-profile' } = {}) {
  if (!/^[\w-]+$/.test(tag)) throw new Error('Invalid isolated Chrome profile tag')
  await mkdir(visualDir, { recursive: true })
  const profile = await mkdtemp(fileURLToPath(new URL(`${tag}-`, visualDir)))
  const executable = process.env.CXU_CHROME ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
  const chrome = spawn(executable, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run',
    '--no-default-browser-check', '--disable-extensions', '--force-color-profile=srgb', '--force-device-scale-factor=1',
    '--window-size=1280,900', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
  let connection
  let targetId
  try {
    const url = await childLine(chrome, chrome.stderr, line => /DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/\S+)/.exec(line)?.[1], 'Chrome startup')
    chrome.stderr.resume()
    connection = new Connection(await openSocket(url))
    const { browserContextId } = await connection.send('Target.createBrowserContext', { disposeOnDetach: true })
    ;({ targetId } = await connection.send('Target.createTarget', { url: 'about:blank', browserContextId }))
    const { sessionId } = await connection.send('Target.attachToTarget', { targetId, flatten: true })
    const target = page(connection, sessionId)
    await target.send('Page.enable')
    await target.send('Runtime.enable')
    await target.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
    return await work(target)
  } finally {
    try {
      if (connection?.socket.readyState === WebSocket.OPEN) {
        if (targetId) await connection.send('Target.closeTarget', { targetId })
        await connection.send('Browser.close').catch(() => {})
      }
    } finally {
      connection?.socket.close()
      try {
        await stopProcessTree(chrome)
      } finally {
        await rm(profile, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 })
      }
    }
  }
}

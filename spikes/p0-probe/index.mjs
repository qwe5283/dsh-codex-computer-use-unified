import { EventEmitter, once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'

export const inject = ['tools', 'connection', 'approval', 'webServer']

const POLL_PATH = '/cxu-p0/poll'
const TOOL = 'cxu_probe'
const APPROVAL = 'cxu_probe_approval'
const RENDER_MARKER = 'CXU_RENDER_ONLY_7FD0'
const VALUE_MARKER = 'CXU_RAW_VALUE_4B61'
const META_MARKER = 'CXU_CARD_ONLY_9A23'
const feedKey = (sessionId, callId) => JSON.stringify([sessionId, callId])
const stringResult = { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] }

export function apply(ctx) {
  const active = new Map()
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: POLL_PATH,
    async handler(req, res) {
      const rejected = ctx.connection.requestRejection(req)
      if (rejected !== undefined) return res.writeHead(rejected).end()
      if (req.method !== 'GET') return res.writeHead(405).end()

      const query = new URL(req.url, 'http://localhost').searchParams
      const sessionId = query.get('sessionId')
      const callId = query.get('callId')
      const after = Number(query.get('after'))
      if (!sessionId || !callId || !query.has('after') || !Number.isSafeInteger(after) || after < 0) {
        return res.writeHead(400).end()
      }
      const feed = active.get(feedKey(sessionId, callId))
      if (feed && after >= feed.events.length && !feed.done) {
        const disconnected = new AbortController()
        const onClose = () => disconnected.abort()
        res.once('close', onClose)
        try {
          const signal = AbortSignal.any([disconnected.signal, AbortSignal.timeout(2000)])
          await once(feed.wakeup, 'change', { signal })
        } catch (error) {
          if (error.name !== 'AbortError') throw error
        } finally {
          res.off('close', onClose)
        }
      }
      if (res.destroyed) return
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.end(JSON.stringify({
        state: feed ? (feed.done ? 'done' : 'active') : 'absent',
        events: feed?.events.slice(after) ?? [],
      }))
    },
  }), 'cxu: authenticated livefeed long-poll')

  ctx.effect(() => ctx.tools.register({
    name: TOOL,
    description: 'Run a disposable timed UI probe. Call directly when asked. No external side effects.',
    parameters: {
      steps: { type: 'integer', minimum: 1, maximum: 40 },
      delay_ms: { type: 'integer', minimum: 200, maximum: 1200 },
    },
    output: {
      schema: {
        type: 'object', properties: { raw: { type: 'string' }, steps: { type: 'integer' } },
        required: ['raw', 'steps'], additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: `${RENDER_MARKER}: ${value.steps} synthetic steps completed.` }],
      presentationMeta: (_args, value) => ({
        cxu: { version: 1, surface: 'browser', action: 'probe', status: 'completed', steps: value.steps, marker: META_MARKER },
      }),
    },
    async execute({ steps = 8, delay_ms = 550 }, exec) {
      const sessionId = exec.agent?.session.id
      if (!sessionId) throw new Error('Expected a DSH session')
      const callId = exec.callId
      const key = feedKey(sessionId, callId)
      const feed = { events: [], wakeup: new EventEmitter(), done: false }
      active.set(key, feed)
      try {
        for (let seq = 1; seq <= steps; seq++) {
          await delay(delay_ms, undefined, { signal: exec.signal })
          feed.events.push({ sessionId, callId, seq, type: 'status', sentAt: Date.now() })
          feed.wakeup.emit('change')
        }
        await delay(delay_ms, undefined, { signal: exec.signal })
        return { raw: VALUE_MARKER, steps }
      } finally {
        feed.done = true
        active.delete(key)
        feed.wakeup.emit('change')
      }
    },
  }), 'cxu: probe tool')

  ctx.effect(() => ctx.tools.register({
    name: APPROVAL,
    description: 'Exercise the one-shot approval UI with a harmless dry run. Only the user can answer.',
    parameters: { timeout_ms: { type: 'integer', minimum: 1000, maximum: 60000 } },
    output: stringResult,
    async execute({ timeout_ms = 30000 }, exec) {
      if (!exec.agent) return 'CXU_APPROVAL unavailable'
      const timeout = AbortSignal.timeout(timeout_ms)
      const outcome = await ctx.approval.request({
        agent: exec.agent,
        toolName: APPROVAL,
        callId: exec.callId,
        reason: 'Dry-run UI approval probe',
        signal: AbortSignal.any([exec.signal, timeout]),
      })
      const cause = exec.signal.aborted ? 'turn-abort' : timeout.aborted ? 'deadline' : 'answer'
      ctx.logger.info(`[cxu approval] ${exec.callId} ${outcome} ${cause}`)
      return `CXU_APPROVAL ${outcome} (${cause})`
    },
  }), 'cxu: approval probe tool')
}

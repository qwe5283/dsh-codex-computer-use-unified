import { EventEmitter, once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

export const inject = ['tools', 'connection', 'approval', 'webServer']

const POLL_PATH = '/cxu-p0/poll'
const TOOL = 'cxu_probe'
const APPROVAL = 'cxu_probe_approval'
const CONFIRM = 'cxu_probe_confirm'
const CONFIRM_APPROVE = '确认执行'
const CONFIRM_REJECT = '取消'
const NATIVE_APPROVAL = 'cxu_probe_native_approval'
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

  // confirm:true 入口候选——走 ctx.userQuestions（与 approval 策略解耦），
  // 用 intent:'approval' 声明一次阻塞式单问题，答案严格校验。
  ctx.effect(() => ctx.tools.register({
    name: CONFIRM,
    description: 'Exercise the mandatory human confirmation path through ctx.userQuestions. Only the user can answer. No external side effects.',
    parameters: { timeout_ms: { type: 'integer', minimum: 1000, maximum: 120000 } },
    output: stringResult,
    async execute({ timeout_ms = 30000 }, exec) {
      if (!exec.agent) return 'CXU_CONFIRM declined (no-agent)'
      const questions = ctx.get?.('userQuestions')
      if (!questions?.ask) return 'CXU_CONFIRM declined (no-entry)'
      const id = `cxu-confirm-${randomUUID()}`
      const timeout = AbortSignal.timeout(timeout_ms)
      const signal = AbortSignal.any([exec.signal, timeout])
      let result
      try {
        result = await questions.ask({
          agent: exec.agent,
          signal,
          questions: [{
            id,
            header: 'Codex 操作确认',
            question: `允许执行本次敏感操作吗？`,
            detail: '这是 cxu_probe_confirm 的一次性人工确认演练：确认只会回传给探针工具，不产生任何外部副作用。',
            multiSelect: false,
            intent: { kind: 'approval', approve: CONFIRM_APPROVE, reject: CONFIRM_REJECT },
            options: [
              { label: CONFIRM_APPROVE, description: '仅本次允许，结果回传给探针。' },
              { label: CONFIRM_REJECT, description: '拒绝本次操作。' },
            ],
          }],
        })
      } catch (error) {
        const cause = exec.signal.aborted ? 'turn-abort' : timeout.aborted ? 'deadline' : 'error'
        ctx.logger.info(`[cxu confirm] ${exec.callId} declined ${cause} ${error?.code ?? error?.message ?? ''}`)
        return `CXU_CONFIRM declined (${cause})`
      }
      const answers = Array.isArray(result?.answers) ? result.answers : []
      const answer = answers.length === 1 ? answers[0] : null
      if (!answer || answer.id !== id || answer.custom
        || !Array.isArray(answer.selected) || answer.selected.length !== 1) {
        ctx.logger.info(`[cxu confirm] ${exec.callId} declined invalid-answer`)
        return 'CXU_CONFIRM declined (invalid-answer)'
      }
      const confirmed = answer.selected[0] === CONFIRM_APPROVE
      ctx.logger.info(`[cxu confirm] ${exec.callId} ${confirmed ? 'confirmed' : 'declined'} ${JSON.stringify(answer.selected[0])}`)
      return `CXU_CONFIRM ${confirmed ? 'confirmed' : 'declined'} (answer)`
    },
  }), 'cxu: confirmation probe tool')

  ctx.effect(() => ctx.tools.register({
    name: NATIVE_APPROVAL,
    description: 'Show the native approval card for a simulated Notepad request and return the decision. No external side effects.',
    parameters: { timeout_ms: { type: 'integer', minimum: 1000, maximum: 120000 } },
    output: stringResult,
    async execute({ timeout_ms = 30000 }, exec) {
      const questions = ctx.get('userQuestions')
      if (!exec.agent || !questions?.ask) return 'CXU_NATIVE_APPROVAL cancelled (unavailable)'

      const id = `cxu-native-approval-${randomUUID()}`
      const timeout = AbortSignal.timeout(timeout_ms)
      const signal = AbortSignal.any([exec.signal, timeout])
      const intent = {
        kind: 'approval',
        approve: '允许此对话',
        reject: '拒绝',
        always: '始终允许',
        subject: {
          name: '记事本 (探针)',
          icon: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect x="8" y="5" width="24" height="30" rx="4" fill="#e2efff" stroke="#3569a9" stroke-width="2"/><path d="M14 15h12m-12 5h12m-12 5h8" fill="none" stroke="#3569a9" stroke-width="2" stroke-linecap="round"/></svg>')}`,
        },
        display: {
          question: { zh: '允许本次对话使用「记事本 (探针)」吗？', en: 'Allow this conversation to use Notepad (probe)?' },
          detail: { zh: '仅用于验证 DSH 原生提权卡片复用，无外部副作用。', en: 'Dry-run only.' },
          approve: { zh: '允许此对话', en: 'Allow for conversation' },
        },
      }
      let result
      try {
        result = await questions.ask({
          agent: exec.agent,
          signal,
          questions: [{
            id,
            question: intent.display.question.zh,
            detail: intent.display.detail.zh,
            multiSelect: false,
            intent,
            options: [intent.approve, intent.always, intent.reject].map(label => ({ label })),
          }],
        })
      } catch (error) {
        const cause = exec.signal.aborted ? 'turn-abort' : timeout.aborted ? 'deadline' : 'error'
        ctx.logger.info(`[cxu native approval] ${exec.callId} ${id} cancelled ${cause} ${error?.code ?? error?.message ?? ''}`)
        return `CXU_NATIVE_APPROVAL cancelled (${cause})`
      }

      const answer = result?.answers?.length === 1 ? result.answers[0] : undefined
      const label = answer?.id === id && !answer.custom && answer.selected?.length === 1
        ? answer.selected[0] : undefined
      const outcomes = new Map([[intent.approve, 'allowed-for-conversation'], [intent.always, 'allowed-always'], [intent.reject, 'rejected']])
      const outcome = outcomes.get(label) ?? 'cancelled (invalid-answer)'
      ctx.logger.info(`[cxu native approval] ${exec.callId} ${id} ${outcome}`)
      return `CXU_NATIVE_APPROVAL ${outcome}`
    },
  }), 'cxu: native approval probe tool')
}

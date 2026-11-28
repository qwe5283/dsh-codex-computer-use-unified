window.__ModuleLoader__.load({
  id: 'dsh-cxu-p0-probe',
  factory(require) {
    const { createElement: h, useEffect, useState, useSyncExternalStore } = require('react')
    const cardStyle = {
      padding: '10px 14px',
      border: '1px solid var(--dsw-alias-border-100, currentColor)',
      borderRadius: 8,
      color: 'var(--dsw-alias-label-primary, inherit)',
    }
    const detailStyle = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 12 }

    return {
      inject: ['slots', 'locale', 'sessions'],
      apply(ctx) {
        const locale = 'cxu-p0-probe'
        ctx.effect(() => ctx.locale.register(locale, {
          en: { probe: 'CXU tool card', frames: 'Live events', approval: 'CXU dry-run approval',
            reason: 'Return a one-time decision to the test tool.', allow: 'Allow once', reject: 'Reject',
            stop: 'Stop generation', failed: 'Decision no longer available',
            confirm: 'CXU action confirmation', confirmWaiting: 'Waiting for the confirmation channel…',
            confirmSent: 'Confirmation submitted', confirmFields: 'pending interaction fields',
            nativeRisk: 'Risk', nativeRiskTitle: 'Application access risk',
            nativeRiskDetail: 'Granting application access can expose content and allow changes.\n\nThis probe only returns your choice and does not access Notepad.' },
          zh: { probe: 'CXU 工具卡', frames: '实时事件', approval: 'CXU 模拟授权',
            reason: '将单次决定回传给测试工具。', allow: '允许一次', reject: '拒绝',
            stop: '停止生成', failed: '此请求已结束',
            confirm: 'CXU 操作确认', confirmWaiting: '正在等待确认通道…',
            confirmSent: '已提交确认', confirmFields: '待处理交互字段',
            nativeRisk: '风险', nativeRiskTitle: '应用访问风险',
            nativeRiskDetail: '允许访问应用可能会向代理开放应用内容，并允许代理修改内容。\n\n此探针仅回传选项，不会访问记事本。' },
        }), 'cxu: probe UI copy')

        function ProbeCard({ phase, block, callId, sessionId, t }) {
          const [samples, setSamples] = useState([])
          useEffect(() => {
            if (phase === 'result' || !sessionId) return
            const controller = new AbortController()
            const { signal } = controller
            async function poll() {
              let after = 0
              while (!signal.aborted) {
                try {
                  const url = new URL('cxu-p0/poll', document.baseURI)
                  url.search = new URLSearchParams({ sessionId, callId, after })
                  const response = await fetch(url, { signal, credentials: 'same-origin' })
                  if (response.status === 401 || response.status === 403) return
                  if (response.ok) {
                    const result = await response.json()
                    const receivedAt = Date.now()
                    const batch = result.events.map(event => ({ ...event, receivedAt }))
                    if (batch.length) {
                      after = batch.at(-1).seq
                      console.info('[cxu live]', batch.map(({ seq, sentAt, receivedAt }) => ({ callId, seq, sentAt, receivedAt, latencyMs: receivedAt - sentAt })))
                      setSamples(previous => [...previous.filter(item => item.seq < batch[0].seq), ...batch])
                    }
                    if (result.state === 'done') return
                    if (result.state === 'active') continue
                  }
                } catch (error) {
                  if (signal.aborted) return
                  console.warn('[cxu live] retrying', error)
                }
                await new Promise(resolve => setTimeout(resolve, 150))
              }
            }
            void poll().catch(error => { if (!signal.aborted) console.warn('[cxu live] failed', error) })
            return () => controller.abort()
          }, [callId, sessionId, phase === 'result'])

          const summary = {
            phase, callId, sessionId, keys: Object.keys(block).join(', '),
            ...(phase === 'result' ? { content: block.content, meta: block.meta } : { argsRaw: block.argsRaw }),
          }
          return h('section', { className: 'cxu-probe-card', style: cardStyle, 'aria-label': t('probe'),
            'data-phase': phase, 'data-call-id': callId, 'data-frames': samples.length },
            h('strong', null, t('probe')),
            h('div', null, `${phase} · ${t('frames')} ${samples.length}`),
            samples.length > 0 && h('div', { className: 'cxu-probe-samples' }, samples
              .map(({ seq, sentAt, receivedAt }) => `#${seq} ${receivedAt - sentAt} ms`).join(' · ')),
            h('details', { open: true }, h('summary', null, 'props.block'),
              h('pre', { style: detailStyle }, JSON.stringify(summary, null, 2))))
        }

        function ApprovalCard({ matched, t }) {
          const [busy, setBusy] = useState(false)
          const [failed, setFailed] = useState(false)
          async function submit(event, action) {
            if (!event.nativeEvent.isTrusted || busy || !matched.answerable) return
            setBusy(true)
            setFailed(false)
            try {
              await action()
            } catch (error) {
              console.warn('[cxu approval] action failed', error)
              setBusy(false)
              setFailed(true)
            }
          }
          async function stop() {
            const result = await ctx.sessions.binding(matched.sessionId)?.session.cancel()
            if (!result?.ok) throw new Error(result?.error.message ?? 'Session is no longer open')
          }
          return h('section', { className: 'cxu-approval-card', style: cardStyle, 'aria-label': t('approval') },
            h('strong', null, t('approval')),
            h('p', null, t('reason')),
            h('button', { type: 'button', disabled: busy, onClick: event => void submit(event, () => matched.answer('allowed-once')) }, t('allow')),
            ' ',
            h('button', { type: 'button', disabled: busy, onClick: event => void submit(event, () => matched.answer('rejected')) }, t('reject')),
            ' ',
            h('button', { type: 'button', disabled: busy, onClick: event => void submit(event, stop) }, t('stop')),
            failed && h('p', { role: 'status' }, t('failed')))
        }

        // cxu_probe_confirm 的自定义确认卡：复用官方 PendingQuestion 载体的
        // answer()/subscribe() 通道，渲染 cxu- 前缀的 Codex 风格确认卡。
        function ConfirmCard({ matched, t }) {
          const [busy, setBusy] = useState(false)
          const [failed, setFailed] = useState(false)
          const [note, setNote] = useState('')
          const snap = useSyncExternalStore(matched.subscribe, matched.getSnapshot)
          const question = matched.questions?.[0]
          const options = question?.options ?? []
          const channel = snap.channel
          async function submit(event, label) {
            // 合成事件(isTrusted=false)一律不确认；只有真实用户输入才回传答案。
            if (!event.nativeEvent.isTrusted || busy) return
            if (channel === 'none') { setNote(t('confirmWaiting')); return }
            setBusy(true)
            setFailed(false)
            setNote('')
            try {
              await matched.answer({ answers: [{ id: question.id, selected: [label] }] })
              setNote(t('confirmSent'))
            } catch (error) {
              console.warn('[cxu confirm] answer failed', error)
              setBusy(false)
              setFailed(true)
            }
          }
          async function stop(event) {
            if (!event.nativeEvent.isTrusted) return
            const result = await ctx.sessions.binding(matched.sessionId)?.session.cancel()
            if (!result?.ok) throw new Error(result?.error.message ?? 'Session is no longer open')
          }
          return h('section', {
            className: 'cxu-confirm-card', style: cardStyle, 'aria-label': t('confirm'),
            'data-cxu-confirm': '', 'data-question-key': matched.key,
            'data-channel': channel, 'data-question-state': snap.state,
          },
            h('strong', null, t('confirm')),
            h('p', null, question?.question ?? ''),
            question?.detail ? h('p', { style: detailStyle }, question.detail) : null,
            h('div', null, options.map(option => h('button', {
              key: option.label, type: 'button', disabled: busy || channel === 'none',
              'data-cxu-confirm-option': option.label,
              onClick: event => void submit(event, option.label),
            }, option.label))),
            ' ',
            h('button', { type: 'button', disabled: busy, 'data-cxu-confirm-stop': '',
              onClick: event => { void stop(event).catch(error => { console.warn('[cxu confirm] stop failed', error); setFailed(true) }) } }, t('stop')),
            note && h('p', { role: 'status' }, note),
            failed && h('p', { role: 'status' }, t('failed')),
            h('details', null, h('summary', null, t('confirmFields')),
              h('pre', { style: detailStyle }, JSON.stringify({
                kind: matched.kind, key: matched.key, sessionId: matched.sessionId,
                callId: matched.callId, channel, state: snap.state, questions: matched.questions,
              }, null, 2))))
        }

        function NativeApproval({ matched: { pending, item, intent }, renderFactorySlot, t }) {
          if (typeof renderFactorySlot !== 'function') {
            throw new Error('[cxu native approval] renderFactorySlot is unavailable in conversation.composer')
          }
          const resolveText = text => ctx.locale.resolveText(text)
          const answer = label => pending.answer({ answers: [{ id: item.id, selected: [label] }] })
          return renderFactorySlot('conversation.approval.card', {
            requestKey: pending.key,
            title: intent.display ? resolveText(intent.display.question) : item.question,
            description: intent.display?.detail ? resolveText(intent.display.detail) : item.detail,
            subject: intent.subject,
            warning: { label: t('nativeRisk'), title: t('nativeRiskTitle'), detail: t('nativeRiskDetail') },
            allowLabel: intent.display?.approve ? resolveText(intent.display.approve) : intent.approve,
            canAnswer: () => {
              const { channel, closed } = pending.snapshot()
              return channel !== 'none' && !closed
            },
            onAllow: () => answer(intent.approve),
            onReject: () => answer(intent.reject),
            ...(intent.always === undefined ? {} : { onAlways: () => answer(intent.always) }),
          })
        }

        ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
          name: 'tool.call.toolview', key: 'cxu_probe', priority: -1, locale,
          inject: sessionId => ({ sessionId }),
        }, ProbeCard))
        ctx.slots.inject('conversation.composer', () => ctx.slots.register({
          name: 'conversation.composer', priority: 0, locale,
          select: ({ pendingInteraction }) => pendingInteraction?.kind === 'approval'
            && pendingInteraction.toolName === 'cxu_probe_approval' ? pendingInteraction : null,
        }, props => h(ApprovalCard, { ...props, key: props.matched.key })))

        // userQuestions 的 pending 载体是 PendingQuestion（kind:'question'），
        // 与 approval 的 PendingApproval 不同。只在问题 id 属于本插件(cxu- 前缀)
        // 时接管；否则返回 null 交给下一个候选（官方问题卡）。priority:-1 先于
        // 官方问题卡(default)与 approval 卡(1)。
        ctx.slots.inject('conversation.composer', () => ctx.slots.register({
          name: 'conversation.composer', priority: -1, locale,
          select: ({ pendingInteraction }) => {
            if (!pendingInteraction || pendingInteraction.kind !== 'question') return null
            const questions = pendingInteraction.questions
            if (!Array.isArray(questions)) return null
            return questions.some(question => typeof question?.id === 'string'
              && question.id.startsWith('cxu-') && !question.id.startsWith('cxu-native-approval-'))
              ? pendingInteraction : null
          },
        }, props => h(ConfirmCard, { ...props, key: props.matched.key })))

        ctx.slots.inject('conversation.composer', () => ctx.slots.register({
          name: 'conversation.composer', priority: -2, locale,
          select: ({ pendingInteraction }) => {
            if (pendingInteraction?.kind !== 'question') return null
            const item = pendingInteraction.questions[0]
            if (!item?.id?.startsWith('cxu-native-approval-') || item.intent?.kind !== 'approval') return null
            return { pending: pendingInteraction, item, intent: item.intent }
          },
        }, NativeApproval))
      },
    }
  },
})

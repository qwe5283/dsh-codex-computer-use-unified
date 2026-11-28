window.__ModuleLoader__.load({
  id: 'dsh-cxu-p0-probe',
  factory(require) {
    const { createElement: h, useEffect, useState } = require('react')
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
            stop: 'Stop generation', failed: 'Decision no longer available' },
          zh: { probe: 'CXU 工具卡', frames: '实时事件', approval: 'CXU 模拟授权',
            reason: '将单次决定回传给测试工具。', allow: '允许一次', reject: '拒绝',
            stop: '停止生成', failed: '此请求已结束' },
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

        ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
          name: 'tool.call.toolview', key: 'cxu_probe', priority: -1, locale,
          inject: sessionId => ({ sessionId }),
        }, ProbeCard))
        ctx.slots.inject('conversation.composer', () => ctx.slots.register({
          name: 'conversation.composer', priority: 0, locale,
          select: ({ pendingInteraction }) => pendingInteraction?.kind === 'approval'
            && pendingInteraction.toolName === 'cxu_probe_approval' ? pendingInteraction : null,
        }, props => h(ApprovalCard, { ...props, key: props.matched.key })))
      },
    }
  },
})

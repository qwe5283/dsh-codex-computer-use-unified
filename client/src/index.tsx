import { ComputerToolView } from './computer/ComputerToolView'
import activityStyles from './computer/activity-row.css'
import { messages, namespace } from './locale'
import primitiveStyles from './primitives/primitives.css'
import tokens from './tokens.css'
import type { ClientContext } from './types'
import { startUiBridge } from './ui-bridge'

export const inject = ['slots', 'locale'] as const

export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(namespace, messages), 'cxu: unified client locale')
  ctx.effect(() => {
    const style = document.createElement('style')
    style.dataset.cxuStyles = 'unified'
    style.textContent = [tokens, primitiveStyles, activityStyles].join('\n')
    document.head.append(style)
    return () => style.remove()
  }, 'cxu: unified client styles')
  ctx.effect(() => startUiBridge(ctx.locale), 'cxu: computer UI bridge')

  const slot = 'tool.call.toolview'
  for (const key of ['codex_computer_read', 'codex_computer_action']) {
    ctx.slots.inject(slot, () => ctx.slots.register({ name: slot, key, priority: -1, locale: namespace }, ComputerToolView))
  }
}

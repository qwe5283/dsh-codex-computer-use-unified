import type { ClientContext, LocaleResources } from './types'

export const inject = ['slots', 'locale'] as const

const locale = 'cxu-unified'
const messages: LocaleResources = {
  en: {
    'shell.title': 'Codex Computer Use',
    'shell.description': 'Unified computer and browser use for DeepSeek Harness.',
  },
  zh: {
    'shell.title': 'Codex 电脑使用',
    'shell.description': '为 DeepSeek Harness 提供统一的电脑与浏览器使用体验。',
  },
}

export function apply(ctx: ClientContext): void {
  ctx.effect(
    () => ctx.locale.register(locale, messages),
    'cxu: unified client locale',
  )

  ctx.effect(() => {
    console.info('[cxu] client shell mounted')
    return () => {
      console.info('[cxu] client shell unmounted')
    }
  }, 'cxu: unified client shell lifecycle')

  // P1 intentionally leaves codex_computer_* / codex_browser_* toolviews
  // untouched so their native JSON output remains available for integration checks.
}

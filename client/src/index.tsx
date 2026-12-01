import { useSyncExternalStore } from 'react'
import { CxuApprovalCard } from './approval/CxuApprovalCard'
import { selectCxuApproval } from './approval/select'
import { ComputerToolView } from './computer/ComputerToolView'
import activityStyles from './computer/activity-row.css'
import { BrowserPreviewPane, BrowserPreviewPaneTitle } from './browser/BrowserPreviewPane'
import { BrowserActivityToolView, BrowserJsToolView } from './browser/BrowserToolView'
import browserStyles from './browser/browser-card.css'
import { BROWSER_PREVIEW_ID, BROWSER_PREVIEW_KIND, browserPanelStore } from './browser/panel-store'
import { messages, namespace, translateComputer as translate } from './locale'
import primitiveStyles from './primitives/primitives.css'
import { BrowserSettingsSection } from './settings/BrowserSettingsSection'
import { ComputerSettingsSection, type SettingsSectionProps } from './settings/ComputerSettingsSection'
import { BrowserSettingsIcon, ComputerSettingsIcon } from './settings/SettingsIcons'
import settingsStyles from './settings/settings.css'
import tokens from './tokens.css'
import type { ClientContext, ToolViewProps } from './types'
import { refreshUiConfig, startUiBridge } from './ui-bridge'

export const inject = ['slots', 'locale'] as const

export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(namespace, messages), 'cxu: unified client locale')
  ctx.effect(() => {
    const style = document.createElement('style')
    style.dataset.cxuStyles = 'unified'
    style.textContent = [tokens, primitiveStyles, activityStyles, browserStyles, settingsStyles].join('\n')
    document.head.append(style)
    return () => style.remove()
  }, 'cxu: unified client styles')
  ctx.effect(() => startUiBridge(ctx.locale), 'cxu: computer UI bridge')

  const getLocale = () => ctx.locale.getSnapshot().active
  const subscribeLocale = (notify: () => void) => ctx.locale.subscribe(notify)
  const useLocale = () => useSyncExternalStore(subscribeLocale, getLocale, getLocale)
  const composer = 'conversation.composer'
  ctx.slots.inject(composer, () => ctx.slots.register({
    name: composer, priority: -1, locale: namespace,
    select: ({ pendingInteraction }) => selectCxuApproval(pendingInteraction),
    inject: () => ({ resolveText: (text: Parameters<ClientContext['locale']['resolveText']>[0]) => ctx.locale.resolveText(text) }),
  }, function CxuApproval(props: Omit<Parameters<typeof CxuApprovalCard>[0], 'locale'>) {
    return <CxuApprovalCard {...props} locale={useLocale()} />
  }))

  const section = 'settings.section'
  const iconSlot = 'settings.section.icon'
  for (const [id, order, title, Section, Icon] of [
    ['cxu-computer', 60, 'settings.computer.title', ComputerSettingsSection, ComputerSettingsIcon],
    ['cxu-browser', 61, 'settings.browser.title', BrowserSettingsSection, BrowserSettingsIcon],
  ] as const) {
    ctx.slots.inject(section, () => ctx.slots.register({
      name: section, id, order, label: () => translate(getLocale(), title), locale: namespace,
    }, function CxuSettings(props: SettingsSectionProps) {
      return <Section {...props} locale={useLocale()} onConfigSaved={refreshUiConfig} />
    }))
    ctx.slots.inject(iconSlot, () => ctx.slots.register({ name: iconSlot, id, locale: namespace }, Icon))
  }

  const slot = 'tool.call.toolview'
  for (const key of ['codex_computer_read', 'codex_computer_action', 'codex_computer_js', 'codex_computer_status', 'codex_computer_stop']) {
    ctx.slots.inject(slot, () => ctx.slots.register({ name: slot, key, priority: -1, locale: namespace }, ComputerToolView))
  }
  for (const key of ['codex_browser_setup', 'codex_browser_status', 'codex_browser_stop']) {
    ctx.slots.inject(slot, () => ctx.slots.register({ name: slot, key, priority: -1, locale: namespace }, BrowserActivityToolView))
  }

  let openSidePanel: ((sessionId: string, callId: string) => void) | undefined
  const navigationListeners = new Set<() => void>()
  const subscribeNavigation = (notify: () => void) => {
    navigationListeners.add(notify)
    return () => { navigationListeners.delete(notify) }
  }
  const getNavigation = () => openSidePanel
  ctx.inject?.(['sidebarRight', 'sidebarRightTabs'], scope => {
    scope.effect(() => scope.sidebarRightTabs.register({
      id: BROWSER_PREVIEW_ID, kind: BROWSER_PREVIEW_KIND, priority: 'extension', multiple: false, keepMounted: true,
      title: () => translate(ctx.locale.getSnapshot().active, 'browser.panel.title'),
    }), 'cxu: browser preview tab type')
    scope.effect(() => scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
      name: 'sidebar.right.pane.tab', key: BROWSER_PREVIEW_ID, locale: namespace,
    }, BrowserPreviewPane)), 'cxu: browser preview pane')
    scope.effect(() => scope.slots.inject('sidebar.right.pane.tab.title', () => scope.slots.register({
      name: 'sidebar.right.pane.tab.title', key: BROWSER_PREVIEW_ID, locale: namespace,
    }, BrowserPreviewPaneTitle)), 'cxu: browser preview tab title')
    scope.effect(() => {
      openSidePanel = (sessionId, callId) => scope.sidebarRight.openTab(BROWSER_PREVIEW_KIND, { params: { sessionId, callId }, revealIfOpened: true })
      navigationListeners.forEach(notify => notify())
      return () => {
        openSidePanel = undefined
        navigationListeners.forEach(notify => notify())
        browserPanelStore.clear()
      }
    }, 'cxu: browser preview navigation')
  })
  ctx.slots.inject(slot, () => ctx.slots.register({
    name: slot, key: 'codex_browser_js', priority: -1, locale: namespace, inject: sessionId => ({ sessionId }),
  }, function BrowserJsView(props: ToolViewProps) {
    const open = useSyncExternalStore(subscribeNavigation, getNavigation, getNavigation)
    return <BrowserJsToolView {...props} openSidePanel={open} />
  }))
}

export { BrowserUseCard, resolveBrowserCardState } from './browser/BrowserUseCard'
export { BrowserUsePreview } from './browser/BrowserUsePreview'
export { HandoffOverlay, handoffCtaKey } from './browser/HandoffOverlay'
export { AgentCursor } from './primitives/AgentCursor'

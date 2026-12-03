import type { ActivityRowProps } from '../../client/src/computer/ActivityRow'
import { formatComputerActivity } from '../../client/src/computer/activity-map'

const canvas = document.createElement('canvas')
canvas.width = 192
canvas.height = 96
const art = canvas.getContext('2d')!
art.fillStyle = '#e6eff8'
art.fillRect(0, 0, 192, 96)
art.fillStyle = '#ffffff'
art.fillRect(18, 14, 156, 68)
art.fillStyle = '#26435a'
art.fillRect(18, 14, 156, 16)
art.fillStyle = '#ffffff'
art.font = '10px system-ui'
art.fillText('Sample note', 25, 25)
art.fillStyle = '#26435a'
art.fillText('Fixture image', 25, 47)
art.fillStyle = '#a3bdd1'
art.fillRect(25, 55, 80, 2)
art.fillRect(25, 61, 56, 2)

export const samplePng = canvas.toDataURL('image/png')
export const sampleAttachment = {
  attachmentId: 'sha256:p11-qa-fixture-attachment',
  mediaType: 'image/png',
  width: 192,
  height: 96,
  bytes: 1024,
}

export const fixtureTelemetry = {
  inspectCalls: new Map<string, number>(),
  factorySlotCalls: [] as Array<{ name: string; align: unknown; images: unknown[]; loadImage: unknown }>,
  factoryFallbackCalls: 0,
}

function makeInspect(id: string) {
  return () => {
    fixtureTelemetry.inspectCalls.set(id, (fixtureTelemetry.inspectCalls.get(id) ?? 0) + 1)
  }
}

const loadFixtureImage = async () => samplePng

function renderQaFactorySlot(name: string, input: Record<string, unknown>) {
  const images = Array.isArray(input.images) ? input.images : []
  fixtureTelemetry.factorySlotCalls.push({ name, align: input.align, images, loadImage: input.loadImage })
  return <div className="cxu-qa-factory-gallery" data-slot-name={name} data-align={String(input.align ?? '')} data-count={images.length}>
    Factory gallery ({images.length})
  </div>
}

const details = { args: { action: 'click', app: 'Notepad' }, resultText: 'Click completed.' }
const pictured = {
  ...details,
  images: [{ src: samplePng, width: 192, height: 96, alt: 'Drawn sample note' }],
}
const factoryPictured = {
  ...details,
  images: [{ id: sampleAttachment.attachmentId, attachment: sampleAttachment, width: 192, height: 96, alt: 'Attachment sample note' }],
}
const longLines = (prefix: string) => Array.from({ length: 16 }, (_, i) => `${prefix} line ${String(i + 1).padStart(2, '0')}: const { sky } = await import("@oai/sky");`).join('\n')
const scrollableDetails = {
  args: longLines('input'),
  resultText: longLines('output'),
  errorText: longLines('error'),
}

export interface VisualFixtureSpec extends Partial<ActivityRowProps> {
  hostTheme?: 'light' | 'dark'
}

export const fixtures: Record<string, VisualFixtureSpec> = {
  'active-light-en': { state: 'active' },
  'active-light-zh': { state: 'active', locale: 'zh' },
  'completed-collapsed-light': {},
  'completed-collapsed-zh': { locale: 'zh' },
  'completed-expanded-light': { expanded: true, details: pictured, inspect: makeInspect('completed-expanded-light') },
  'factory-slot-light': {
    expanded: true,
    details: factoryPictured,
    loadImage: loadFixtureImage,
    renderFactorySlot: renderQaFactorySlot,
    inspect: makeInspect('factory-slot-light'),
  },
  'factory-unavailable-light': {
    expanded: true,
    details: factoryPictured,
    loadImage: loadFixtureImage,
    renderFactorySlot: (_name, _input, options) => {
      fixtureTelemetry.factoryFallbackCalls++
      return options?.fallback
    },
  },
  'scrollable-io-light': { expanded: true, locale: 'zh', details: scrollableDetails },
  'failed-light': { state: 'failed', expanded: true, details: { args: details.args, errorText: 'The target did not respond.' } },
  'failed-host-tokens-light': { state: 'failed', hostTheme: 'light', details: { args: details.args, errorText: 'The target did not respond.' } },
  'long-summary-light': {
    summary: 'Clicking the deeply nested confirmation button inside the release checklist dialog in Notepad with an intentionally very long summary string',
  },
  'readable-app-light': { summary: 'Clicked in Paint' },
  'semantic-title-light': { summary: 'Review release notes' },
  'semantic-title-failed-light': { state: 'failed', summary: 'Review release notes (failed)', details: { args: details.args, errorText: 'The target did not respond.' } },
  'semantic-title-failed-zh': { state: 'failed', locale: 'zh', summary: '整理发布说明（失败）', details: { args: details.args, errorText: 'The target did not respond.' } },
  'cancelled-en': { state: 'cancelled' },
  'host-tokens-light': { hostTheme: 'light' },
  'interactive-toggle': { details: pictured, inspect: makeInspect('interactive-toggle') },
  'interactive-reduced': { reducedMotion: true },
  'active-reduced': { state: 'active', reducedMotion: true },
  'active-reduced-light-zh': { state: 'active', reducedMotion: true, locale: 'zh' },
  'completed-reduced-light-en': { reducedMotion: true },
  'completed-reduced-light-zh': { reducedMotion: true, locale: 'zh' },
  'active-hidden': { state: 'active' },
  'active-dark-en': { state: 'active', theme: 'dark' },
  'active-dark-zh': { state: 'active', theme: 'dark', locale: 'zh' },
  'completed-collapsed-dark': { theme: 'dark' },
  'completed-collapsed-dark-zh': { theme: 'dark', locale: 'zh' },
  'completed-expanded-dark': { theme: 'dark', expanded: true, details: pictured, inspect: makeInspect('completed-expanded-dark') },
  'failed-dark': { state: 'failed', theme: 'dark', expanded: true, details: { args: details.args, errorText: 'The target did not respond.' } },
  'failed-host-tokens-dark': { state: 'failed', theme: 'dark', hostTheme: 'dark', details: { args: details.args, errorText: 'The target did not respond.' } },
  'cancelled-zh': { theme: 'dark', locale: 'zh', state: 'cancelled' },
  'host-tokens-dark': { theme: 'dark', hostTheme: 'dark' },
  'no-details': { theme: 'dark', details: undefined },
  'active-reduced-dark-en': { state: 'active', theme: 'dark', reducedMotion: true },
  'active-reduced-dark-zh': { state: 'active', theme: 'dark', reducedMotion: true, locale: 'zh' },
  'completed-reduced-dark-en': { theme: 'dark', reducedMotion: true },
  'completed-reduced-dark-zh': { theme: 'dark', reducedMotion: true, locale: 'zh' },
}

export function activityProps(overrides: VisualFixtureSpec): ActivityRowProps {
  const { hostTheme: _hostTheme, ...rest } = overrides
  const { state = 'completed', locale = 'en' } = rest
  const summary = formatComputerActivity({
    toolKey: 'click', state, locale, app: locale === 'zh' ? '记事本' : 'Notepad',
  })!
  return { state, locale, summary, theme: 'light', details, ...rest }
}

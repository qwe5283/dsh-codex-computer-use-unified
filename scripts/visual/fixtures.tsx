import { useState } from 'react'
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

const details = { args: { action: 'click', app: 'Notepad' }, resultText: 'Click completed.' }
const pictured = {
  ...details,
  images: [{ src: canvas.toDataURL('image/png'), width: 192, height: 96, alt: 'Drawn sample note' }],
}

export function Accessory() {
  const [clicks, setClicks] = useState(0)
  return <button className="fixture-accessory" type="button" data-clicks={clicks}
    onClick={() => setClicks(value => value + 1)}>Accessory ({clicks})</button>
}

export const fixtures: Record<string, Partial<ActivityRowProps>> = {
  'active-light-en': { state: 'active' },
  'active-light-zh': { state: 'active', locale: 'zh' },
  'completed-collapsed-light': {},
  'completed-collapsed-zh': { locale: 'zh' },
  'completed-expanded-light': { expanded: true, details: pictured },
  'failed-light': { state: 'failed', expanded: true, details: { args: details.args, errorText: 'The target did not respond.' } },
  'failed-host-light': { state: 'failed', appearance: 'host', details: { args: details.args, errorText: 'The target did not respond.' } },
  'readable-app-light': { summary: 'Clicked in Paint' },
  'semantic-title-light': { summary: 'Review release notes' },
  'semantic-title-failed-light': { state: 'failed', summary: 'Review release notes (failed)', details: { args: details.args, errorText: 'The target did not respond.' } },
  'semantic-title-failed-zh': { state: 'failed', locale: 'zh', summary: '整理发布说明（失败）', details: { args: details.args, errorText: 'The target did not respond.' } },
  'cancelled-en': { state: 'cancelled' },
  'host-light': { appearance: 'host' },
  'interactive-toggle': { details: pictured },
  'with-accessory': { accessory: <Accessory /> },
  'active-reduced': { state: 'active', reducedMotion: true },
  'active-reduced-light-zh': { state: 'active', reducedMotion: true, locale: 'zh' },
  'completed-reduced-light-en': { reducedMotion: true },
  'completed-reduced-light-zh': { reducedMotion: true, locale: 'zh' },
  'active-hidden': { state: 'active' },
  'active-dark-en': { state: 'active', theme: 'dark' },
  'active-dark-zh': { state: 'active', theme: 'dark', locale: 'zh' },
  'completed-collapsed-dark': { theme: 'dark' },
  'completed-collapsed-dark-zh': { theme: 'dark', locale: 'zh' },
  'completed-expanded-dark': { theme: 'dark', expanded: true, details: pictured },
  'failed-dark': { state: 'failed', theme: 'dark', expanded: true, details: { args: details.args, errorText: 'The target did not respond.' } },
  'failed-host-dark': { state: 'failed', theme: 'dark', appearance: 'host', details: { args: details.args, errorText: 'The target did not respond.' } },
  'cancelled-zh': { theme: 'dark', locale: 'zh', state: 'cancelled' },
  'host-dark': { theme: 'dark', appearance: 'host' },
  'no-details': { theme: 'dark', details: undefined },
  'active-reduced-dark-en': { state: 'active', theme: 'dark', reducedMotion: true },
  'active-reduced-dark-zh': { state: 'active', theme: 'dark', reducedMotion: true, locale: 'zh' },
  'completed-reduced-dark-en': { theme: 'dark', reducedMotion: true },
  'completed-reduced-dark-zh': { theme: 'dark', reducedMotion: true, locale: 'zh' },
}

export function activityProps(overrides: Partial<ActivityRowProps>): ActivityRowProps {
  const { state = 'completed', locale = 'en' } = overrides
  const summary = formatComputerActivity({
    toolKey: 'click', state, locale, app: locale === 'zh' ? '记事本' : 'Notepad',
  })!
  return { state, locale, summary, theme: 'light', details, ...overrides }
}

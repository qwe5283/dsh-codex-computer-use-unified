import { formatComputerActivity } from '../../client/src/computer/activity-map'
import { fixtureTelemetry, sampleAttachment, samplePng } from './fixtures'

const rowSelector = '[data-cxu="activity-row"]'
const fixture = (id: string) => `[data-fixture="${id}"]`
const part = (name: string) => `.cxu-activity-${name}`
const hitSelector = (id: string) => `${fixture(id)} ${part('hit')}`
function element<T extends Element = HTMLElement>(parent: ParentNode, selector: string) {
  const found = parent.querySelector<T>(selector)
  if (!found) throw new Error(`Missing ${selector}`)
  return found
}
const row = (id: string) => element(document, `${fixture(id)} ${rowSelector}`)
const within = (node: ParentNode, name: string) => element(node, part(name))
const css = (node: Element) => getComputedStyle(node)
const rect = (node: Element) => node.getBoundingClientRect()
const near = (a: number, b: number, tolerance = 0.1) => Math.abs(a - b) <= tolerance
const size = (node: Element, w: number, h: number) => near(rect(node).width, w) && near(rect(node).height, h)
const idOf = (node: HTMLElement) => node.closest<HTMLElement>('[data-fixture]')!.dataset.fixture!
const report = <T extends { ok: boolean }>(checks: T[]) => ({ ok: checks.every(check => check.ok), detail: checks })
const nextPaint = () => new Promise(requestAnimationFrame)
async function until<T>(sample: () => T, ready: (value: T) => boolean, label: string) {
  const deadline = performance.now() + 1500
  do {
    const value = sample()
    if (ready(value)) return value
    await nextPaint()
  } while (performance.now() < deadline)
  throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(sample())}`)
}

function reveal(node: HTMLElement) {
  const style = css(node)
  return { height: rect(node).height, opacity: Number(style.opacity), overflow: style.overflow, inert: node.inert,
    duration: style.transitionDuration, easing: style.transitionTimingFunction }
}

function indicator(node: HTMLElement) {
  const idle = within(node, 'icon-idle'), chevron = within(node, 'chevron')
  const matrix = new DOMMatrixReadOnly(css(chevron).transform)
  return { icon: Number(css(idle).opacity), chevron: Number(css(chevron).opacity), angle: Math.atan2(matrix.b, matrix.a) * 180 / Math.PI }
}

function tokenColor(node: HTMLElement, token: string) {
  const sample = document.createElement('span')
  sample.hidden = true
  sample.style.color = `var(${token})`
  node.append(sample)
  const color = css(sample).color
  sample.remove()
  return color
}

const themeTokens = [
  ['text', 'label-primary', 'rgb(40, 40, 40)', 'rgb(220, 220, 220)'],
  ['text-secondary', 'label-secondary', 'rgb(93, 93, 93)', 'rgb(175, 175, 175)'],
  ['text-tertiary', 'label-tertiary', 'rgb(143, 143, 143)', 'rgb(143, 143, 143)'],
  ['text-caption', 'label-caption', 'rgb(156, 163, 175)', 'rgb(115, 115, 115)'],
  ['surface', 'bg-base', 'rgb(255, 255, 255)', 'rgb(33, 33, 33)'],
  ['surface-secondary', 'bg-layer-1', 'rgb(247, 247, 247)', 'rgb(24, 24, 24)'],
  ['surface-elevated', 'card-fill', 'rgb(255, 255, 255)', 'rgb(42, 42, 42)'],
  ['surface-elevated-secondary', 'bg-layer-2', 'rgb(242, 242, 242)', 'rgb(48, 48, 48)'],
  ['code-surface', 'markdown-code-block', 'rgb(247, 247, 247)', 'rgb(24, 24, 24)'],
  ['border', 'border-l1', 'rgba(13, 13, 13, 0.1)', 'rgba(255, 255, 255, 0.12)'],
  ['handoff-mask', 'bg-mask-1', 'rgba(0, 0, 0, 0.2)', 'rgba(0, 0, 0, 0.2)'],
  ['error', 'state-error-primary', 'rgb(180, 35, 24)', 'rgb(249, 112, 102)'],
  ['warn', 'state-warn-label', 'rgb(181, 71, 8)', 'rgb(253, 176, 34)'],
]

export async function runActivityAssertions(interact: (kind: string, selector?: string) => Promise<void>) {
  const results: { id: string; ok: boolean; detail: unknown }[] = []
  async function check(id: string, test: () => { ok: boolean; detail: unknown } | Promise<{ ok: boolean; detail: unknown }>) {
    try { results.push({ id, ...await test() }) }
    catch (error) { results.push({ id, ok: false, detail: String(error) }) }
  }

  const rows = [...document.querySelectorAll<HTMLElement>(`#fixtures ${rowSelector}`)].filter(node => rect(node).width > 0)
  const toggleId = 'interactive-toggle'
  const toggleRow = row(toggleId)
  const toggleHit = within(toggleRow, 'hit')
  const toggleReveal = within(toggleRow, 'reveal')
  const park = () => interact('hover', '[data-park]')
  await park()

  await check('A-01', () => report(rows.map(node => {
    const header = within(node, 'header'), title = within(node, 'title'), summary = within(node, 'summary')
    const height = rect(header).height, width = rect(header).width
    const typography = [title, summary].map(el => [css(el).fontSize, css(el).lineHeight])
    const transparent = [header, node].every(el => css(el).backgroundColor === 'rgba(0, 0, 0, 0)' && css(el).borderWidth === '0px')
    return { fixture: idOf(node), height, width, typography, transparent,
      ok: css(header).display === 'flex' && css(header).alignItems === 'center' && css(header).padding === '0px'
        && near(width, rect(node).width) && near(height, 24) && typography.every(([font, line]) => font === '13px' && line === '24px')
        && transparent && node.dataset.appearance === undefined }
  })))

  await check('A-02', () => report(rows.map(node => {
    const icon = within(node, 'leading'), title = within(node, 'title'), sep = within(node, 'sep'), summary = within(node, 'summary')
    const gaps = [rect(title).left - rect(icon).right, rect(sep).left - rect(title).right, rect(summary).left - rect(sep).right]
    const truncated = summary.scrollWidth > summary.clientWidth
    return { fixture: idOf(node), title: title.textContent, gaps, truncated,
      ok: title.textContent === (node.closest('[lang="zh-CN"]') ? '电脑操控' : 'Computer use')
        && gaps.every((gap, index) => near(gap, [6, 8, 8][index])) && size(sep, 2, 2)
        && sep.getAttribute('aria-hidden') === 'true' && css(sep).backgroundColor === tokenColor(node, '--cxu-text-caption')
        && css(summary).whiteSpace === 'nowrap' && css(summary).textOverflow === 'ellipsis' && css(summary).overflow === 'hidden'
        && rect(summary).right <= rect(within(node, 'header')).right + 0.1
        && (idOf(node) !== 'long-summary-light' || truncated) }
  })))

  await check('A-03', () => report(rows.map(node => {
    const slot = within(node, 'leading'), icon = element(slot, `${part('icon-idle')} svg`)
    const chevron = slot.querySelector(part('chevron'))
    const centerX = (el: Element) => rect(el).left + rect(el).width / 2
    const centerY = (el: Element) => rect(el).top + rect(el).height / 2
    const centered = [icon, ...(chevron ? [chevron] : [])].every(el => near(centerX(el), centerX(slot)) && near(centerY(el), centerY(slot)))
    return { fixture: idOf(node), slot: [rect(slot).width, rect(slot).height], centered,
      ok: size(slot, 16, 16) && size(icon, 14, 14) && (!chevron || size(chevron, 14, 14)) && centered
        && slot.getAttribute('aria-hidden') === 'true' && !icon.getAnimations().length }
  })))

  await check('A-04', () => report(['light', 'dark'].flatMap(theme => {
    const host = row(`host-tokens-${theme}`), fallback = row(`completed-collapsed-${theme}`)
    return [...themeTokens.map(([token, alias, light, dark]) => {
      const actual = tokenColor(host, `--cxu-${token}`), inherited = tokenColor(host, `--dsw-alias-${alias}`)
      const standalone = tokenColor(fallback, `--cxu-${token}`)
      const expected = theme === 'light' ? light : dark
      return { theme, token, actual, inherited, standalone, expected,
        ok: Boolean(css(host).getPropertyValue(`--dsw-alias-${alias}`).trim()) && actual === inherited && standalone === expected }
    }), { theme, token: 'accent', ok: tokenColor(host, '--cxu-accent') === 'rgb(2, 133, 255)'
        && tokenColor(host, '--cxu-accent') !== tokenColor(host, '--dsw-alias-border-selected') }]
  })))

  await check('A-05', async () => {
    const checks = []
    for (const theme of ['light', 'dark']) {
      for (const id of [`completed-collapsed-${theme}`, `host-tokens-${theme}`]) {
        await park()
        const node = row(id), header = within(node, 'header'), summary = within(node, 'summary')
        const before = indicator(node), initialColor = css(summary).color
        const secondary = tokenColor(node, '--cxu-text-secondary')
        await interact('hover', hitSelector(id))
        const hovered = await until(() => ({ ...indicator(node), color: css(summary).color }),
          value => value.icon === 0 && value.chevron === 1 && value.color === secondary, `${id} hover`)
        checks.push({ id, before, hovered, initialColor, ok: before.icon === 1 && before.chevron === 0 && before.angle === 0
          && near(hovered.angle, 0) && header.matches(':hover') && initialColor === tokenColor(node, '--cxu-text-tertiary') })
      }
    }
    await park()
    return report(checks)
  })

  await check('A-06', async () => {
    let trusted = false
    toggleHit.addEventListener('focus', event => { trusted = event.isTrusted }, { once: true })
    await interact('tab-to', hitSelector(toggleId))
    const focused = await until(() => indicator(toggleRow), v => v.chevron === 1 && v.icon === 0, 'keyboard focus indicator')
    const expanded = rows.filter(node => node.dataset.expanded === 'true').map(node => ({ id: idOf(node), ...indicator(node) }))
    return { ok: trusted && toggleHit.matches(':focus-visible') && toggleHit.getAttribute('aria-expanded') === 'false'
      && near(focused.angle, 0) && css(within(toggleRow, 'summary')).color === tokenColor(toggleRow, '--cxu-text')
      && expanded.every(v => v.icon === 0 && v.chevron === 1 && near(v.angle, 90)), detail: { trusted, focused, expanded } }
  })

  await check('A-07', () => {
    const hits = rows.filter(node => node.querySelector(part('hit'))).map(node => {
      const hit = within(node, 'hit'), header = rect(within(node, 'header')), box = rect(hit), style = css(hit)
      const ids = hit.getAttribute('aria-labelledby')?.split(' ').map(id => document.getElementById(id))
      const bounds = [box.x - header.x, box.y - header.y, box.width - header.width, box.height - header.height]
      return { id: idOf(node), bounds, expanded: hit.getAttribute('aria-expanded'),
        ok: hit.tagName === 'BUTTON' && bounds.every(v => near(v, 0)) && style.borderRadius === '6px'
          && hit.getAttribute('aria-expanded') === node.dataset.expanded
          && ids?.length === 2 && ids[0] === within(node, 'title') && ids[1] === within(node, 'summary') }
    })
    const shadow = css(toggleHit).boxShadow
    const noDetails = !row('no-details').querySelector(`${part('hit')}, ${part('chevron')}, ${part('reveal')}`)
    return { ok: hits.every(v => v.ok) && toggleHit.matches(':focus-visible') && /\b0px 0px 0px 2px\b.*\binset\b/.test(shadow)
      && noDetails, detail: { hits, shadow, noDetails } }
  })

  await check('A-08', () => report(rows.filter(node => node.dataset.expanded === 'false' && node.querySelector(part('reveal')))
    .map(node => {
      const value = reveal(within(node, 'reveal'))
      return { id: idOf(node), ...value, ok: near(value.height, 0) && value.opacity === 0 && value.overflow === 'hidden'
        && value.inert && !node.querySelector('.cxu-image-body, .cxu-inspect-button') }
    })))

  await check('A-09', async () => {
    const before = reveal(toggleReveal), body = within(toggleRow, 'body')
    let trusted = false, animationFrame = 0
    let middle: ReturnType<typeof reveal> | undefined
    function sample() {
      const v = reveal(toggleReveal)
      if (v.height > 0 && v.height < rect(body).height && v.opacity > 0 && v.opacity < 1 && v.overflow === 'hidden') middle = v
      if (!middle) animationFrame = requestAnimationFrame(sample)
    }
    toggleHit.addEventListener('click', event => { trusted = event.isTrusted }, { once: true })
    animationFrame = requestAnimationFrame(sample)
    try {
      await interact('click', hitSelector(toggleId))
      const after = await until(() => reveal(toggleReveal), v => v.opacity === 1 && v.overflow === 'visible', 'open reveal')
      const open = toggleRow.dataset.expanded === 'true' && toggleHit.getAttribute('aria-expanded') === 'true'
      const contentHeight = rect(body).height
      await interact('click', hitSelector(toggleId))
      const closed = await until(() => reveal(toggleReveal), v => v.opacity === 0 && near(v.height, 0), 'closed reveal')
      return { ok: trusted && Boolean(middle) && near(before.height, 0) && open && near(after.height, contentHeight)
        && !after.inert && after.duration.split(', ').includes('0.3s') && after.easing.includes('cubic-bezier(0.19, 1, 0.22, 1)')
        && closed.inert && closed.overflow === 'hidden' && toggleHit.getAttribute('aria-expanded') === 'false',
        detail: { trusted, before, middle, after, contentHeight, closed } }
    } finally { cancelAnimationFrame(animationFrame) }
  })

  await check('A-10', () => {
    const node = row('scrollable-io-light'), card = element(node, '.cxu-io-card')
    const style = css(card), sections = [...card.querySelectorAll<HTMLElement>('.cxu-io-section')]
    const authored = [...document.styleSheets].flatMap(sheet => [...sheet.cssRules]).some(rule =>
      rule instanceof CSSStyleRule && card.matches(rule.selectorText) && /^0?\.5px\s/.test(rule.style.getPropertyValue('border')))
    const snapped = Math.max(1, Math.floor(0.5 * devicePixelRatio)) / devicePixelRatio
    const labels = sections.map(section => element(section, '.cxu-io-label'))
    const scrolls = sections.map((section, i) => {
      const label = labels[i], text = element(section, '.cxu-io-text')
      section.scrollTop = 32
      const before = rect(label).top, textBefore = rect(text).top
      section.scrollTop = 64
      const independent = sections.every((other, j) => i === j || other.scrollTop === 0)
      const stable = near(rect(label).top, before) && near(textBefore - rect(text).top, 32)
      const scrollTop = section.scrollTop
      section.scrollTop = 0
      return { label: label.textContent, scrollTop, independent, stable,
        ok: css(section).display === 'grid' && css(section).overflowY === 'auto' && css(section).maxHeight === '150px'
          && css(label).position === 'sticky' && css(label).top === '0px' && rect(label).right < rect(text).left
          && scrollTop === 64 && independent && stable && css(text).whiteSpace === 'pre-wrap' }
    })
    const labelsText = labels.map(label => label.textContent).join('/')
    const hairline = authored && near(parseFloat(style.borderTopWidth), snapped, 0.01)
    const failed = element(row('failed-light'), '.cxu-io-text[data-error="true"]')
    return { ok: labelsText === '输入/输出/错误' && scrolls.every(v => v.ok) && hairline && style.borderRadius === '10px'
      && style.backgroundColor === tokenColor(node, '--cxu-code-surface') && style.borderTopColor === tokenColor(node, '--cxu-border')
      && card.querySelectorAll('.cxu-io-divider').length === 2 && failed.textContent === 'The target did not respond.'
      && css(failed).color === tokenColor(row('failed-light'), '--cxu-error'),
      detail: { scrolls, dpr: devicePixelRatio, border: style.borderTopWidth, hairline, labelsText } }
  })

  await check('A-11', async () => {
    const active = ['active-light-en', 'active-light-zh', 'active-dark-en', 'active-dark-zh'].map(row)
    await until(() => active.map(node => node.getAnimations({ subtree: true }).length), count => count.every(n => n === 2), 'continuous shimmers')
    const full = active.map(node => {
      const tracks = [...node.querySelectorAll('.cxu-shimmer-continuous')].map(el => {
        const style = css(el), animation = el.getAnimations()[0]
        return { name: style.animationName, time: Number(animation?.currentTime), duration: style.animationDuration,
          easing: style.animationTimingFunction, iterations: style.animationIterationCount, playState: animation?.playState }
      })
      return { id: idOf(node), tracks }
    })
    const advancing = await until(() => active[0].getAnimations({ subtree: true }).map(v => Number(v.currentTime)),
      times => times.length === 2 && times.every((time, i) => time > full[0].tracks[i].time), 'shimmer time advancing')
    const motion = (node: HTMLElement) => ({ id: idOf(node), motion: node.dataset.motion,
      classes: node.querySelectorAll('.cxu-shimmer-continuous').length, animations: node.getAnimations({ subtree: true }).length })
    const explicit = rows.filter(node => node.dataset.state === 'active' && node.dataset.motion === 'reduced').map(motion)
    const hidden = motion(row('active-hidden'))
    await interact('motion-reduce')
    try {
      const media = await until(() => active.map(motion), values => values.every(v => v.motion === 'reduced' && v.classes === 0 && v.animations === 0), 'reduced-motion media')
      return { ok: full.every(v => v.tracks.length === 2 && v.tracks.every(t => t.name === 'cxu-shimmer-background' && t.duration === '2s'
        && /^steps\(48(?:, (?:end|jump-end))?\)$/.test(t.easing) && t.iterations === 'infinite' && t.playState === 'running'))
        && explicit.length === 4 && explicit.every(v => v.classes === 0 && v.animations === 0) && hidden.animations === 0
        && !rect(row('active-hidden')).width && matchMedia('(prefers-reduced-motion: reduce)').matches,
        detail: { full, advancing, explicit, hidden, media } }
    } finally { await interact('motion-reset') }
  })

  await check('A-12', async () => {
    const id = 'interactive-reduced', node = row(id), hit = within(node, 'hit'), panel = within(node, 'reveal')
    await park()
    await interact('tab-to', hitSelector(id))
    let trusted = false
    hit.addEventListener('click', event => { trusted = event.isTrusted }, { once: true })
    await interact('space')
    const open = reveal(panel), arrow = indicator(node)
    const expanded = hit.getAttribute('aria-expanded') === 'true'
    await interact('space')
    const closed = reveal(panel)
    return { ok: trusted && expanded && open.height > 0 && open.opacity === 1 && !open.inert && open.overflow === 'visible'
      && open.duration.split(', ').every(v => v === '0s') && arrow.chevron === 1 && near(arrow.angle, 90)
      && closed.height === 0 && closed.opacity === 0 && closed.inert && hit.getAttribute('aria-expanded') === 'false',
      detail: { id, trusted, expanded, open, arrow, closed } }
  })

  await check('A-13', async () => {
    await interact('blur')
    await park()
    const terminal = rows.filter(node => node.dataset.state !== 'active')
    await until(() => terminal.flatMap(node => node.getAnimations({ subtree: true })), values => !values.length, 'terminal row transitions')
    return report(terminal.map(node => {
      const summary = within(node, 'summary'), stopped = node.dataset.state === 'cancelled', text = summary.textContent
      const label = idOf(node) === 'cancelled-zh' ? '已停止' : 'Stopped'
      return { id: idOf(node), text, ok: !node.querySelector('.cxu-shimmer-continuous')
        && (!stopped || text === label && css(summary).color === tokenColor(node, '--cxu-warn')) }
    }))
  })

  await check('A-14', () => {
    const text = '1234567890'.repeat(4) + '123456789'
    const cases = [
      { id: 'detail+app', toolKey: 'type_text', args: { text: '  a   b ', app: 'Notepad' }, expected: 'Typing text “a b” in Notepad' },
      { id: 'detail only', toolKey: 'type_text', args: { text: 'a b' }, expected: 'Typing text “a b”' },
      { id: 'app only', toolKey: 'type_text', args: { app: 'Notepad' }, expected: 'Typing text in Notepad' },
      { id: '49 → 48 + …', toolKey: 'type_text', args: { text }, expected: `Typing text “${text.slice(0, 48)}…”` },
      { id: 'invalid direction + app', toolKey: 'scroll', args: { direction: 'diagonal', app: 'Notepad', scroll_y: -60 }, expected: 'Scrolling in Notepad' },
      { id: 'invalid direction', toolKey: 'scroll', args: { direction: 'diagonal' }, expected: 'Scrolling' },
      { id: 'direction trim + lowercase', toolKey: 'scroll', args: { direction: ' UP ' }, expected: 'Scrolling up' },
      { id: 'zh-CN detail+app', toolKey: 'type_text', locale: 'zh-CN', args: { text: '示例', app: '记事本' }, expected: '正在 记事本 中输入文本“示例”' },
    ]
    return report(cases.map(({ id, expected, ...input }) => {
      const actual = formatComputerActivity({ ...input, state: 'active' })
      return { id, expected, actual, ok: actual === expected }
    }))
  })

  await check('A-15', async () => {
    const unavailable = row('factory-unavailable-light')
    await until(() => unavailable.querySelector('img')?.naturalWidth, Boolean, 'missing factory fallback image')
    const pictures = [...document.querySelectorAll('img')]
    await Promise.all(pictures.map(image => image.decode()))
    const images = pictures.map(image => ({ id: image.closest<HTMLElement>('[data-fixture]')?.dataset.fixture,
      inDetails: Boolean(image.closest('.cxu-activity-body .cxu-image-body')),
      inline: image.src === samplePng, size: [image.naturalWidth, image.naturalHeight] }))
    const sections = ['light', 'dark'].map(theme => [...row(`completed-expanded-${theme}`).querySelectorAll('.cxu-io-text')].map(node => node.textContent))
    const gallery = element(row('factory-slot-light'), '.cxu-image-body .cxu-qa-factory-gallery')
    const slots = fixtureTelemetry.factorySlotCalls
    const slotOk = slots.length > 0 && slots.every(({ name, align, images, loadImage }) => {
      const image = images[0] as { attachment: unknown; label?: string } | undefined
      return name === 'conversation.images.content' && align === 'start' && images.length === 1
        && image?.attachment === sampleAttachment && image.label === 'Attachment sample note' && typeof loadImage === 'function'
    })
    const id = 'completed-expanded-light', node = row(id)
    const thumb = element(node, '.cxu-detail-image-button'), thumbSelector = `${fixture(id)} .cxu-detail-image-button`
    let trusted = false
    thumb.addEventListener('click', event => { trusted = event.isTrusted }, { once: true })
    await interact('click', thumbSelector)
    const zoomed = thumb.getAttribute('aria-pressed') === 'true' && thumb.getAttribute('aria-label') === 'Shrink screenshot'
    await interact('click', thumbSelector)
    const reset = thumb.getAttribute('aria-pressed') === 'false' && thumb.getAttribute('aria-label') === 'Enlarge screenshot'
    const noPreview = !document.querySelector('[data-cxu="browser-card"], .cxu-browser-preview, .cxu-computer-preview')
    const fallbackCalls = fixtureTelemetry.factoryFallbackCalls
    const expected = ['completed-expanded-light', 'completed-expanded-dark', 'factory-unavailable-light']
    return { ok: images.length === expected.length && expected.every(id => images.some(v => v.id === id && v.inDetails
      && v.inline && v.size[0] === 192 && v.size[1] === 96)) && sections.every(v => v[0]?.includes('"action": "click"') && v[1] === 'Click completed.')
      && slotOk && fallbackCalls > 0 && gallery.dataset.count === '1' && !row('factory-slot-light').querySelector('img') && trusted && zoomed && reset && noPreview,
      detail: { images, sections, slotCalls: slots.length, slotOk, fallbackCalls, trusted, zoomed, reset, noPreview } }
  })

  await check('A-16', async () => {
    const failed = ['failed-light', 'failed-dark', 'failed-host-tokens-light', 'failed-host-tokens-dark', 'semantic-title-failed-light', 'semantic-title-failed-zh'].map(id => {
      const node = row(id), summary = within(node, 'summary'), title = within(node, 'title')
      const text = summary.textContent
      const expected = id === 'semantic-title-failed-light' ? 'Review release notes (failed)'
        : id === 'semantic-title-failed-zh' ? '整理发布说明（失败）' : 'Failed to click in Notepad'
      const color = css(summary).color
      return { id, text, color, ok: text === expected && color === tokenColor(node, '--cxu-error')
        && css(title).color !== color && !/Clicked|已点击|Set to|已设为/.test(text ?? '') }
    })
    const titles = ['readable-app-light', 'semantic-title-light'].map(id => within(row(id), 'summary').textContent)
    const copy = formatComputerActivity({ toolKey: 'set_value', state: 'failed', locale: 'zh', args: { value: '示例' } })
    const id = 'factory-slot-light', selector = `${fixture(id)} .cxu-inspect-button`, button = element(row(id), '.cxu-inspect-button')
    await park()
    await until(() => css(button).opacity, value => value === '0', 'inspect hidden at rest')
    await interact('hover', selector)
    const hovered = await until(() => css(button).opacity, value => value === '1', 'inspect on hover')
    let trusted = false
    button.addEventListener('click', event => { trusted = event.isTrusted }, { once: true })
    const prior = fixtureTelemetry.inspectCalls.get(id) ?? 0
    await interact('click', selector)
    const calls = (fixtureTelemetry.inspectCalls.get(id) ?? 0) - prior
    await park()
    await interact('tab-to', selector)
    const focused = button.matches(':focus-visible') && await until(() => css(button).opacity, value => value === '1', 'inspect on focus') === '1'
    await interact('blur')
    return { ok: failed.every(v => v.ok) && titles[0] === 'Clicked in Paint' && titles[1] === 'Review release notes' && copy === '设置“示例”失败'
      && hovered === '1' && trusted && calls === 1 && focused && button.textContent === 'Inspect' && row(id).dataset.expanded === 'true',
      detail: { failed, titles, copy, inspect: { hovered, trusted, calls, focused } } }
  })

  return { passed: results.filter(result => result.ok).length, total: results.length, results }
}

import { formatComputerActivity } from '../../client/src/computer/activity-map'

const rowSelector = '[data-cxu="activity-row"]'
const fixture = (id: string) => `[data-fixture="${id}"]`
const part = (name: string) => `.cxu-activity-${name}`
const element = (parent: ParentNode, selector: string) => {
  const found = parent.querySelector<HTMLElement>(selector)
  if (!found) throw new Error(`Missing ${selector}`)
  return found
}
const row = (id: string) => element(document, `${fixture(id)} ${rowSelector}`)
const within = (row: ParentNode, name: string) => element(row, part(name))
const style = (node: Element, pseudo?: string) => getComputedStyle(node, pseudo)
const rect = (node: Element) => node.getBoundingClientRect()
const near = (x: number, y: number, delta = 1) => Math.abs(x - y) <= delta
const px = (value: string, expected: number, delta = 1) => value.endsWith('px') && near(parseFloat(value), expected, delta)
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
const rotation = (transform: string) => {
  const matrix = new DOMMatrixReadOnly(transform === 'none' ? undefined : transform)
  return Math.atan2(matrix.b, matrix.a) * 180 / Math.PI
}
const pixels = ['Top', 'Right', 'Bottom', 'Left'] as const
const color = (value: string) => {
  const channels = value.match(/[\d.]+/g)?.map(Number) ?? []
  if (value.startsWith('color(srgb ')) return [...channels.slice(0, 3).map(ch => ch * 255), channels[3] ?? 1]
  if (/^rgba?\(/.test(value)) return [...channels.slice(0, 3), channels[3] ?? 1]
  return []
}
const sameColor = (value: string, rgba: number[]) => {
  const actual = color(value)
  return actual.length === 4 && actual.every((ch, i) => near(ch, rgba[i], 0.01))
}
const animations = (node: Element) => document.getAnimations().filter(animation => {
  const target = (animation.effect as KeyframeEffect | null)?.target
  return target instanceof Element && node.contains(target)
})
const running = (node: Element) => animations(node).filter(animation => animation.playState === 'running')
const name = (animation: Animation) => animation instanceof CSSAnimation ? animation.animationName : animation.constructor.name
const report = <T>(checks: T[], predicate: (check: T) => boolean) => ({ ok: checks.every(predicate), detail: checks })

function reveal(node: HTMLElement) {
  const css = style(node)
  return {
    height: rect(node).height, opacity: css.opacity, overflow: css.overflow, inert: node.inert,
    duration: css.transitionDuration, easing: css.transitionTimingFunction,
  }
}

function chevron(node: HTMLElement) {
  const css = style(node)
  const box = rect(node)
  return { width: box.width, height: box.height, opacity: css.opacity, angle: rotation(css.transform), duration: css.transitionDuration }
}

const hostColors = {
  // D22: the last entry is --cxu-accent, which stays the plugin blue in host appearance
  // instead of following the (grey) --dsw-alias-border-selected.
  light: [[23, 56, 80, 1], [74, 100, 116, 1], [97, 125, 144, 1], [239, 246, 252, 1], [231, 241, 249, 1],
    [245, 250, 253, 1], [221, 234, 245, 1], [23, 56, 80, 0.2], [0, 0, 0, 0.2], [2, 133, 255, 1]],
  dark: [[205, 232, 251, 1], [171, 195, 214, 1], [136, 165, 189, 1], [24, 38, 48, 1], [30, 45, 57, 1],
    [38, 55, 67, 1], [43, 60, 73, 1], [205, 232, 251, 0.2], [0, 0, 0, 0.2], [2, 133, 255, 1]],
}
const hostTokens = ['text', 'text-secondary', 'text-tertiary', 'surface', 'surface-secondary', 'surface-elevated',
  'surface-elevated-secondary', 'border', 'handoff-mask', 'accent']

export async function runActivityAssertions(
  interact: (kind: string, selector?: string) => Promise<void>,
  mountMotionProbe: (show: boolean) => void,
) {
  const results: { id: string; ok: boolean; detail: unknown }[] = []
  async function check(id: string, test: () => { ok: boolean; detail: unknown } | Promise<{ ok: boolean; detail: unknown }>) {
    try {
      results.push({ id, ...await test() })
    } catch (error) {
      results.push({ id, ok: false, detail: String(error) })
    }
  }
  const allRows = [...document.querySelectorAll<HTMLElement>(`#fixtures ${rowSelector}`)]
  const rows = allRows.filter(node => node.getBoundingClientRect().width > 0)
  const terminal = rows.filter(node => node.dataset.state !== 'active')
  const idOf = (node: HTMLElement) => node.closest<HTMLElement>('[data-fixture]')!.dataset.fixture!
  const toggleId = 'interactive-toggle'
  const toggleRow = row(toggleId)
  const toggleSelector = `${fixture(toggleId)} ${part('hit')}`
  const toggleHit = within(toggleRow, 'hit')
  const toggleReveal = within(toggleRow, 'reveal')
  const park = () => interact('hover', '[data-park]')
  await park()

  await check('A-01', () => {
    const headerRules = [...document.styleSheets].flatMap(sheet => [...sheet.cssRules])
      .filter(rule => rule instanceof CSSStyleRule && rule.selectorText.includes(part('header')) && rule.style.display) as CSSStyleRule[]
    const measured = report(rows.map(node => {
      const header = within(node, 'header')
      const css = style(header)
      const { width, height } = rect(header)
      return { fixture: idOf(node), width, height, container: rect(node).width,
        authoredDisplay: headerRules.filter(rule => header.matches(rule.selectorText)).map(rule => rule.style.display),
        display: css.display, alignSelf: css.alignSelf, parentDisplay: style(header.parentElement!).display,
        parentDirection: style(header.parentElement!).flexDirection, padding: css.padding, maxWidth: css.maxWidth,
        background: css.backgroundColor, border: css.borderWidth, rowBackground: style(node).backgroundColor,
        rowBorder: style(node).borderWidth }
    }), v => v.authoredDisplay.includes('inline-flex') && v.display === 'flex' && v.parentDisplay === 'flex'
      && v.parentDirection === 'column' && v.alignSelf === 'flex-start' && v.padding === '0px' && v.maxWidth === '100%'
      && near(v.height, 24) && sameColor(v.background, [0, 0, 0, 0]) && v.border === '0px'
      && v.container === 480 && v.width < v.container && sameColor(v.rowBackground, [0, 0, 0, 0]) && v.rowBorder === '0px')
    return { ok: measured.ok, detail: { cssRule: 'CSS Flexbox §4 blockifies a flex item’s authored inline-flex to computed flex.', rows: measured.detail } }
  })

  await check('A-02', () => report(rows.map(node => {
    const css = style(within(node, 'content'))
    const icon = rect(within(node, 'icon'))
    const summary = rect(within(node, 'summary'))
    return { fixture: idOf(node), cssGap: css.columnGap, visualGap: summary.left - icon.right,
      minWidth: css.minWidth, align: css.alignItems }
  }), v => v.cssGap === '8px' && v.visualGap === 8 && v.minWidth === '0px' && v.align === 'center'))

  await check('A-03', () => report(rows.map(node => {
    const icon = within(node, 'icon')
    const { width, height } = rect(icon)
    return { fixture: idOf(node), width, height, mode: icon.dataset.iconMode,
      expected: node.dataset.state === 'active' && node.dataset.motion !== 'reduced' ? 'alternate' : 'static' }
  }), v => near(v.width, 16) && near(v.height, 16) && v.mode === v.expected))

  await check('A-04', async () => {
    const defaults = rows.filter(node => node.dataset.appearance === 'codex' && node.dataset.state !== 'failed').map(node => {
      const css = style(within(node, 'summary'))
      return { fixture: idOf(node), size: css.fontSize, rgba: color(css.color), ok: px(css.fontSize, 16) && sameColor(css.color, [143, 143, 143, 0.9]) }
    })
    const hovered = []
    const host = []
    for (const theme of ['light', 'dark'] as const) {
      for (const id of [`completed-collapsed-${theme}`, `host-${theme}`]) {
        const node = row(id)
        const header = within(node, 'header')
        const summary = within(node, 'summary')
        await park()
        const before = style(summary).color
        await interact('hover', `${fixture(id)} ${part('hit')}`)
        const after = style(summary).color
        const expected = id.startsWith('host') ? hostColors[theme][0] : theme === 'light' ? [40, 40, 40, 1] : [220, 220, 220, 1]
        hovered.push({ fixture: id, rgba: color(after), expected, hover: header.matches(':hover'),
          ok: sameColor(after, expected) && header.matches(':hover') })
        if (id.startsWith('host')) {
          const sample = document.createElement('span')
          sample.hidden = true
          node.append(sample)
          const mapped = hostTokens.map((token, i) => {
            sample.style.color = `var(--cxu-${token})`
            const actual = style(sample).color
            return { token, rgba: color(actual), ok: sameColor(actual, hostColors[theme][i]) }
          })
          sample.remove()
          const reference = rect(within(row(`completed-collapsed-${theme}`), 'header'))
          const geometry = rect(header)
          const base = [...hostColors[theme][2].slice(0, 3), 0.9]
          host.push({ theme, mapped, defaultRgba: color(before), geometry: [geometry.width, geometry.height],
            reference: [reference.width, reference.height], ok: mapped.every(v => v.ok) && sameColor(before, base)
              && near(geometry.width, reference.width) && near(geometry.height, reference.height) })
        }
      }
    }
    await park()
    await delay(180)
    return { ok: [...defaults, ...hovered, ...host].every(v => v.ok), detail: { defaults, hovered, host } }
  })

  await check('A-05', () => report(rows.filter(node => node.dataset.expanded === 'false' && node.querySelector(part('chevron')))
    .map(node => ({ fixture: idOf(node), ...chevron(within(node, 'chevron')) })),
  v => near(v.width, 14) && near(v.height, 14) && v.opacity === '0' && v.angle === 0))

  let focusTrusted = false
  await check('A-06', async () => {
    toggleHit.addEventListener('focus', event => { focusTrusted = event.isTrusted }, { once: true })
    await interact('tab-to', toggleSelector)
    await delay(170)
    const focused = { ...chevron(within(toggleRow, 'chevron')), trusted: focusTrusted,
      focusVisible: toggleHit.matches(':focus-visible'), expanded: toggleHit.getAttribute('aria-expanded') }
    const expanded = rows.filter(node => node.dataset.expanded === 'true')
      .map(node => ({ fixture: idOf(node), ...chevron(within(node, 'chevron')) }))
    return { ok: focused.opacity === '1' && focused.trusted && focused.focusVisible && focused.expanded === 'false'
      && expanded.every(v => v.opacity === '1' && near(v.angle, 90, 0.1) && v.duration.split(', ').includes('0.3s')),
    detail: { focused, expanded } }
  })

  await check('A-07', async () => {
    const hits = rows.filter(node => node.querySelector(part('hit'))).map(node => {
      const hit = within(node, 'hit')
      const header = rect(within(node, 'header'))
      const box = rect(hit)
      const css = style(hit)
      return { fixture: idOf(node), inset: pixels.map(side => css[side.toLowerCase() as 'top']),
        boundsDiff: [box.x - header.x, box.y - header.y, box.width - header.width, box.height - header.height],
        radius: css.borderTopLeftRadius, ariaExpanded: hit.getAttribute('aria-expanded'), expanded: node.dataset.expanded,
        ownsLabel: document.getElementById(hit.getAttribute('aria-labelledby') ?? '') === within(node, 'summary') }
    })
    const focus = { visible: toggleHit.matches(':focus-visible'), shadow: style(toggleHit).boxShadow }
    const accessory = element(row('with-accessory'), '.fixture-accessory')
    let trusted = false
    accessory.addEventListener('click', event => { trusted = event.isTrusted }, { once: true })
    await interact('click', `${fixture('with-accessory')} .fixture-accessory`)
    const accessoryResult = { clicks: accessory.dataset.clicks, trusted, expanded: row('with-accessory').dataset.expanded }
    const noDetails = !row('no-details').querySelector(`${part('hit')}, ${part('chevron')}`)
    return { ok: hits.every(v => v.inset.every(n => n === '0px') && v.boundsDiff.every(n => near(n, 0)) && px(v.radius, 8)
      && v.ariaExpanded === v.expanded && v.ownsLabel) && focus.visible && /\b0px 0px 0px 2px\b.*\binset\b/.test(focus.shadow)
      && accessoryResult.clicks === '1' && trusted && accessoryResult.expanded === 'false' && noDetails,
    detail: { hits, focus, accessory: accessoryResult, noDetails } }
  })

  await check('A-08', () => report(rows.filter(node => node.dataset.expanded === 'false' && node.querySelector(part('reveal')))
    .map(node => ({ fixture: idOf(node), ...reveal(within(node, 'reveal')) })),
  v => near(v.height, 0) && v.opacity === '0' && v.overflow === 'hidden' && v.inert))

  await check('A-09', async () => {
    const before = reveal(toggleReveal)
    const samples: ReturnType<typeof reveal>[] = []
    const details = within(toggleRow, 'details')
    let trusted = false
    let animationFrame = 0
    function sample() {
      if (toggleRow.dataset.expanded === 'true') samples.push(reveal(toggleReveal))
      animationFrame = requestAnimationFrame(sample)
    }
    toggleHit.addEventListener('click', event => { trusted = event.isTrusted }, { once: true })
    sample()
    try {
      await interact('click', toggleSelector)
      await delay(410)
    } finally {
      cancelAnimationFrame(animationFrame)
    }
    const detailsHeight = rect(details).height
    const middle = samples.find(v => v.height > 0 && v.height < detailsHeight && v.overflow === 'hidden'
      && Number(v.opacity) > 0 && Number(v.opacity) < 1)
    const after = reveal(toggleReveal)
    const open = toggleRow.dataset.expanded === 'true' && toggleHit.getAttribute('aria-expanded') === 'true'
    const expectedEasing = 'cubic-bezier(0.19, 1, 0.22, 1)'
    await interact('click', toggleSelector)
    await delay(350)
    const closed = reveal(toggleReveal)
    return { ok: trusted && Boolean(middle) && near(before.height, 0) && open && near(after.height, detailsHeight)
      && after.opacity === '1' && after.overflow === 'visible' && !after.inert && after.duration.split(', ').includes('0.3s')
      && after.easing.includes(expectedEasing) && near(closed.height, 0) && closed.inert && closed.overflow === 'hidden'
      && toggleHit.getAttribute('aria-expanded') === 'false', detail: { trusted, before, middle, after, detailsHeight, closed } }
  })

  await check('A-10', () => report(rows.filter(node => node.dataset.expanded === 'true').map(node => {
    const details = within(node, 'details')
    const css = style(details)
    const boxes = [...details.children].map(rect)
    const pseudo = style(details, '::before')
    return { fixture: idOf(node), paddingTop: css.paddingTop, paddingStart: css.paddingInlineStart, gap: css.rowGap,
      gaps: boxes.slice(1).map((box, i) => box.top - boxes[i].bottom), border: css.borderInlineStartWidth,
      before: pseudo.content }
  }), v => px(v.paddingTop, 12) && px(v.paddingStart, 24) && px(v.gap, 12) && v.gaps.every(n => near(n, 12))
    && v.border === '0px' && ['none', 'normal'].includes(v.before)))

  await check('A-11', async () => {
    await interact('hover', '[data-park]')
    const timestamps: { elapsed: number; mask: boolean }[] = []
    const scheduled: number[] = []
    const realTimeout = window.setTimeout
    let tracking = true
    // Observe exact requested delays while Chrome still schedules and renders the real animations.
    window.setTimeout = (handler, ms, ...args) => {
      if (!tracking || typeof handler !== 'function') return realTimeout(handler, ms, ...args)
      scheduled.push(ms ?? 0)
      return realTimeout(() => {
        tracking = true
        try { handler(...args) } finally { tracking = false }
      }, ms)
    }
    const start = performance.now()
    try {
      mountMotionProbe(true)
    } catch (error) {
      window.setTimeout = realTimeout
      throw error
    } finally {
      tracking = false
    }
    const [normal, hidden, reduced] = [...document.querySelectorAll<HTMLElement>(`#motion-probe ${rowSelector}`)]
    const summary = within(normal, 'summary')
    const getMask = () => summary.querySelector<HTMLElement>('.cxu-shimmer-mask')
    const watch = new MutationObserver(() => timestamps.push({ elapsed: performance.now() - start, mask: Boolean(getMask()) }))
    watch.observe(summary, { childList: true, subtree: true })
    function sample() {
      const mask = getMask()
      const named = running(summary).map(name)
      return { at: performance.now() - start, mask: Boolean(mask), named,
        tracks: mask ? [mask, element(mask, '.cxu-shimmer-highlight')].map(node => {
          const css = style(node)
          return { name: css.animationName, duration: css.animationDuration, easing: css.animationTimingFunction,
            count: css.animationIterationCount }
        }) : [] }
    }
    function suppression(node: HTMLElement) {
      return { motion: node.dataset.motion, width: rect(node).width,
        mask: Boolean(node.querySelector('.cxu-shimmer-mask')), running: running(node).map(name) }
    }
    try {
      await delay(440)
      const early = sample()
      await delay(350)
      const first = sample()
      const hiddenResult = suppression(hidden)
      const propResult = suppression(reduced)
      const hiddenFixture = suppression(row('active-hidden'))
      await delay(950)
      const between = sample()
      await delay(3020)
      const second = sample()
      const [on, off, next] = timestamps
      const initialDelay = scheduled[0]
      const repeatingDelays = scheduled.filter(ms => ms !== initialDelay)
      const exactDelays = initialDelay === 600 && repeatingDelays.join(',') === '1000,4000,1000,4000'
      await interact('motion-reduce')
      await delay(820)
      const media = { matches: matchMedia('(prefers-reduced-motion: reduce)').matches, ...suppression(normal) }
      const suppressed = [hiddenResult, hiddenFixture, propResult, media].every(v => !v.mask && v.running.length === 0)
      const sweeps = (v: ReturnType<typeof sample>) => v.mask && v.named.includes('cxu-shimmer-sweep')
        && v.named.includes('cxu-shimmer-text') && v.tracks.every(track => track.duration === '1s'
          && /^steps\(48(?:, (?:end|jump-end))?\)$/.test(track.easing) && track.count === '1')
      return { ok: exactDelays && early.at < 500 && !early.mask && sweeps(first) && !between.mask && between.named.length === 0
        && sweeps(second) && on?.mask && on.elapsed >= 600 && on.elapsed <= first.at && off?.mask === false && next?.mask
        && hiddenResult.width === 0 && hiddenFixture.width === 0 && propResult.motion === 'reduced'
        && media.matches && media.motion === 'reduced' && suppressed,
      detail: { scheduled, early, first, between, second, timestamps, hidden: hiddenResult, hiddenFixture, prop: propResult, media } }
    } finally {
      window.setTimeout = realTimeout
      watch.disconnect()
      mountMotionProbe(false)
      await interact('motion-reset')
    }
  })

  await check('A-12', async () => {
    const active = row('active-light-en')
    const viewport = element(active, '.cxu-sprite-viewport')
    const strip = element(viewport, '.cxu-sprite-strip')
    const frame = rect(viewport)
    const sheet = rect(strip)
    const css = style(strip)
    const animation = running(strip).find(value => name(value) === 'cxu-computer-hold')
    const timing = animation?.effect?.getTiming()
    const keyframes = [...document.styleSheets].flatMap(sheet => [...sheet.cssRules])
      .find(rule => rule instanceof CSSKeyframesRule && rule.name === 'cxu-computer-hold') as CSSKeyframesRule | undefined
    const actual = [...(keyframes?.cssRules ?? [])].map(rule => ({
      progress: parseFloat(rule.keyText), transform: rule.style.transform.match(/-?[\d.]+/g)?.map(Number) ?? [],
      easing: rule.style.animationTimingFunction,
    }))
    const expected = [
      [0, 0, 0, 43], [23.8889, -47.7778, 0, 0], [26.6667, -53.3333, 0, 40], [48.8889, -97.7778, 0, 0],
      [50, 0, -50, 0], [52.7778, -5.55556, -50, 77], [95.5556, -91.1111, -50, 0], [100, 0, 0, 0],
    ]
    const track = { name: css.animationName, duration: css.animationDuration, easing: css.animationTimingFunction,
      count: css.animationIterationCount, actualDuration: timing?.duration, rowDuration: css.getPropertyValue('--cxu-sprite-row-duration').trim(),
      rowSwitch: Number(timing?.duration) * (actual[4]?.progress / 100), overflow: style(viewport).overflow }
    const sprite = new Image()
    const mask = /^url\("(data:image\/png;[^\"]+)"\)$/.exec(css.maskImage)
    if (mask) {
      sprite.src = mask[1]
      await sprite.decode()
    }
    const density = sprite.naturalWidth / sheet.width
    return { ok: frame.width === 16 && frame.height === 16 && sheet.width === 1440 && sheet.height === 32
      && Number.isInteger(density) && density >= 1 && sprite.naturalHeight / sheet.height === density
      && track.overflow === 'hidden' && track.name === 'cxu-computer-hold' && track.duration === '3s'
      && track.count === 'infinite' && /^(step-end|steps\(1\))$/.test(track.easing) && track.actualDuration === 3000
      && track.rowDuration === '1.5s' && track.rowSwitch === 1500 && actual.length === expected.length
      && actual.every((v, i) => {
        const [progress, x, y, steps] = expected[i]
        return v.progress === progress && v.transform[0] === x && (v.transform[1] ?? 0) === y
          && (steps ? new RegExp(`^steps\\(${steps}(?:, (?:end|jump-end))?\\)$`).test(v.easing) : ['','step-end','steps(1)'].includes(v.easing))
      }), detail: { viewport: [frame.width, frame.height], strip: [sheet.width, sheet.height],
      image: [sprite.naturalWidth, sprite.naturalHeight], track, keyframes: actual } }
  })

  await check('A-13', async () => {
    await interact('blur')
    await park()
    await delay(180)
    return report(terminal.map(node => ({ fixture: idOf(node), animations: animations(node).map(name),
      shimmer: Boolean(node.querySelector('.cxu-shimmer-mask, .cxu-shimmer-cadenced, .cxu-shimmer-continuous')),
      sprite: Boolean(node.querySelector('.cxu-sprite-strip')), text: within(node, 'summary').textContent,
      error: node.dataset.state !== 'failed' || within(node, 'details').textContent?.includes('The target did not respond.') })),
    v => v.animations.length === 0 && !v.shimmer && !v.sprite && v.error
      && (v.fixture !== 'cancelled-en' || v.text === 'Stopped') && (v.fixture !== 'cancelled-zh' || v.text === '已停止'))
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
    return report(cases.map(({ id, expected, ...input }) => ({ id, expected, actual: formatComputerActivity({ ...input, state: 'active' }) })),
      v => v.actual === v.expected)
  })

  await check('A-15', async () => {
    const pictures = [...document.querySelectorAll('img')]
    await Promise.all(pictures.map(picture => picture.decode()))
    const images = pictures.map(picture => ({ fixture: picture.closest<HTMLElement>('[data-fixture]')?.dataset.fixture,
      inDetails: Boolean(picture.closest(part('details'))), inline: picture.src.startsWith('data:image/png;'),
      size: [picture.naturalWidth, picture.naturalHeight] }))
    const forbidden = [...document.querySelectorAll('main *')].filter(node => {
      if (node.matches('[data-cxu="browser-card"], [data-cxu="computer-card"], [data-cxu="computer-use-card"], [class*="ComputerUseCard"], [class*="cxu-browser-preview"], [class*="cxu-computer-preview"]')) return true
      if (node.closest(part('details'))) return false
      const ratio = style(node).aspectRatio.match(/([\d.]+)\s*\/\s*([\d.]+)/)
      return ratio ? near(Number(ratio[1]) / Number(ratio[2]), 18 / 11, 0.01) : false
    }).map(node => node.outerHTML.slice(0, 150))
    const sections = ['light', 'dark'].map(theme => {
      const details = within(row(`completed-expanded-${theme}`), 'details')
      return { theme, blocks: [...details.querySelectorAll('.cxu-detail-text')].map(node => node.textContent) }
    })
    return { ok: images.length === 2 && images.every(v => v.fixture?.startsWith('completed-expanded-') && v.inDetails
      && v.inline && v.size[0] === 192 && v.size[1] === 96) && forbidden.length === 0
      && sections.every(v => v.blocks[0]?.includes('"action": "click"') && v.blocks[1] === 'Click completed.'),
    detail: { images, forbidden, sections } }
  })

  await check('A-16', () => {
    const failed = ['failed-light', 'failed-dark', 'failed-host-light', 'failed-host-dark', 'semantic-title-failed-light', 'semantic-title-failed-zh'].map(id => {
      const node = row(id), summary = within(node, 'summary'), icon = within(node, 'icon')
      const dark = node.dataset.theme === 'dark', expected = dark ? [249, 112, 102, 1] : [180, 35, 24, 1]
      const text = summary.textContent
      const expectedText = id === 'semantic-title-failed-light' ? 'Review release notes (failed)'
        : id === 'semantic-title-failed-zh' ? '整理发布说明（失败）' : 'Failed to click in Notepad'
      return { id, text, summary: color(style(summary).color), icon: color(style(icon).color),
        ok: text === expectedText && sameColor(style(summary).color, expected) && sameColor(style(icon).color, expected)
          && !/Clicked|已点击|Set to|已设为/.test(text ?? '') }
    })
    const titles = ['readable-app-light', 'semantic-title-light'].map(id => ({ id, text: within(row(id), 'summary').textContent }))
    const copy = formatComputerActivity({ toolKey: 'set_value', state: 'failed', locale: 'zh', args: { value: '示例' } })
    return { ok: failed.every(item => item.ok) && titles[0].text === 'Clicked in Paint' && titles[1].text === 'Review release notes' && copy === '设置“示例”失败',
      detail: { failed, titles, copy } }
  })

  return { passed: results.filter(result => result.ok).length, total: results.length, results }
}

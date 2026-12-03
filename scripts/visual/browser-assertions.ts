import { AgentCursorMotion, CURSOR_SPRINGS, CURSOR_STEP, cursorMovement } from '../../client/src/primitives/AgentCursor'
import { browserMatrix, firstFrame, nextFrame, mountBrowserProbes } from './browser-fixtures'

const CARD = '[data-cxu="browser-card"]'
const part = (name: string) => `.cxu-browser-${name}`
const $ = (parent: ParentNode, selector: string) => {
  const node = parent.querySelector<HTMLElement>(selector)
  if (!node) throw new Error(`Missing ${selector}`)
  return node
}
const within = (node: ParentNode, partName: string) => $(node, part(partName))
const css = (el: Element) => getComputedStyle(el)
const rect = (el: Element) => el.getBoundingClientRect()
const size = (el: Element) => [rect(el).width, rect(el).height]
const steps48 = (value: string) => /^steps\(48(?:, (?:end|jump-end))?\)$/.test(value)
const ends = (value: string) => value.split(',').every(time => Number.parseFloat(time) === 0)
const near = (actual: number, expected: number, tolerance = 1) => Math.abs(actual - expected) <= tolerance
const equal = (actual: unknown, expected: unknown) => JSON.stringify(actual) === JSON.stringify(expected)
const measure = (object: Record<string, unknown>, key: string, actual: unknown, expected: unknown, ok = equal(actual, expected)) => {
  if (!ok) object[key] = { actual, expected }
}
const pixels = (object: Record<string, unknown>, key: string, actual: string | number, expected: number, tolerance = 1) =>
  measure(object, key, actual, expected, (typeof actual === 'number' || actual.endsWith('px')) && near(Number.parseFloat(String(actual)), expected, tolerance))
const geometry = (object: Record<string, unknown>, key: string, el: Element, width: number, height: number) =>
  measure(object, key, size(el), [width, height], size(el).every((n, i) => near(n, [width, height][i])))

// Parse computed srgb directly to avoid premultiplication/rounding of low-alpha pixels by Canvas.
function rgba(value: string) {
  const match = /^(rgba?|color\(srgb)[ (]([\d.,/\s+-]+)\)$/.exec(value)
  if (!match) return []
  const values = match[2].trim().split(/[,/\s]+/).map(Number)
  return [...values.slice(0, 3).map(n => match[1].startsWith('color') ? n * 255 : n), values[3] ?? 1]
}
function color(object: Record<string, unknown>, key: string, value: string, expected: number[]) {
  const actual = rgba(value)
  measure(object, key, { css: value, rgba: actual }, expected, actual.length === 4 && actual.every((n, i) => near(n, expected[i], i === 3 ? .01 : 2)))
}
const gray = (n: number, a = 1) => [n, n, n, a]
const secondary = (dark: boolean) => gray(dark ? 175 : 93)
const text = (el: Element) => el.textContent?.trim()
const altFrame = (node: ParentNode) => node.querySelector<HTMLImageElement>('img.cxu-browser-frame:not([aria-hidden="true"])')
const viewport = (node: ParentNode) => within(node, 'preview')
const nextPaint = () => new Promise(requestAnimationFrame)
async function until<T>(get: () => T, label: string, ms = 3000) {
  const deadline = performance.now() + ms
  do {
    const value = get()
    if (value) return value
    await nextPaint()
  } while (performance.now() < deadline)
  throw new Error(`Timed out: ${label}`)
}
const decoded = (parent: ParentNode, src?: string) => until(() => {
  const frame = altFrame(parent)
  return frame?.naturalWidth && (!src || frame.src === src) ? frame : undefined
}, 'decoded frame')
const fixture = (id: string, state: string) => $(document, `[data-browser-fixture="${id}-${state}"] ${CARD}`)
const output = (errors: Record<string, unknown>, detail?: unknown) => ({ ok: !Object.keys(errors).length, detail: Object.keys(errors).length ? { errors, samples: detail } : detail })
function matrixCheck(state: 'active' | 'completed', verify: (card: HTMLElement, dark: boolean, zh: boolean, reduced: boolean, errors: Record<string, unknown>) => void) {
  const errors: Record<string, unknown> = {}
  for (const { theme, locale, reducedMotion, id } of browserMatrix) {
    const failures: Record<string, unknown> = {}
    verify(fixture(id, state), theme === 'dark', locale === 'zh-CN', reducedMotion, failures)
    if (Object.keys(failures).length) errors[id] = failures
  }
  return output(errors, { state, cells: browserMatrix.length })
}
const sizes = (node: ParentNode) => ['icon-slot', 'preview-space', 'preview-sizer', 'preview'].map(name => css(within(node, name)).transitionDuration)
const thumbnail = (errors: Record<string, unknown>, node: HTMLElement) => {
  const view = viewport(node)
  geometry(errors, 'thumbnail', view, 54, 36)
  const img = altFrame(node)
  measure(errors, 'objectFit', img && css(img).objectFit, 'cover')
  if (img) geometry(errors, 'image fills thumbnail interior', img, view.clientWidth, view.clientHeight)
}
const zeroInsets = (el: Element) => [css(el).top, css(el).right, css(el).bottom, css(el).left]
const authored = (el: Element, matches: (style: CSSStyleDeclaration) => boolean) =>
  [...document.styleSheets].flatMap(sheet => [...sheet.cssRules]).some(rule =>
    rule instanceof CSSStyleRule && el.matches(rule.selectorText) && matches(rule.style))
function hairline(errors: Record<string, unknown>, name: string, node: Element) {
  measure(errors, `${name} authored 0.5px`, authored(node, style => /(?:^|;)\s*border:\s*0?\.5px\b/.test(style.cssText)), true)
  const snapped = Math.max(1, Math.floor(0.5 * devicePixelRatio)) / devicePixelRatio
  pixels(errors, `${name} DPR-adjusted`, css(node).borderTopWidth, snapped, .01)
}
const easingOut = (value: string) => ['ease-out', 'cubic-bezier(0, 0, 0.2, 1)'].includes(value)
const themes = ['light', 'dark'] as const
const horizontalBorder = (node: Element) => parseFloat(css(node).borderLeftWidth) + parseFloat(css(node).borderRightWidth)
const previewWidth = (node: Element, outer: number) => outer - horizontalBorder(node) - 24

export async function runBrowserAssertions(show: ReturnType<typeof mountBrowserProbes>, interact: (kind: string, selector?: string) => Promise<void>) {
  const results: { id: string; ok: boolean; detail: unknown }[] = []
  const regressions: typeof results = []
  async function check(id: string, verify: () => ReturnType<typeof output> | Promise<ReturnType<typeof output>>) {
    const items = id.startsWith('B-') ? results : regressions
    try { items.push({ id, ...await verify() }) } catch (error) { items.push({ id, ok: false, detail: String(error) }) }
    finally { show(null) }
  }
  const probe = (...args: Parameters<typeof show>) => $(show(...args), CARD)
  await Promise.all(browserMatrix.map(({ id }) => decoded(fixture(id, 'completed'), firstFrame)))
  await Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations === 1).map(a => a.finished.catch(() => {})))

  await check('B-01', () => {
    const fallback = matrixCheck('active', (node, dark, _zh, _reduced, errors) => {
      pixels(errors, 'shell width', rect(node).width, 360)
      pixels(errors, 'shell radius', css(node).borderRadius, 12, .01)
      hairline(errors, 'shell border', node)
      color(errors, 'surface', css(node).backgroundColor, gray(dark ? 42 : 255))
      color(errors, 'border color', css(node).borderTopColor, gray(dark ? 255 : 13, dark ? .12 : .1))
      measure(errors, 'box shadow', css(node).boxShadow, 'none')
      measure(errors, 'single appearance', node.closest('[data-appearance]'), null)
    })
    const host: Record<string, unknown> = {}
    for (const theme of themes) {
      const errors = {}, dark = theme === 'dark'
      const node = probe({ theme, reducedMotion: true }, { hostTheme: theme })
      color(errors, 'host card fill', css(node).backgroundColor, dark ? [38, 55, 67, 1] : [245, 250, 253, 1])
      color(errors, 'host border', css(node).borderTopColor, dark ? [205, 232, 251, .2] : [23, 56, 80, .2])
      color(errors, 'host preview surface', css(viewport(node)).backgroundColor, dark ? [24, 38, 48, 1] : [239, 246, 252, 1])
      color(errors, 'host title', css(within(node, 'title')).color, dark ? [205, 232, 251, 1] : [23, 56, 80, 1])
      color(errors, 'host subtitle', css(within(node, 'subtitle')).color, dark ? [171, 195, 214, 1] : [74, 100, 116, 1])
      const summary = probe({ state: 'completed', theme, reducedMotion: true }, { hostTheme: theme })
      color(errors, 'host summary fill', css(summary).backgroundColor, dark ? [30, 45, 57, 1] : [231, 241, 249, 1])
      if (Object.keys(errors).length) host[theme] = errors
    }
    return { ok: fallback.ok && !Object.keys(host).length, detail: { fallback: fallback.detail, host } }
  })
  await check('B-02', () => {
    const active = matrixCheck('active', (node, _dark, _zh, _reduced, errors) => {
      pixels(errors, 'header padding', css(within(node, 'header')).padding, 12)
      pixels(errors, 'header gap', css(within(node, 'header')).gap, 12)
      geometry(errors, 'icon slot', within(node, 'icon-slot'), 28, 28)
    })
    const done = matrixCheck('completed', (node, _dark, _zh, _reduced, errors) => {
      pixels(errors, 'summary gap', css(within(node, 'header')).gap, 10)
      geometry(errors, 'thumbnail slot', within(node, 'icon-slot'), 54, 36)
    })
    return { ok: active.ok && done.ok, detail: [active.detail, done.detail] }
  })
  await check('B-03', () => matrixCheck('active', (node, dark, _zh, _reduced, errors) => {
    const title = css(within(node, 'title')), subtitle = css(within(node, 'subtitle'))
    measure(errors, 'title type', [title.fontSize, title.lineHeight, title.fontWeight], ['14px', '20px', '500'])
    measure(errors, 'subtitle type', [subtitle.fontSize, subtitle.lineHeight, subtitle.fontWeight], ['13px', '18px', '400'])
    color(errors, 'title color', title.color, gray(dark ? 220 : 40))
    color(errors, 'subtitle color', subtitle.color, secondary(dark))
  }))
  function defaultPreview(node: HTMLElement, errors: Record<string, unknown>, width: number) {
    const view = viewport(node), sizer = css(within(node, 'preview-sizer'))
    const r = rect(view)
    geometry(errors, 'preview geometry', view, width, width / (18 / 11))
    measure(errors, 'ratio', r.width / r.height, 18 / 11, near(r.width / r.height, 18 / 11, .01))
    measure(errors, 'margins', [sizer.marginInlineStart, sizer.marginInlineEnd, sizer.marginBottom, css(view).insetBlockEnd], Array(4).fill('12px'))
    measure(errors, 'preview radius', css(view).borderRadius, '10px')
    hairline(errors, 'preview border', view)
  }
  await check('B-04', () => {
    const matrix = matrixCheck('active', (node, _dark, _zh, _reduced, errors) => defaultPreview(node, errors, previewWidth(node, 360)))
    const node = probe({}), errors = {}
    const animation = node.getAnimations().find(a => a instanceof CSSAnimation && a.animationName === 'cxu-browser-reveal')
    animation?.pause()
    if (animation) animation.currentTime = 0
    const start = css(node).clipPath
    if (animation) animation.currentTime = 150
    const middle = css(node).clipPath
    measure(errors, 'shell clip-path reveal', [animation?.effect?.getTiming().duration, start, middle], '300ms from an 80% inset',
      animation?.effect?.getTiming().duration === 300 && start.includes('80%') && start.includes('12px') && middle !== start && middle.startsWith('inset('))
    measure(errors, 'outline reveal', getComputedStyle(node, '::after').animationName, 'cxu-browser-reveal-border')
    return { ok: matrix.ok && !Object.keys(errors).length, detail: { matrix: matrix.detail, errors } }
  })
  await check('B-05', async () => {
    const errors = {}, node = probe({ src: firstFrame, reducedMotion: true })
    const img = await decoded(node, firstFrame)
    const width = previewWidth(node, 360), height = width * 180 / 320
    geometry(errors, 'decoded preview', viewport(node), width, height)
    pixels(errors, 'decoded card height', rect(node).height, 62 + 12 + height + horizontalBorder(node))
    measure(errors, 'first frame image', [img.naturalWidth, img.naturalHeight, css(img).objectFit, img.draggable], [320, 180, 'contain', false])
    return output(errors, { preview: size(viewport(node)), card: size(node) })
  })
  await check('B-06', () => {
    const measureActive = (node: HTMLElement, dark: boolean, zh: boolean, reduced: boolean, errors: Record<string, unknown>) => {
      const waiting = within(node, 'preview-placeholder'), shimmer = node.querySelector('.cxu-shimmer-continuous')
      measure(errors, 'state', node.dataset.state, 'active')
      const spinner = css(within(waiting, 'spinner')) // A rotated SVG's bounding box is not its layout size.
      pixels(errors, 'spinner width', spinner.width, 18)
      pixels(errors, 'spinner height', spinner.height, 18)
      measure(errors, 'placeholder type', [css(waiting).padding, css(waiting).fontSize, waiting.getAttribute('role')], ['16px', '11px', 'status'])
      color(errors, 'placeholder color', css(waiting).color, secondary(dark))
      const sr = $(waiting, '.cxu-sr-only')
      measure(errors, 'screen reader only', [text(sr), css(sr).clipPath], [zh ? '正在等待浏览器预览' : 'Waiting for a browser preview', 'inset(50%)'])
      if (!reduced && shimmer) {
        const track = css(shimmer)
        measure(errors, 'active shimmer', [track.animationName, track.animationDuration, steps48(track.animationTimingFunction), track.animationIterationCount], ['cxu-shimmer-background', '2s', true, 'infinite'])
      } else measure(errors, 'shimmer', Boolean(shimmer), !reduced)
    }
    const matrix = matrixCheck('active', measureActive)
    const errors = {}
    measureActive(probe('preparing'), false, false, false, errors)
    return { ok: matrix.ok && !Object.keys(errors).length, detail: { matrix: matrix.detail, preparing: errors } }
  })

  async function crossfade(keepPreviewFrame: boolean, collapsed = false) {
    const patched = HTMLImageElement.prototype.decode
    let release: (() => void) | undefined
    const gate = new Promise<void>(resolve => { release = resolve })
    try {
      HTMLImageElement.prototype.decode = async function () {
        if (this.src === nextFrame) await gate
        return patched.call(this)
      }
      const node = probe({ src: firstFrame, keepPreviewFrame, collapsed })
      const first = await decoded(node, firstFrame)
      function animation(image: HTMLImageElement, time: number) {
        const style = css(image)
        const duration = style.animationDuration, easing = style.animationTimingFunction
        const fade = image.getAnimations().find(a => a instanceof CSSAnimation && a.animationName === 'cxu-browser-fade')
        if (fade) { fade.pause(); fade.currentTime = time }
        return { duration, easing, fade: image.dataset.fade, opacity: Number(css(image).opacity), animation: fade?.effect?.getTiming().duration }
      }
      const firstFade = animation(first, 150)
      probe({ src: nextFrame, keepPreviewFrame, collapsed }, { fresh: false })
      await nextPaint()
      const beforeDecode = altFrame(node) === first && node.querySelectorAll(part('frame')).length === 1
      release?.()
      const second = await decoded(node, nextFrame)
      const nextFade = animation(second, 75)
      const prior = node.querySelector<HTMLImageElement>(`${part('frame')}[aria-hidden="true"]`)
      const afterDecode = prior?.src === firstFrame && prior.alt === '' && second.alt === 'Browser screenshot'
      probe({ src: 'data:image/png;base64,AAAA', keepPreviewFrame, collapsed }, { fresh: false })
      // Observe the real decode rejection, then allow one animation frame for React to commit.
      const bad = new Image()
      bad.src = 'data:image/png;base64,AAAA'
      await patched.call(bad).catch(() => {})
      await nextPaint()
      const retained = altFrame(node) === second && !text(node)?.includes("Couldn't load browser screenshot")
      return { firstFade, nextFade, beforeDecode, afterDecode, retained }
    } finally {
      release?.()
      HTMLImageElement.prototype.decode = patched
    }
  }
  let defaultFade: Awaited<ReturnType<typeof crossfade>> | undefined
  await check('B-07', async () => {
    const errors = {}
    const samples = defaultFade = await crossfade(false)
    for (const [track, label, duration] of [[samples.firstFade, 'first', 300], [samples.nextFade, 'next', 150]] as const) {
      measure(errors, `${label} fade`, track, { duration: `${duration / 1000}s`, easing: 'ease-out', motion: `${duration}ms between 0 and 1` },
        track.animation === duration && track.duration === `${duration / 1000}s` && easingOut(track.easing) && track.fade === label && track.opacity > 0 && track.opacity < 1)
    }
    measure(errors, 'decode retention', [samples.beforeDecode, samples.afterDecode, samples.retained], [true, true, true])
    const node = probe({ src: 'data:image/png;base64,AAAA' })
    await until(() => text(within(node, 'preview-placeholder')) === "Couldn't load browser screenshot", 'no-current decode error')
    measure(errors, 'error must not have a frame/spinner', Boolean(node.querySelector(`${part('frame')}, ${part('spinner')}`)), false)
    return output(errors, samples)
  })

  const callbacks = { action: { onClick() {} }, handoff: { reason: 'authentication' as const } }
  await check('B-08', () => {
    const failures: Record<string, unknown> = {}
    for (const theme of themes) {
      const errors = {}, node = probe({ state: 'handoff', theme, reducedMotion: true, ...callbacks })
      const overlay = within(node, 'handoff-overlay'), inner = within(node, 'handoff-inner')
      measure(errors, 'overlay inset', zeroInsets(overlay), Array(4).fill('0px'))
      measure(errors, 'mask padding', [css(overlay).paddingInlineStart, css(overlay).paddingInlineEnd, css(inner).paddingBottom], ['12px', '12px', '12px'])
      color(errors, 'mask background', css(overlay).backgroundColor, [0, 0, 0, .2])
      if (Object.keys(errors).length) failures[theme] = errors
    }
    return output(failures)
  })
  await check('B-09', () => {
    const failures: Record<string, unknown> = {}
    for (const theme of themes) {
      const errors = {}, node = probe({ state: 'handoff', theme, reducedMotion: true, ...callbacks })
      const button = within(node, 'handoff-cta'), style = css(button)
      pixels(errors, 'minimum height', style.minHeight, 40)
      pixels(errors, 'width fills parent', rect(button).width, button.parentElement!.clientWidth)
      measure(errors, 'padding and type', [style.paddingInlineStart, style.paddingInlineEnd, style.fontSize, style.fontWeight], ['16px', '16px', '14px', '500'])
      measure(errors, 'pill radius', style.borderRadius, '≥ half height', parseFloat(style.borderRadius) >= rect(button).height / 2)
      color(errors, 'button surface', style.backgroundColor, gray(theme === 'dark' ? 33 : 255))
      hairline(errors, 'handoff CTA border', button)
      if (Object.keys(errors).length) failures[theme] = errors
    }
    return output(failures, { dpr: devicePixelRatio })
  })
  await check('B-10', async () => {
    const errors = {}
    for (const [locale, labels, title] of [
      ['en', ['Complete sign-in', 'Complete verification', 'Take over'], 'Needs your input'],
      ['zh-CN', ['完成登录', '完成验证', '接管操作'], '需要你操作'],
    ] as const) {
      for (const [i, reason] of (['authentication', 'captcha', 'other'] as const).entries()) {
        const node = probe({ state: 'handoff', locale, handoff: { reason }, openTarget() {} })
        measure(errors, `${locale}-${reason}`, [text(within(node, 'handoff-cta')), text(within(node, 'title'))], [labels[i], title])
      }
    }
    let clicks = 0, trusted = false
    const waiting = probe({ state: 'handoff', reducedMotion: true, handoff: { reason: 'authentication' }, openTarget: () => { clicks++ } })
    within(waiting, 'handoff-cta').addEventListener('click', event => { trusted = event.isTrusted }, { once: true })
    await interact('click', `#browser-probe ${part('handoff-cta')}`)
    measure(errors, 'handoff CTA opens target once', [clicks, trusted], [1, true])
    const noCdp = probe({ state: 'handoff', handoff: { reason: 'other' } })
    measure(errors, 'non-CDP branch without target', [noCdp.dataset.state, noCdp.dataset.collapsed, Boolean(noCdp.querySelector(part('handoff-cta'))), text(within(noCdp, 'title'))], ['idle', 'true', false, 'Fixture browser'])
    const cdp = probe({ state: 'handoff', isCdp: true, handoff: { reason: 'other' } })
    measure(errors, 'CDP without callback', [cdp.dataset.state, Boolean(cdp.querySelector(part('handoff-cta')))], ['handoff', false])
    return output(errors)
  })

  await check('B-11', () => matrixCheck('completed', (node, dark, _zh, _reduced, errors) => {
    pixels(errors, 'summary shell radius', css(node).borderRadius, 10)
    color(errors, 'summary background', css(node).backgroundColor, gray(dark ? 24 : 247))
    pixels(errors, 'summary thumbnail radius', css(viewport(node)).borderRadius, 8, .01)
    thumbnail(errors, node)
  }))
  await check('B-12', () => matrixCheck('completed', (node, _dark, _zh, _reduced, errors) => {
    const view = viewport(node), style = css(view), transform = new DOMMatrixReadOnly(style.transform)
    measure(errors, 'collapsed row', css(within(node, 'preview-space')).gridTemplateRows, '0px (resolved 0fr)', ['0px', '0fr'].includes(css(within(node, 'preview-space')).gridTemplateRows))
    // Chrome resolves inset percentages and auto to used pixel values on positioned elements.
    measure(errors, 'authored inset-block: auto 50%', authored(view, rule => rule.insetBlock === 'auto 50%'), true)
    pixels(errors, 'resolved bottom offset', style.insetBlockEnd, node.clientHeight / 2)
    measure(errors, 'preview pointer events', style.pointerEvents, 'none')
    pixels(errors, 'translateY', transform.f, rect(view).height / 2, .01)
  }))
  await check('B-13', () => {
    const errors = {}, node = probe({ state: 'completed', turnEnded: true })
    measure(errors, 'hidden preview', css(viewport(node)).visibility, 'hidden')
    geometry(errors, 'ordinary icon slot', within(node, 'icon-slot'), 28, 28)
    measure(errors, 'no blank image or spinner', node.querySelectorAll(`${part('frame')}, ${part('spinner')}`).length, 0)
    return output(errors)
  })
  await check('B-14', async () => {
    const failures: Record<string, unknown> = {}
    for (const theme of themes) {
      const errors = {}, node = probe({ state: 'failed', theme, src: firstFrame, turnEnded: true })
      await decoded(node)
      measure(errors, 'failed state and text', [node.dataset.state, text($(within(node, 'subtitle'), '.cxu-sr-only'))], ['failed', 'Failed'])
      color(errors, 'neutral failed shell', css(node).backgroundColor, gray(theme === 'dark' ? 24 : 247))
      thumbnail(errors, node)
      const idle = probe({ state: 'cancelled', locale: 'zh-CN', theme, collapsed: true })
      measure(errors, 'cancelled is idle', [idle.dataset.state, text($(within(idle, 'subtitle'), '.cxu-sr-only'))], ['idle', '未运行'])
      if (Object.keys(errors).length) failures[theme] = errors
    }
    return output(failures)
  })
  await check('B-15', async () => {
    const failures: Record<string, unknown> = {}
    const paneErrors = {}, container = show('preview-pane', { hostTheme: 'light' })
    const root = $(container, '[data-cxu="browser-preview-pane"]'), image = await decoded(root, firstFrame)
    const preview = within(root, 'pane-preview'), close = within(root, 'panel-close')
    hairline(paneErrors, 'side panel preview border', preview)
    measure(paneErrors, 'side panel radius', css(preview).borderRadius, '10px')
    color(paneErrors, 'side panel inherits host surface', css(preview).backgroundColor, [239, 246, 252, 1])
    geometry(paneErrors, 'side panel frame fills preview interior', image, preview.clientWidth, preview.clientHeight)
    measure(paneErrors, 'side panel accessibility', [root.getAttribute('aria-label'), text(within(root, 'pane-state')), close.getAttribute('aria-label')],
      ['Review release notes', 'Completed', 'Close preview and return to chat'])
    await interact('click', `#browser-probe ${part('panel-close')}`)
    measure(paneErrors, 'close removes side panel', root.isConnected, false)
    if (Object.keys(paneErrors).length) failures.pane = paneErrors
    for (const theme of themes) {
      const errors = {}, node = probe({ theme, src: firstFrame, panelOpen: true, reducedMotion: true })
      await decoded(node)
      const placeholder = within(node, 'panel-placeholder'), style = css(placeholder)
      measure(errors, 'panel metrics', [style.padding, style.gap, style.fontSize, style.visibility, style.opacity], ['16px', '8px', '12px', 'visible', '1'])
      color(errors, 'panel color', style.color, secondary(theme === 'dark'))
      color(errors, 'panel surface', style.backgroundColor, gray(theme === 'dark' ? 24 : 247))
      geometry(errors, 'panel icon', $(placeholder, 'svg'), 24, 24)
      measure(errors, 'panel accessible status', [text(placeholder), within(node, 'preview-content').getAttribute('aria-hidden')], ['Browser open in side panel', 'true'])
      if (Object.keys(errors).length) failures[theme] = errors
    }
    return output(failures)
  })
  await check('B-16', async () => {
    const errors = {}, node = probe({ src: firstFrame, reducedMotion: true })
    await decoded(node)
    const overlay = $(node, '[data-testid="browser-agent-cursor-overlay"]'), style = css(overlay)
    const img = within(overlay, 'cursor-image') as HTMLImageElement, box = within(overlay, 'cursor-box')
    await img.decode()
    measure(errors, 'overlay', [style.position, zeroInsets(overlay), style.zIndex, style.pointerEvents], ['absolute', Array(4).fill('0px'), '20', 'none'])
    measure(errors, '2x PNG dimensions', [img.naturalWidth, img.naturalHeight], [46, 48])
    for (const [name, el, dimensions] of [['image', img, [23, 24]], ['motion box', box, [24, 24]]] as const) {
      // Layout dimensions, not the transformed bounding rect (rotation/scale are intentional).
      pixels(errors, `${name} CSS width`, css(el).width, dimensions[0])
      pixels(errors, `${name} CSS height`, css(el).height, dimensions[1])
    }
    return output(errors)
  })
  await check('B-17', async () => {
    const errors = {}
    measure(errors, 'integrator springs', CURSOR_SPRINGS, { stretch: [.20, .85], visibility: [.42, .86], scootProgress: [.19, .94],
      position: [.19, .90], rotation: [.12, .90], scootAxis: [.12, .90], scootRotation: [.055, .82], scootStretch: [.12, .86] })
    measure(errors, 'fixed integrator step', CURSOR_STEP, 1 / 240)
    const distances = [.499, .5, 196, 196.001]
    const motions = distances.map(distance => {
      let arrived = 0
      const model = new AgentCursorMotion({ x: 0, y: 0 }, () => arrived++)
      model.moveTo({ x: distance, y: 0 })
      const before = { point: model.point, arrived }
      model.advance(1 / 60)
      const middle = model.point
      model.advance(2)
      return { distance, mode: cursorMovement(distance), before, middle, after: model.point, arrived }
    })
    measure(errors, 'movement modes', motions.map(item => item.mode), ['direct', 'scoot', 'scoot', 'bezier'])
    measure(errors, 'direct lands synchronously', motions[0].before, { point: { x: .499, y: 0 }, arrived: 1 })
    measure(errors, 'path and arrival', motions, 'scoot straight; bezier bends; both land exactly once', motions.slice(1).every((m, i) =>
      m.before.arrived === 0 && m.middle.x > 0 && m.middle.x < m.distance && (i < 2 ? m.middle.y === 0 : m.middle.y > 0) && m.after.x === m.distance && m.after.y === 0 && m.arrived === 1))
    const start = { x: 70, y: 85, width: 320, height: 180 }
    const node = probe({ src: firstFrame, cursor: start })
    await decoded(node)
    const img = within(node, 'cursor-image'), box = within(node, 'cursor-box')
    const glow = css(img).filter
    const layers = [...glow.matchAll(/drop-shadow\(((?:rgba?\([^)]*\)|color\([^)]*\))) 0px 0px (6|15)px\)/g)]
    measure(errors, 'glow', layers.map(m => Number(m[2])), [6, 15])
    if (layers.length === 2) { color(errors, 'near accent', layers[0][1], [2, 133, 255, .90]); color(errors, 'far accent', layers[1][1], [2, 133, 255, .48]) }
    else errors.glowFilter = glow
    let events = 0
    node.addEventListener('browser-use-cursor-arrived', event => { if ((event.target as HTMLElement)?.dataset.testid === 'browser-agent-cursor-overlay') events++ })
    const before = parseFloat(box.style.getPropertyValue('--cxu-cursor-x'))
    probe({ src: firstFrame, cursor: { ...start, x: 170 } }, { fresh: false })
    await until(() => events, 'cursor arrival event')
    const delta = parseFloat(box.style.getPropertyValue('--cxu-cursor-x')) - before
    measure(errors, 'bubbled event count', events, 1)
    measure(errors, 'projected displacement', delta, 100 * (viewport(node).clientWidth / 320), near(delta, 100 * (viewport(node).clientWidth / 320), 1))
    return output(errors, { motions, glow, events, delta })
  })
  await check('B-18', async () => {
    const errors = {}, node = probe({ src: firstFrame, cursor: { x: 12, y: 12, width: 320, height: 180 } })
    await decoded(node)
    const overlay = within(node, 'cursor-overlay')
    measure(errors, 'ripple selector count', node.querySelectorAll('[class*="ripple" i], [data-testid*="ripple" i]').length, 0)
    measure(errors, 'cursor overlay markup', [...overlay.querySelectorAll('*')].map(el => el.className), ['cxu-browser-cursor-box', 'cxu-browser-cursor-offset', 'cxu-browser-cursor-image'])
    return output(errors)
  })
  await check('B-19', async () => {
    const errors = {}; let clicks = 0, trusted = false
    const action = { onClick: () => { clicks++ } }
    const node = probe({ action, openTarget: action.onClick, reducedMotion: true })
    const header = within(node, 'header-hit')
    header.addEventListener('click', ev => { trusted = ev.isTrusted }, { once: true })
    measure(errors, 'active header element', header.tagName, 'BUTTON')
    await interact('click', `#browser-probe ${part('header-hit')}`)
    measure(errors, 'open once (trusted CDP input)', [clicks, trusted], [1, true])
    probe({ action, openTarget: action.onClick, panelOpen: true, reducedMotion: true }, { fresh: false })
    const status = within(node, 'panel-placeholder')
    measure(errors, 'panel-open is status', [within(node, 'header-hit').tagName, status.dataset.visible, status.getAttribute('aria-hidden'), text(status)], ['DIV', 'true', 'false', 'Browser open in side panel'])
    await interact('click', `#browser-probe ${part('header-hit')}`)
    measure(errors, 'no repeat open or PiP controls', [clicks, node.querySelectorAll('button, [role="menu"], [aria-haspopup]').length], [1, 0])
    const summary = probe({ state: 'completed', src: firstFrame, openTarget: action.onClick, reducedMotion: true })
    await decoded(summary)
    const open = within(summary, 'card-open')
    const labels = open.getAttribute('aria-labelledby')?.split(' ').map(id => document.getElementById(id))
    measure(errors, 'summary button labels', labels?.map(el => el?.className), [part('title').slice(1), part('subtitle').slice(1)])
    await interact('click', `#browser-probe ${part('card-open')}`)
    measure(errors, 'summary opens preview once', clicks, 2)
    return output(errors)
  })
  await check('B-20', async () => {
    const errors = {}, motion = probe({ state: 'completed', turnEnded: true })
    measure(errors, 'turn ended transitions', sizes(motion), ['0s', '0s', '0s', '0s'], sizes(motion).every(ends))
    measure(errors, 'shell still keeps own transitions', css(motion).transitionDuration, 'includes 0.15s', css(motion).transitionDuration.includes('0.15s'))
    async function reduced(mode: string, explicit?: boolean) {
      const node = probe({ src: firstFrame, reducedMotion: explicit })
      const img = await decoded(node)
      const root = node.parentElement!
      const cursor = within(node, 'cursor-overlay')
      const scale = Number(css(cursor).getPropertyValue('--browser-agent-cursor-scale'))
      measure(errors, `${mode}: reveal, fade, cursor`, [root.dataset.motion, css(node).animationName, css(img).animationName, css(within(cursor, 'cursor-box')).opacity, scale],
        ['reduced', 'none', 'none', '1', 20 / 24], root.dataset.motion === 'reduced' && css(node).animationName === 'none' && css(img).animationName === 'none' && css(within(cursor, 'cursor-box')).opacity === '1' && near(scale, 20 / 24, .01))
      probe({ src: firstFrame, reducedMotion: explicit, panelOpen: true }, { fresh: false })
      const panel = within(node, 'panel-placeholder'), icon = within(panel, 'panel-placeholder-icon')
      measure(errors, `${mode}: panel and layout direct end state`, [css(panel).opacity, css(panel).transitionDuration, css(icon).animationName, sizes(node)],
        ['1', '0s', 'none', 'all 0s'], css(panel).opacity === '1' && ends(css(panel).transitionDuration) && css(icon).animationName === 'none' && sizes(node).every(ends))
    }
    await reduced('prop', true)
    await interact('motion-reduce')
    try { await reduced('media') } finally { await interact('motion-reset') }
    return output(errors)
  })
  await check('B-21', () => {
    const errors = {}, node = probe({ reducedMotion: true }, { width: 320 })
    const parent = node.parentElement!.parentElement!
    measure(errors, '320px parent does not overflow', [rect(parent).width, parent.scrollWidth, rect(node).width, css(node).maxWidth], [320, 320, 320, '100%'])
    defaultPreview(node, errors, previewWidth(node, 320))
    return output(errors)
  })
  await check('B-22', async () => {
    const failures: Record<string, unknown> = {}, samples = []
    for (const theme of themes) {
      const errors = {}, node = probe({ state: 'completed', theme, src: firstFrame, keepPreviewFrame: true, turnEnded: true })
      await decoded(node)
      const summary = fixture(`${theme}-en-full`, 'completed')
      const keepView = viewport(node), defaultView = viewport(summary)
      measure(errors, 'shell radii difference', [css(node).borderRadius, css(summary).borderRadius], ['12px', '10px'])
      color(errors, 'kept elevated shell', css(node).backgroundColor, gray(theme === 'dark' ? 42 : 255))
      color(errors, 'default summary shell', css(summary).backgroundColor, gray(theme === 'dark' ? 24 : 247))
      // keepPreviewFrame preserves the outer browser-preview variant, not the collapsed thumbnail geometry.
      measure(errors, 'both thumbnail radii', [css(keepView).borderRadius, css(defaultView).borderRadius], ['8px', '8px'])
      color(errors, 'kept preview surface', css(keepView).backgroundColor, gray(theme === 'dark' ? 33 : 255))
      thumbnail(errors, node)
      samples.push({ theme, shell: css(node).borderRadius, preview: css(keepView).borderRadius, thumbnail: size(keepView) })
      if (Object.keys(errors).length) failures[theme] = errors
    }
    return output(failures, samples)
  })

  await check('4.4-1', () => {
    const errors = {}, active = probe({}), activeStatus = within(active, 'preview-placeholder')
    measure(errors, 'active is loading, not empty', [text(activeStatus), Boolean(activeStatus.querySelector(part('spinner')))], ['Waiting for a browser preview', true])
    const completed = probe({ state: 'completed' }), completedStatus = within(completed, 'preview-placeholder')
    measure(errors, 'completed is empty, not loading', [text(completedStatus), Boolean(completedStatus.querySelector(part('spinner'))), css(viewport(completed)).visibility], ['No browser preview available', false, 'hidden'])
    return output(errors)
  })
  await check('4.4-2', () => {
    const errors = {}, node = probe({ state: 'handoff', handoff: { reason: 'captcha' } })
    measure(errors, 'non-CDP handoff without target', [node.dataset.state, node.dataset.collapsed, node.querySelectorAll('button').length], ['idle', 'true', 0])
    return output(errors)
  })
  await check('4.4-3', async () => {
    const errors = {}, collapsedDefault = await crossfade(false, true), collapsedKeep = await crossfade(true, true)
    const retained = (v: typeof defaultFade) => v && [v.beforeDecode, v.afterDecode, v.retained]
    measure(errors, 'frame lifecycle independent of keepPreviewFrame',
      [retained(defaultFade), retained(collapsedDefault), retained(collapsedKeep)], Array(3).fill([true, true, true]))
    return output(errors)
  })
  await check('4.4-4', () => {
    const errors = {}, activity = show('activity'), browser = fixture('light-en-full', 'active')
    const tracks = (node: ParentNode) => [...node.querySelectorAll('.cxu-shimmer-continuous')].map(el => {
      const style = css(el)
      return [style.animationName, style.animationDuration, style.animationIterationCount]
    })
    const continuous = ['cxu-shimmer-background', '2s', 'infinite']
    measure(errors, 'activity title and summary shimmer', tracks(activity), [continuous, continuous])
    measure(errors, 'browser title shimmer', tracks(browser), [continuous])
    measure(errors, 'full-motion browser with reduced activity parity in matrix', tracks(fixture('light-en-reduced', 'active')), [])
    return output(errors)
  })
  await check('4.4-5', async () => {
    const errors = {}, box = show('computer')
    const img = await until(() => box.querySelector<HTMLImageElement>('img')?.naturalWidth && box.querySelector('img'), 'ComputerToolView detail image')
    measure(errors, 'computer screenshot only in ActivityRow details', [Boolean(img.closest('[data-cxu="activity-row"] .cxu-activity-body .cxu-image-body')), box.querySelectorAll(CARD).length, box.querySelectorAll('img').length], [true, 0, 1])
    return output(errors)
  })
  await check('4.4-6', async () => {
    const errors = {}, widths = []
    for (const width of [480, 320]) {
      const node = probe({ state: 'completed', title: 'Done', subtitle: 'QA', src: firstFrame, reducedMotion: true }, { width })
      await decoded(node)
      const root = node.parentElement!, parent = root.parentElement!
      const header = within(node, 'header'), heading = within(node, 'heading')
      const border = 2 * parseFloat(css(node).borderTopWidth)
      const expected = border + 24 + 54 + 10 + Math.max(rect(within(heading, 'title')).width, rect(within(heading, 'subtitle')).width)
      const computedRoot = css(root)
      measure(errors, `parent ${width}`, [rect(parent).width, computedRoot.display, computedRoot.maxWidth], [width, 'inline-flex', '100%'])
      measure(errors, `shrink-to-content at ${width}`, [rect(node).width, rect(root).width, rect(header).width], `≈${expected}px`,
        rect(node).width < width && near(rect(node).width, expected) && near(rect(root).width, rect(node).width) && near(rect(header).width, rect(node).width - border))
      widths.push({ parent: width, root: rect(root).width, active: 360 })
    }
    return output(errors, widths)
  })
  await check('4.4-7', () => {
    const errors = {}
    const streaming = probe('browser-title')
    measure(errors, 'browser streamed title', text(within(streaming, 'title')), 'Review release notes')
    const replayed = probe('browser-title-result')
    measure(errors, 'browser replayed title', text(within(replayed, 'title')), 'Review release notes')
    const computer = show('computer-title')
    measure(errors, 'computer streamed title', text($(computer, '.cxu-activity-summary')), 'Review release notes')
    return output(errors)
  })
  return { passed: results.filter(v => v.ok).length, total: results.length, results,
    regressionPassed: regressions.filter(v => v.ok).length, regressionTotal: regressions.length, regressions }
}

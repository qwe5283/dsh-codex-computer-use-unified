import { useLayoutEffect, useRef } from 'react'
import cursorUrl from '../../../assets/browser-cursor.png'
import type { BrowserCursorPosition } from '../types'
import { useReducedMotion } from './motion'

type Point = { x: number; y: number }
type Spring = { value: number; velocity: number }
const spring = (value = 0): Spring => ({ value, velocity: 0 })
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))
const radians = 180 / Math.PI
export const CURSOR_STEP = 1 / 240
export const CURSOR_SPRINGS = {
  stretch: [0.20, 0.85],
  visibility: [0.42, 0.86],
  scootProgress: [0.19, 0.94],
  position: [0.19, 0.90],
  rotation: [0.12, 0.90],
  scootAxis: [0.12, 0.90],
  scootRotation: [0.055, 0.82],
  scootStretch: [0.12, 0.86],
} as const

export function projectCursor(containerWidth: number, containerHeight: number, imageWidth: number, imageHeight: number, cursor?: Point): Point {
  const scale = Math.min(containerWidth / imageWidth, containerHeight / imageHeight)
  const offsetX = (containerWidth - imageWidth * scale) / 2
  const offsetY = (containerHeight - imageHeight * scale) / 2
  return {
    x: offsetX + clamp(cursor?.x ?? imageWidth * 0.58, 0, imageWidth) * scale,
    y: offsetY + clamp(cursor?.y ?? imageHeight * 0.55, 0, imageHeight) * scale,
  }
}

export function cursorMovement(distance: number) {
  return distance < 0.5 ? 'direct' : distance <= 196 ? 'scoot' : 'bezier'
}

function stepSpring(channel: Spring, target: number, [response, damping]: readonly [number, number]) {
  const frequency = 2 * Math.PI / response
  const acceleration = frequency ** 2 * (target - channel.value) - 2 * damping * frequency * channel.velocity
  channel.velocity += acceleration * CURSOR_STEP
  channel.value += channel.velocity * CURSOR_STEP
}

function differenceAngle(from: number, to: number) {
  return ((to - from) % 360 + 540) % 360 - 180
}

export class AgentCursorMotion {
  point: Point
  readonly visibility = spring()
  readonly appearance = spring()
  readonly axis = spring()
  readonly stretch = spring()
  readonly rotation = spring()
  private readonly heading = spring()
  private readonly scootStretch = spring()
  private readonly scootRotation = spring()
  private elapsed = 0
  private accumulator = 0
  private moving?: {
    mode: 'scoot' | 'bezier'; from: Point; target: Point; progress: Spring; distance: number; angle: number;
    controls: [Point, Point]; response: number;
  }
  private thinkingTime = 1.41

  constructor(initial: Point, private readonly onArrived?: () => void) {
    this.point = initial
  }

  moveTo(target: Point, reduced = false) {
    if (!reduced && this.moving?.target.x === target.x && this.moving.target.y === target.y) return
    const from = this.point
    const dx = target.x - from.x
    const dy = target.y - from.y
    const distance = Math.hypot(dx, dy)
    const mode = cursorMovement(distance)
    if (reduced || mode === 'direct') {
      const moved = this.moving || from.x !== target.x || from.y !== target.y
      this.point = target
      this.moving = undefined
      if (reduced) this.settle()
      if (moved) this.onArrived?.()
      return
    }
    const bend = Math.min(distance * 0.16, 90)
    const normal = { x: -dy / distance * bend, y: dx / distance * bend }
    const controls: [Point, Point] = [
      { x: from.x + dx * 0.24 + normal.x, y: from.y + dy * 0.24 + normal.y },
      { x: from.x + dx * 0.73 + normal.x, y: from.y + dy * 0.73 + normal.y },
    ]
    const length = Math.hypot(controls[0].x - from.x, controls[0].y - from.y)
      + Math.hypot(controls[1].x - controls[0].x, controls[1].y - controls[0].y)
      + Math.hypot(target.x - controls[1].x, target.y - controls[1].y)
    this.moving = {
      mode, from, target, progress: spring(), distance, controls,
      angle: Math.atan2(dy, dx) * radians,
      response: clamp(CURSOR_SPRINGS.position[0] * length / 600, 0.035, 0.12),
    }
    this.thinkingTime = 0
  }

  get angle() {
    const t = clamp(this.thinkingTime / 1.41, 0, 1)
    const decay = 1 - clamp((t - 0.125) / 0.875, 0, 1)
    const sway = this.moving ? 0 : 12.5 * Math.sin(t * 4 * Math.PI) * decay ** 2
    return 44 + this.rotation.value + sway
  }

  get unsettled() {
    return Boolean(this.moving) || this.thinkingTime < 1.41 || this.elapsed < 0.85
  }

  settle() {
    const target = this.moving?.target
    if (target) {
      this.moveTo(target, true)
      return
    }
    this.visibility.value = 1
    this.appearance.value = 20 / 24
    this.axis.value = this.stretch.value = this.rotation.value = 0
    this.heading.value = this.scootStretch.value = this.scootRotation.value = 0
    for (const channel of [this.visibility, this.appearance, this.axis, this.stretch, this.rotation, this.heading, this.scootStretch, this.scootRotation]) {
      channel.velocity = 0
    }
    this.thinkingTime = 1.41
    this.elapsed = 0.85
  }

  advance(seconds: number) {
    this.accumulator += seconds
    while (this.accumulator + 1e-10 >= CURSOR_STEP) {
      this.accumulator -= CURSOR_STEP
      this.step()
    }
  }

  private step() {
    this.elapsed += CURSOR_STEP
    stepSpring(this.visibility, 1, CURSOR_SPRINGS.visibility)
    stepSpring(this.appearance, 20 / 24, [0.30, 0.625])
    let stretchTarget = 0
    let rotationTarget = 0
    let axisTarget = this.axis.value
    const move = this.moving
    if (move) {
      const { from, target, distance, progress, angle, controls, mode, response } = move
      stepSpring(progress, 1, mode === 'scoot' ? CURSOR_SPRINGS.scootProgress : [response, CURSOR_SPRINGS.position[1]])
      const p = clamp(progress.value, 0, 1)
      const q = 1 - p
      let heading = angle
      if (mode === 'scoot') {
        this.point = { x: from.x + (target.x - from.x) * p, y: from.y + (target.y - from.y) * p }
      } else {
        const [a, b] = controls
        this.point = {
          x: q ** 3 * from.x + 3 * q ** 2 * p * a.x + 3 * q * p ** 2 * b.x + p ** 3 * target.x,
          y: q ** 3 * from.y + 3 * q ** 2 * p * a.y + 3 * q * p ** 2 * b.y + p ** 3 * target.y,
        }
        const tx = q ** 2 * (a.x - from.x) + 2 * q * p * (b.x - a.x) + p ** 2 * (target.x - b.x)
        const ty = q ** 2 * (a.y - from.y) + 2 * q * p * (b.y - a.y) + p ** 2 * (target.y - b.y)
        heading = Math.atan2(ty, tx) * radians
      }
      axisTarget += differenceAngle(axisTarget, heading)
      const impulse = clamp(Math.abs(progress.velocity) * distance / 4500, 0, 1)
      stretchTarget = impulse * 0.34
      rotationTarget = clamp(differenceAngle(0, heading), -65, 65) * impulse * 0.37
      if (p === 1 || (q * distance < 0.12 && Math.abs(progress.velocity) < 0.05)) {
        this.point = target
        this.moving = undefined
        this.onArrived?.()
      }
    } else {
      this.thinkingTime += CURSOR_STEP
    }
    const scoot = move?.mode === 'scoot'
    stepSpring(this.scootStretch, scoot ? stretchTarget : 0, CURSOR_SPRINGS.scootStretch)
    stepSpring(this.scootRotation, scoot ? rotationTarget : 0, CURSOR_SPRINGS.scootRotation)
    stepSpring(this.heading, axisTarget, CURSOR_SPRINGS.rotation)
    stepSpring(this.axis, this.heading.value, CURSOR_SPRINGS.scootAxis)
    stepSpring(this.stretch, this.scootStretch.value + (scoot ? 0 : stretchTarget), CURSOR_SPRINGS.stretch)
    stepSpring(this.rotation, this.scootRotation.value + (scoot ? 0 : rotationTarget), CURSOR_SPRINGS.rotation)
  }
}

interface AgentCursorProps {
  cursor?: BrowserCursorPosition
  imageWidth: number
  imageHeight: number
  containerWidth?: number
  containerHeight?: number
  reducedMotion?: boolean
  onArrived?: () => void
}

export function AgentCursor({ cursor, imageWidth, imageHeight, containerWidth, containerHeight, reducedMotion, onArrived }: AgentCursorProps) {
  const overlay = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const motion = useRef<AgentCursorMotion>()
  const arrive = useRef(onArrived)
  const arrived = useRef(false)
  const reduced = useReducedMotion(overlay, reducedMotion || undefined)
  const x = cursor && cursor.x * imageWidth / cursor.width
  const y = cursor && cursor.y * imageHeight / cursor.height

  useLayoutEffect(() => { arrive.current = onArrived }, [onArrived])
  useLayoutEffect(() => {
    const layer = overlay.current
    const movingBox = box.current
    if (!layer || !movingBox || !(imageWidth > 0 && imageHeight > 0)) return
    let handle = 0
    let last: number | undefined

    function paint() {
      const engine = motion.current!
      const { point, visibility, appearance, axis, stretch } = engine
      const opacity = clamp(visibility.value, 0, 1)
      layer!.style.setProperty('--browser-agent-cursor-scale', String(appearance.value))
      layer!.style.setProperty('--cxu-cursor-opacity', String(opacity))
      layer!.style.setProperty('--cxu-cursor-visibility-scale', String(0.4 + 0.6 * opacity))
      layer!.style.setProperty('--cxu-cursor-blur', `${5 * (1 - opacity)}px`)
      movingBox!.style.setProperty('--cxu-cursor-x', `${point.x - 12}px`)
      movingBox!.style.setProperty('--cxu-cursor-y', `${point.y - 12}px`)
      movingBox!.style.setProperty('--cxu-cursor-axis', `${axis.value}deg`)
      movingBox!.style.setProperty('--cxu-cursor-counter-axis', `${-axis.value}deg`)
      movingBox!.style.setProperty('--cxu-cursor-stretch', String(1 + stretch.value))
      movingBox!.style.setProperty('--cxu-cursor-angle', `${engine.angle}deg`)
    }

    function announceArrival() {
      if (!arrived.current) return
      arrived.current = false
      layer!.dispatchEvent(new CustomEvent('browser-use-cursor-arrived', { bubbles: true }))
      arrive.current?.()
    }

    function tick(now: number) {
      handle = 0
      const engine = motion.current!
      engine.advance(last === undefined ? 1 / 60 : clamp((now - last) / 1000, 1 / 60, 0.10))
      last = now
      paint()
      if (engine.unsettled) handle = requestAnimationFrame(tick)
      announceArrival()
    }

    function pointAt(width: number, height: number) {
      if (!(width > 0 && height > 0)) return
      const point = projectCursor(width, height, imageWidth, imageHeight, x === undefined || y === undefined ? undefined : { x, y })
      if (!motion.current) motion.current = new AgentCursorMotion(point, () => { arrived.current = true })
      motion.current.moveTo(point, reduced)
      paint()
      if (!reduced && !handle && motion.current.unsettled) {
        last = undefined
        handle = requestAnimationFrame(tick)
      }
      announceArrival()
    }

    pointAt(containerWidth ?? layer.clientWidth, containerHeight ?? layer.clientHeight)
    const observer = (containerWidth === undefined || containerHeight === undefined) && typeof ResizeObserver === 'function'
      ? new ResizeObserver(([entry]) => pointAt(containerWidth ?? entry.contentRect.width, containerHeight ?? entry.contentRect.height))
      : undefined
    observer?.observe(layer)
    return () => {
      observer?.disconnect()
      if (handle) cancelAnimationFrame(handle)
    }
  }, [containerWidth, containerHeight, imageWidth, imageHeight, x, y, reduced])

  return <div ref={overlay} className="cxu-browser-cursor-overlay" data-testid="browser-agent-cursor-overlay" aria-hidden="true">
    <div ref={box} className="cxu-browser-cursor-box">
      <div className="cxu-browser-cursor-offset">
        <img className="cxu-browser-cursor-image" src={cursorUrl} width={23} height={24} alt="" draggable={false} />
      </div>
    </div>
  </div>
}

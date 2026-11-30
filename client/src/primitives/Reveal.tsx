import { useLayoutEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { useReducedMotion } from './motion'

interface RevealProps {
  expanded: boolean
  reducedMotion?: boolean
  children: ReactElement
}

export function Reveal({ expanded, reducedMotion, children }: RevealProps) {
  const ref = useRef<HTMLDivElement>(null)
  const reduced = useReducedMotion(ref, reducedMotion)
  const [height, setHeight] = useState<number | undefined>(() => expanded ? undefined : 0)
  const [settledHeight, setSettledHeight] = useState<number>()

  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    element.inert = !expanded
    element.toggleAttribute('inert', !expanded)
    if (!expanded) setSettledHeight(undefined)
  }, [expanded])

  useLayoutEffect(() => {
    const inner = ref.current?.firstElementChild
    if (!expanded || !inner) return
    const measure = () => setHeight(inner.getBoundingClientRect().height)
    measure()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : undefined
    observer?.observe(inner)
    return () => observer?.disconnect()
  }, [expanded])

  useLayoutEffect(() => {
    const element = ref.current
    if (!expanded || !element || height === undefined) return
    const settle = () => setSettledHeight(height)
    function onTransition(event: TransitionEvent) {
      if (event.target === element && event.propertyName === 'height') settle()
    }
    if (reduced || Math.abs(element.getBoundingClientRect().height - height) < 0.5) {
      settle()
      return
    }
    element.addEventListener('transitionend', onTransition)
    // A hidden ancestor can cancel the transition without a transitionend event.
    const timeout = setTimeout(settle, 350)
    return () => {
      clearTimeout(timeout)
      element.removeEventListener('transitionend', onTransition)
    }
  }, [expanded, height, reduced])

  return <div ref={ref} className="cxu-activity-reveal" data-expanded={expanded}
    data-motion={reduced ? 'reduced' : undefined}
    data-settled={expanded && (reduced || settledHeight === height)} style={{ height: expanded ? height ?? 'auto' : 0 }}>
    {children}
  </div>
}

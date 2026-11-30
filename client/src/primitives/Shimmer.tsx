import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useReducedMotion } from './motion'

interface ShimmerProps {
  active?: boolean
  reducedMotion?: boolean
  children: ReactNode
}

export function CadencedShimmer({ active = true, reducedMotion, children }: ShimmerProps) {
  const ref = useRef<HTMLSpanElement>(null)
  const reduced = useReducedMotion(ref, reducedMotion)
  const [sweeping, setSweeping] = useState(false)

  useEffect(() => {
    const element = ref.current
    if (!active || reduced || !element) return
    let inView = true
    let running = false
    let nextSweep: ReturnType<typeof setTimeout> | undefined
    let endSweep: ReturnType<typeof setTimeout> | undefined

    function sweep() {
      setSweeping(true)
      endSweep = setTimeout(() => setSweeping(false), 1000)
      nextSweep = setTimeout(sweep, 4000)
    }
    function stop() {
      if (!running) return
      running = false
      clearTimeout(nextSweep)
      clearTimeout(endSweep)
      setSweeping(false)
    }
    function update() {
      if (!inView || document.visibilityState === 'hidden') {
        stop()
      } else if (!running) {
        running = true
        nextSweep = setTimeout(sweep, 600)
      }
    }

    const observer = typeof IntersectionObserver === 'function' ? new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting
      update()
    }) : undefined
    observer?.observe(element)
    document.addEventListener('visibilitychange', update)
    update()
    return () => {
      observer?.disconnect()
      document.removeEventListener('visibilitychange', update)
      stop()
    }
  }, [active, reduced])

  return <span ref={ref} className={active ? 'cxu-shimmer-cadenced' : undefined}>
    {children}
    {active && !reduced && sweeping && (
      <span className="cxu-shimmer-mask" aria-hidden="true">
        <span className="cxu-shimmer-highlight">{children}</span>
      </span>
    )}
  </span>
}

export function ContinuousShimmer({ active = true, reducedMotion, children }: ShimmerProps) {
  const ref = useRef<HTMLSpanElement>(null)
  const reduced = useReducedMotion(ref, reducedMotion)
  return <span ref={ref} className={active && !reduced ? 'cxu-shimmer-continuous' : undefined}>{children}</span>
}

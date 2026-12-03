import { useRef } from 'react'
import type { ReactNode } from 'react'
import { useReducedMotion } from './motion'

interface ShimmerProps {
  active?: boolean
  reducedMotion?: boolean
  children: ReactNode
}

export function ContinuousShimmer({ active = true, reducedMotion, children }: ShimmerProps) {
  const ref = useRef<HTMLSpanElement>(null)
  const reduced = useReducedMotion(ref, reducedMotion)
  return <span ref={ref} className={active && !reduced ? 'cxu-shimmer-continuous' : undefined}>{children}</span>
}

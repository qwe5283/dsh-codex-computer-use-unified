import { useLayoutEffect, useState } from 'react'
import type { RefObject } from 'react'

const preference = '(prefers-reduced-motion: reduce)'

export function useReducedMotion(ref: RefObject<HTMLElement | null>, explicit?: boolean): boolean {
  const [reduced, setReduced] = useState(() => explicit ?? (typeof matchMedia === 'function' && matchMedia(preference).matches))
  useLayoutEffect(() => {
    const media = typeof matchMedia === 'function' ? matchMedia(preference) : undefined
    const parent = ref.current?.parentElement
    const update = () => setReduced(Boolean((explicit ?? media?.matches) || parent?.closest('[data-motion="reduced"]')))
    update()
    const watcher = new MutationObserver(update)
    for (let ancestor = parent; ancestor; ancestor = ancestor.parentElement) {
      watcher.observe(ancestor, { attributes: true, attributeFilter: ['data-motion'] })
    }
    if (explicit === undefined) media?.addEventListener('change', update)
    return () => {
      watcher.disconnect()
      media?.removeEventListener('change', update)
    }
  }, [ref, explicit])
  return reduced
}

import type { ToolViewProps } from '../types'

type Block = ToolViewProps['block']

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function clean(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

export function readToolTitle(block: Block): string | undefined {
  for (const source of [record(block.args), record(block.call?.args)]) {
    if (!source) continue
    let value: unknown
    try { if (typeof source.text === 'function') value = source.text('title') } catch { /* Streaming arguments may be incomplete. */ }
    try { if (value === undefined && typeof source.value === 'function') value = source.value('title') } catch { /* Try the other representations. */ }
    const title = clean(value ?? source.title)
    if (title) return title
  }
  const meta = record(record(block.meta)?.cxu)
  return meta?.version === 1 ? clean(meta.title) : undefined
}

import { useCallback, useLayoutEffect, useSyncExternalStore } from 'react'
import type { BrowserCursorPosition, HandoffReason, LiveFeedResponse, LiveFeedState } from './types'

export const initialLiveFeed: LiveFeedState = { connectionState: 'idle', lastSeq: 0 }
export const browserCallKey = (sessionId: string, callId: string) => JSON.stringify([sessionId, callId])

export function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

export function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

export function isPositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

export function cursorPosition(value: unknown): BrowserCursorPosition | undefined {
  const cursor = record(value)
  if (!cursor) return undefined
  const { x, y, width, height, frameId } = cursor
  if (isPositive(width) && isPositive(height) && typeof x === 'number' && typeof y === 'number'
    && x >= 0 && x <= width && y >= 0 && y <= height) return { x, y, width, height, frameId: text(frameId) }
}

export function handoffReason(value: unknown): HandoffReason | undefined {
  if (value === 'authentication' || value === 'captcha' || value === 'other') return value
}

export function isImageType(value: unknown): value is 'image/png' | 'image/jpeg' | 'image/webp' {
  return value === 'image/png' || value === 'image/jpeg' || value === 'image/webp'
}

export function applyLiveFeedBatch(prev: LiveFeedState, response: LiveFeedResponse): LiveFeedState {
  const first = response.firstAvailableSeq
  const firstAvailableSeq = isPositive(first) && Number.isSafeInteger(first) ? first : prev.firstAvailableSeq
  const next = { ...prev, connectionState: response.state, firstAvailableSeq }
  for (const value of response.events) {
    const event = record(value)
    if (!event || event.version !== 1 || typeof event.seq !== 'number' || !Number.isSafeInteger(event.seq) || event.seq <= next.lastSeq) continue
    next.lastSeq = event.seq
    const payload = event
    switch (event.type) {
      case 'frame': {
        const { frameId, mediaType, width, height, data } = payload
        if (typeof frameId === 'string' && frameId && isImageType(mediaType) && isPositive(width) && isPositive(height)
          && typeof data === 'string' && data) {
          next.latestFrame = { frameId, mediaType, width, height, src: `data:${mediaType};base64,${data}` }
        }
        break
      }
      case 'cursor': {
        const cursor = cursorPosition(payload)
        if (cursor) next.cursor = cursor
        break
      }
      case 'handoff': {
        const { stage, reason, detail } = payload
        if (stage === 'waiting' || stage === 'resumed' || stage === 'cancelled') {
          next.handoff = { stage, reason: handoffReason(reason), detail: text(detail) }
        }
        break
      }
      case 'status': {
        const { status } = payload
        if (status === 'running' || status === 'waiting' || status === 'cancelled' || status === 'unavailable') next.status = status
        break
      }
      case 'action-start': {
        const actionId = text(payload.actionId)
        const action = text(payload.action)
        if (actionId && action) {
          const app = text(payload.app)
          next.currentAction = { actionId, action, app }
          if (app) next.app = app
        }
        break
      }
      case 'action-end': {
        const { status } = payload
        const action = next.currentAction
        if (action && action.actionId === payload.actionId && (status === 'completed' || status === 'failed' || status === 'cancelled')) {
          next.lastAction = { ...action, status }
          next.currentAction = undefined
        }
        break
      }
    }
  }
  return next.lastSeq !== prev.lastSeq || next.connectionState !== prev.connectionState || firstAvailableSeq !== prev.firstAvailableSeq ? next : prev
}

interface FeedOptions {
  fetch?: typeof fetch
  baseURI?: string
  random?: () => number
  wait?: (ms: number, signal: AbortSignal) => Promise<void>
}

interface FeedEntry {
  value: LiveFeedState
  listeners: Set<() => void>
  readers: number
  controller?: AbortController
}

function waitForRetry(ms: number, signal: AbortSignal) {
  return new Promise<void>(resolve => {
    if (signal.aborted) return resolve()
    function finish() {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    signal.addEventListener('abort', finish, { once: true })
  })
}

export function createLiveFeedStore(options: FeedOptions = {}) {
  const entries = new Map<string, FeedEntry>()
  const wait = options.wait ?? waitForRetry
  const random = options.random ?? Math.random

  function publish(entry: FeedEntry, value: LiveFeedState) {
    if (entry.value === value) return
    entry.value = value
    entry.listeners.forEach(listener => listener())
  }

  function setConnection(entry: FeedEntry, connectionState: LiveFeedState['connectionState']) {
    if (entry.value.connectionState !== connectionState) publish(entry, { ...entry.value, connectionState })
  }

  async function poll(entry: FeedEntry, sessionId: string, callId: string, controller: AbortController) {
    const { signal } = controller
    let backoff = 150
    const url = new URL('cxu/livefeed/v1', options.baseURI ?? document.baseURI)
    url.searchParams.set('sessionId', sessionId)
    url.searchParams.set('callId', callId)
    try {
      while (!signal.aborted) {
        url.searchParams.set('after', String(entry.value.lastSeq))
        try {
          const response = await (options.fetch ?? fetch)(new URL(url), { method: 'GET', credentials: 'same-origin', signal })
          if (signal.aborted) return
          if (response.status === 401 || response.status === 403) {
            setConnection(entry, 'unauthorized')
            return
          }
          if (response.ok) {
            const data: LiveFeedResponse = await response.json()
            if (signal.aborted) return
            if (data?.version === 1 && Array.isArray(data.events)
              && (data.state === 'active' || data.state === 'absent' || data.state === 'done')) {
              const events = data.events.filter(event => {
                const identity = record(event)
                return identity?.sessionId === sessionId && identity.callId === callId
              })
              const after = entry.value.lastSeq
              const next = applyLiveFeedBatch(entry.value, { ...data, events })
              publish(entry, next)
              if (data.state === 'done') {
                // A retained done buffer can span more than one response.
                if (next.lastSeq > after) continue
                return
              }
              if (data.state === 'active') {
                backoff = 150
                continue
              }
            }
          } else if (response.status !== 429 && response.status < 500) {
            setConnection(entry, 'absent')
            return
          }
        } catch {
          if (signal.aborted) return
        }
        if (entry.value.connectionState !== 'absent') setConnection(entry, 'connecting')
        await wait(Math.min(2000, Math.round(backoff + backoff * 0.25 * random())), signal)
        backoff = Math.min(2000, backoff * 2)
      }
    } finally {
      if (entry.controller === controller) entry.controller = undefined
    }
  }

  return {
    getSnapshot(sessionId: string, callId: string) {
      return entries.get(browserCallKey(sessionId, callId))?.value ?? initialLiveFeed
    },
    subscribe(sessionId: string, callId: string, listener: () => void, read = true) {
      const key = browserCallKey(sessionId, callId)
      let entry = entries.get(key)
      if (!entry) entries.set(key, entry = { value: initialLiveFeed, listeners: new Set(), readers: 0 })
      const notify = () => listener()
      entry.listeners.add(notify)
      if (read) {
        entry.readers += 1
        if (!entry.controller && entry.value.connectionState !== 'done' && entry.value.connectionState !== 'unauthorized') {
          const controller = entry.controller = new AbortController()
          setConnection(entry, 'connecting')
          void poll(entry, sessionId, callId, controller)
        }
      }
      return () => {
        if (!entry.listeners.delete(notify)) return
        if (read && --entry.readers === 0) {
          entry.controller?.abort()
          entry.controller = undefined
        }
        if (!entry.listeners.size) entries.delete(key)
      }
    },
    finish(sessionId: string, callId: string) {
      const entry = entries.get(browserCallKey(sessionId, callId))
      if (!entry) return
      entry.controller?.abort()
      entry.controller = undefined
      setConnection(entry, 'done')
    },
  }
}

const feed = createLiveFeedStore()
const initialSnapshot = () => initialLiveFeed

export function useLiveFeed(sessionId: string | undefined, callId: string | undefined, read: boolean, result = false) {
  const subscribe = useCallback((listener: () => void) => {
    if (!sessionId || !callId) return () => {}
    return feed.subscribe(sessionId, callId, listener, false)
  }, [sessionId, callId])
  const getSnapshot = useCallback(() => sessionId && callId ? feed.getSnapshot(sessionId, callId) : initialLiveFeed, [sessionId, callId])
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, initialSnapshot)
  useLayoutEffect(() => {
    if (!sessionId || !callId) return
    if (result) feed.finish(sessionId, callId)
    else if (read) return feed.subscribe(sessionId, callId, () => {})
  }, [sessionId, callId, read, result])
  return snapshot
}

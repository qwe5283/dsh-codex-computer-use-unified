import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { settingsApi, SettingsApiError, type ComputerSettingsResponse, type RevokeSettingsGrant, type SavedSettingsConfig,
  type SettingsApi, type SettingsConfigPatch, type SettingsGrants } from './api'
import { sessionCount, settingsTranslator, type SettingsMessageKey, type SettingsTranslator } from './messages'

export interface SettingsSectionProps {
  close?: () => void
  t?: (key: string) => string
  locale?: string
  onConfigSaved?: () => void
  api?: SettingsApi
}

type Feedback = { kind: 'save' | 'revoke'; failure?: { error: unknown }; bridgeFailed?: boolean }

export function useSettingsPage<T extends { grants: Partial<SettingsGrants> }>(
  load: (signal: AbortSignal) => Promise<T>, api: SettingsApi, applyConfig: (snapshot: T, config: SavedSettingsConfig) => T,
  onConfigSaved?: () => void, refreshOnFocus = false,
) {
  const [snapshot, setSnapshot] = useState<T>()
  const [loadError, setLoadError] = useState<{ error: unknown }>()
  const [feedback, setFeedback] = useState<Feedback>()
  const [refreshing, setRefreshing] = useState(true)
  const [busy, setBusy] = useState(false)
  const lifecycle = useRef<AbortController | null>(null)
  const reading = useRef<AbortController | null>(null)
  const writing = useRef(false)

  const refresh = useCallback(async (afterMutation = false) => {
    if (!lifecycle.current || reading.current || (writing.current && !afterMutation)) return
    const request = new AbortController()
    reading.current = request
    setRefreshing(true)
    setLoadError(undefined)
    try {
      const fresh = await load(request.signal)
      if (!request.signal.aborted) setSnapshot(fresh)
    } catch (error) {
      if (!request.signal.aborted) setLoadError({ error })
    } finally {
      if (reading.current === request) {
        reading.current = null
        setRefreshing(false)
      }
    }
  }, [load])

  useEffect(() => {
    const active = new AbortController()
    lifecycle.current = active
    const refreshNow = () => { void refresh() }
    void refresh(true)
    if (refreshOnFocus) window.addEventListener('focus', refreshNow)
    return () => {
      active.abort()
      lifecycle.current = null
      reading.current?.abort()
      reading.current = null
      if (refreshOnFocus) window.removeEventListener('focus', refreshNow)
    }
  }, [refresh, refreshOnFocus])

  async function mutate(kind: Feedback['kind'], execute: () => Promise<(snapshot: T) => T>) {
    const active = lifecycle.current
    if (!active || writing.current) return
    writing.current = true
    reading.current?.abort()
    reading.current = null
    setRefreshing(false)
    setBusy(true)
    setFeedback(undefined)
    try {
      let update: (snapshot: T) => T
      try {
        update = await execute()
      } catch (error) {
        if (!active.signal.aborted) setFeedback({ kind, failure: { error } })
        return
      }
      if (!active.signal.aborted) {
        setSnapshot(previous => previous && update(previous))
        setFeedback({ kind })
        await refresh(true)
      }
      if (kind === 'save') {
        try {
          await onConfigSaved?.()
        } catch {
          if (!active.signal.aborted) setFeedback({ kind, bridgeFailed: true })
        }
      }
    } finally {
      writing.current = false
      if (lifecycle.current) setBusy(false)
    }
  }

  return {
    snapshot, loadError, feedback, refreshing, busy, refresh: () => { void refresh() },
    save: (patch: SettingsConfigPatch) => mutate('save', async () => {
      const { config } = await api.saveConfig(patch)
      return previous => applyConfig(previous, config)
    }),
    revoke: (grant: RevokeSettingsGrant) => mutate('revoke', async () => {
      const { grants } = await api.revokeGrant(grant)
      return previous => ({ ...previous, grants })
    }),
  }
}

function operationError(t: SettingsTranslator, operation: 'load' | 'save' | 'revoke', error: unknown) {
  const label = t(`settings.error.${operation}`)
  if (!(error instanceof SettingsApiError)) return `${label} ${error instanceof Error ? error.message : String(error)}`
  const reason = error.code === 'NETWORK_ERROR' ? t('settings.error.network')
    : error.code === 'INVALID_RESPONSE' ? t('settings.error.response')
      : error.status === 400 ? t('settings.error.invalid')
        : operation === 'save' && error.status === 409 ? t('settings.error.conflict')
          : operation === 'save' && error.status === 503 ? t('settings.error.readOnly') : `HTTP ${error.status}`
  return error.detail && error.detail !== reason ? `${label} ${reason} ${error.detail}` : `${label} ${reason}`
}

export function SettingsPanel({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  const headingId = useId()
  return <section className="cxu-settings-panel" aria-labelledby={headingId}>
    <div className="cxu-settings-heading"><h3 id={headingId}>{title}</h3>{action}</div>
    <div className="cxu-settings-card">{children}</div>
  </section>
}

export function SettingsRow({ label, detail, children }: { label: ReactNode; detail?: ReactNode; children?: ReactNode }) {
  return <div className="cxu-settings-row">
    <div className="cxu-settings-copy"><strong>{label}</strong>{detail !== undefined && <p>{detail}</p>}</div>
    {children}
  </div>
}

export function SettingsBadge({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'success' | 'warning' }) {
  return <span className="cxu-settings-badge" data-tone={tone}>{children}</span>
}

export function SettingsAlert({ children, retry, disabled, t }: {
  children: ReactNode; retry?: () => void; disabled?: boolean; t: SettingsTranslator
}) {
  return <div className="cxu-settings-notice" role="alert">
    <span>{children}</span>
    {retry && <button className="cxu-settings-button" type="button" disabled={disabled} onClick={retry}>{t('settings.retry')}</button>}
  </div>
}

export function SettingsLoadFeedback({ page, t }: { page: Pick<ReturnType<typeof useSettingsPage>, 'loadError' | 'refresh' | 'refreshing' | 'busy' | 'snapshot'>; t: SettingsTranslator }) {
  if (page.loadError) return <SettingsAlert t={t} retry={page.refresh} disabled={page.refreshing || page.busy}>
    {operationError(t, 'load', page.loadError.error)}
  </SettingsAlert>
  return !page.snapshot && page.refreshing ? <p className="cxu-settings-note" role="status">{t('settings.loading')}</p> : null
}

export function SettingsFeedback({ feedback, kind, t }: { feedback?: Feedback; kind: Feedback['kind']; t: SettingsTranslator }) {
  if (feedback?.kind !== kind) return null
  if (feedback.failure) return <SettingsAlert t={t}>{operationError(t, kind, feedback.failure.error)}</SettingsAlert>
  return <>
    <p className="cxu-settings-note" role="status">{t(kind === 'save' ? 'settings.saved' : 'settings.revoked')}</p>
    {feedback.bridgeFailed && <SettingsAlert t={t}>{t('settings.error.uiRefresh')}</SettingsAlert>}
  </>
}

export function RevokeButton({ t, target, disabled, onClick }: {
  t: SettingsTranslator; target: string; disabled?: boolean; onClick: () => void
}) {
  return <button type="button" className="cxu-settings-button" aria-label={t('settings.revokeTarget', { target })}
    disabled={disabled} onClick={onClick}>{t('settings.revoke')}</button>
}

export function GrantList({ title, empty, entries, disabled, revoke, t }: {
  title: string; empty: string; entries: { identifier: string; label: string; sessionCount?: number }[]
  disabled: boolean; revoke: (identifier: string) => void; t: SettingsTranslator
}) {
  return <div className="cxu-settings-group">
    <h4>{title}</h4>
    {entries.length === 0 ? <p>{empty}</p> : <ul className="cxu-settings-list">
      {entries.map(({ identifier, label, sessionCount: count }) => <li key={identifier}>
        <SettingsRow label={<bdi>{label}</bdi>} detail={<>
          {label !== identifier && <bdi>{identifier}</bdi>}{label !== identifier && count !== undefined && ' · '}
          {count !== undefined && sessionCount(t, count)}
        </>}>
          <RevokeButton t={t} target={label} disabled={disabled} onClick={() => revoke(identifier)} />
        </SettingsRow>
      </li>)}
    </ul>}
  </div>
}

export function win32Status({ sessionLocked, captureAvailable, elevated }: ComputerSettingsResponse['permissions']) {
  return {
    desktop: sessionLocked === null ? 'settings.state.unknown'
      : sessionLocked ? 'settings.computer.desktopLocked' : 'settings.state.available',
    capture: captureAvailable && sessionLocked === false ? 'settings.state.available' : 'settings.state.unavailable',
    privileges: elevated ? 'settings.computer.elevated' : 'settings.computer.standard',
  } as const
}

export function normalizeAccentColor(value: string) {
  const trimmed = value.trim()
  return /^#[\da-f]{6}$/i.test(trimmed) ? trimmed.toLowerCase() : null
}

const accents = [
  ['#0285ff', 'settings.computer.accent.blue'], ['#10a37f', 'settings.computer.accent.green'],
  ['#e25507', 'settings.computer.accent.amber'], ['#7c3aed', 'settings.computer.accent.violet'],
  ['#e11d48', 'settings.computer.accent.rose'],
] as const

function AccentControls({ overlay, disabled, t, save }: {
  overlay: ComputerSettingsResponse['config']['overlay']; disabled: boolean; t: SettingsTranslator; save: (color: string | null) => void
}) {
  const inputId = useId()
  const [input, setInput] = useState(overlay.accentColor ?? '')
  const color = normalizeAccentColor(input)
  const effectiveColor = normalizeAccentColor(overlay.effectiveAccentColor)
  const invalid = input.trim().length > 0 && color === null
  return <div className="cxu-settings-group">
    <strong>{t('settings.computer.accent')}</strong>
    <div className="cxu-settings-controls" role="group" aria-label={t('settings.computer.accent')}>
      {accents.map(([value, key]) => <button key={value} className="cxu-settings-swatch" type="button"
        aria-label={t(key)} title={t(key)} aria-pressed={overlay.accentColor === value} disabled={disabled}
        onClick={() => { if (overlay.accentColor !== value) save(value) }}><span style={{ backgroundColor: value }} /></button>)}
      <button className="cxu-settings-button" type="button" aria-pressed={overlay.accentColor === null} disabled={disabled}
        onClick={() => { if (overlay.accentColor !== null) save(null); else setInput('') }}>{t('settings.computer.accentDefault')}</button>
    </div>
    <form className="cxu-settings-controls" onSubmit={event => {
      event.preventDefault()
      if (!disabled && color && color !== overlay.accentColor) save(color)
    }}>
      <label className="cxu-settings-field" htmlFor={inputId}>
        <span>{t('settings.computer.accentInput')}</span>
        <input id={inputId} className="cxu-settings-input cxu-settings-hex" dir="ltr" value={input} placeholder="#RRGGBB"
          spellCheck={false} autoComplete="off" aria-invalid={invalid || undefined} aria-describedby={invalid ? `${inputId}-error` : undefined}
          disabled={disabled} onChange={event => setInput(event.currentTarget.value)} />
      </label>
      <button className="cxu-settings-button" type="submit" disabled={disabled || !color || color === overlay.accentColor}>{t('settings.save')}</button>
    </form>
    {invalid && <p id={`${inputId}-error`} className="cxu-settings-error">{t('settings.computer.accentInvalid')}</p>}
    <p className="cxu-settings-color-preview">{t('settings.computer.accentEffective')}
      {effectiveColor ? <><span aria-hidden="true" style={{ backgroundColor: effectiveColor }} /><bdi>{effectiveColor}</bdi></> : t('settings.state.unknown')}
    </p>
  </div>
}

function SettingsSwitch({ label, checked, disabled, toggle }: { label: string; checked: boolean; disabled: boolean; toggle: () => void }) {
  return <button className="cxu-settings-switch" type="button" role="switch" aria-label={label} aria-checked={checked}
    disabled={disabled} onClick={toggle}><span aria-hidden="true" /></button>
}

function applyComputerConfig(snapshot: ComputerSettingsResponse, config: SavedSettingsConfig): ComputerSettingsResponse {
  const overlay = config.computer.overlay
  return { ...snapshot, config: { ...snapshot.config,
    appearance: config.appearance, useLocalCodexAssets: config.assets.useLocalCodexAssets,
    overlay: { ...snapshot.config.overlay, ...overlay, effectiveAccentColor: overlay.accentColor ?? snapshot.config.overlay.effectiveAccentColor },
  } }
}

const sessionAppEntries = (apps: ComputerSettingsResponse['grants']['sessionApps']) =>
  apps.map(({ id, name, sessionCount: count }) => ({ identifier: id, label: name, sessionCount: count }))

export function ComputerSettingsSection({ t: translate, locale, onConfigSaved, api = settingsApi }: SettingsSectionProps) {
  const t = settingsTranslator(locale, translate)
  const load = useCallback((signal: AbortSignal) => api.getComputerSettings(signal), [api])
  const page = useSettingsPage(load, api, applyComputerConfig, onConfigSaved, true)
  const { snapshot, busy, refreshing, refresh, save, revoke, feedback } = page
  const status = snapshot && win32Status(snapshot.permissions)
  const disabled = busy || !snapshot?.configWritable
  const revokeApp = (id: string) => { void revoke({ kind: 'app', id }) }
  const runtime = snapshot?.runtime
  const stateBadge = (key: SettingsMessageKey) => <SettingsBadge tone={key === 'settings.state.available' ? 'success'
    : key === 'settings.state.unknown' ? 'neutral' : 'warning'}>{t(key)}</SettingsBadge>

  return <div className="cxu-settings">
    <SettingsPanel title={t('settings.computer.permissions')} action={
      <button className="cxu-settings-button" type="button" disabled={refreshing || busy} onClick={refresh}>{t('settings.refresh')}</button>
    }>
      <SettingsLoadFeedback page={page} t={t} />
      {snapshot?.permissions.error && <SettingsAlert t={t} retry={refresh} disabled={refreshing || busy}>
        {t('settings.computer.permissionsError')} {snapshot.permissions.error}
      </SettingsAlert>}
      {status && <>
        <SettingsRow label={t('settings.computer.desktop')}>{stateBadge(status.desktop)}</SettingsRow>
        <SettingsRow label={t('settings.computer.capture')}>{stateBadge(status.capture)}</SettingsRow>
        <SettingsRow label={t('settings.computer.privileges')}><SettingsBadge>{t(status.privileges)}</SettingsBadge></SettingsRow>
      </>}
      {runtime?.error && <SettingsAlert t={t} retry={refresh} disabled={refreshing || busy}>
        {t('settings.computer.runtimeError')} {runtime.error}
      </SettingsAlert>}
      {runtime && <>
        <SettingsRow label="@oai/sky" detail={runtime.runtimeVersion ?? undefined}>
          <SettingsBadge tone={runtime.runtimeFound ? 'success' : 'warning'}>{t(runtime.runtimeFound ? 'settings.state.found' : 'settings.state.notFound')}</SettingsBadge>
        </SettingsRow>
        <SettingsRow label="codex.exe">
          <SettingsBadge tone={runtime.codexCliReady ? 'success' : 'warning'}>{t(runtime.codexCliReady ? 'settings.state.ready' : 'settings.state.unavailable')}</SettingsBadge>
        </SettingsRow>
        <SettingsRow label={t('settings.computer.worker')}>
          <SettingsBadge>{t(runtime.workerRunning ? 'settings.state.running' : 'settings.state.idle')}</SettingsBadge>
        </SettingsRow>
      </>}
    </SettingsPanel>
    <SettingsPanel title={t('settings.computer.stop')}>
      <p className="cxu-settings-note">{t('settings.computer.stopBefore')}<kbd>Esc</kbd>{t('settings.computer.stopAfter')}</p>
    </SettingsPanel>
    {snapshot && <>
      <SettingsPanel title={t('settings.computer.grants')}>
        <SettingsFeedback feedback={feedback} kind="revoke" t={t} />
        {!snapshot.grants.persistentAvailable && <p className="cxu-settings-note">{t('settings.persistentUnavailable')}</p>}
        <GrantList title={t('settings.computer.always')} empty={t('settings.computer.emptyApps')} t={t}
          entries={snapshot.grants.apps.map(app => ({ identifier: app.id, label: app.name }))} disabled={busy} revoke={revokeApp} />
        <GrantList title={t('settings.computer.session')} empty={t('settings.computer.emptyApps')} t={t}
          entries={sessionAppEntries(snapshot.grants.sessionApps)} disabled={busy} revoke={revokeApp} />
        {snapshot.config.allowedAppsFilter.length > 0 && <SettingsRow label={t('settings.computer.filter')}
          detail={<bdi>{snapshot.config.allowedAppsFilter.join(', ')}</bdi>} />}
      </SettingsPanel>
      <SettingsPanel title={t('settings.computer.appearance')}>
        {!snapshot.configWritable && <p className="cxu-settings-note">{t('settings.readOnly')}</p>}
        <SettingsFeedback feedback={feedback} kind="save" t={t} />
        <SettingsRow label={t('settings.computer.cardAppearance')}>
          <div className="cxu-settings-segments" role="group" aria-label={t('settings.computer.cardAppearance')}>
            {(['codex', 'host'] as const).map(value => <button key={value} className="cxu-settings-button" type="button"
              aria-pressed={snapshot.config.appearance === value} disabled={disabled} onClick={() => {
                if (snapshot.config.appearance !== value) void save({ appearance: value })
              }}>{value === 'codex' ? 'Codex' : t('settings.computer.hostAppearance')}</button>)}
          </div>
        </SettingsRow>
        <SettingsRow label={t('settings.computer.overlay')}>
          <SettingsSwitch label={t('settings.computer.overlay')} checked={snapshot.config.overlay.enabled} disabled={disabled}
            toggle={() => { void save({ computer: { overlay: { enabled: !snapshot.config.overlay.enabled } } }) }} />
        </SettingsRow>
        <AccentControls key={snapshot.config.overlay.accentColor ?? ''} overlay={snapshot.config.overlay} disabled={disabled} t={t}
          save={accentColor => { void save({ computer: { overlay: { accentColor } } }) }} />
        <SettingsRow label={t('settings.computer.localAssets')} detail={t('settings.computer.localAssetsHelp')}>
          <SettingsSwitch label={t('settings.computer.localAssets')} checked={snapshot.config.useLocalCodexAssets} disabled={disabled}
            toggle={() => { void save({ assets: { useLocalCodexAssets: !snapshot.config.useLocalCodexAssets } }) }} />
        </SettingsRow>
      </SettingsPanel>
    </>}
  </div>
}

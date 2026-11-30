import { useCallback, useId, useState } from 'react'
import { settingsApi, type BrowserDiagnosticEntry, type BrowserSettingsResponse, type SavedSettingsConfig } from './api'
import { GrantList, RevokeButton, SettingsAlert, SettingsBadge, SettingsFeedback, SettingsLoadFeedback, SettingsPanel,
  SettingsRow, useSettingsPage, type SettingsSectionProps } from './ComputerSettingsSection'
import { sessionCount, settingsTranslator, type SettingsTranslator } from './messages'

const backends = ['chrome', 'edge', 'chrome,edge', 'custom'] as const

// Keep the same normalization as the Host config, including extension-defined backend names.
export function normalizeBrowserBackends(value: string) {
  return value.split(',').map(backend => backend.trim()).filter(backend => backend && backend.toLowerCase() !== 'iab').join(',')
}

function BackendControls({ value, disabled, t, save }: {
  value: string; disabled: boolean; t: SettingsTranslator; save: (value: string) => void
}) {
  const id = useId()
  const [choice, setChoice] = useState<typeof backends[number]>(() => backends.find(option => option !== 'custom' && option === value) ?? 'custom')
  const [custom, setCustom] = useState(value)
  const next = choice === 'custom' ? normalizeBrowserBackends(custom) : choice
  return <form className="cxu-settings-group" onSubmit={event => {
    event.preventDefault()
    if (!disabled && next !== value) save(next)
  }}>
    <fieldset className="cxu-settings-options" aria-label={t('settings.browser.backend')}>
      {backends.map(option => <label key={option}>
        <input type="radio" name={`${id}-backend`} value={option} checked={choice === option} disabled={disabled}
          onChange={() => {
            if (option === 'custom' && choice !== 'custom') setCustom(choice)
            setChoice(option)
          }} />
        <span>{t(`settings.browser.backend.${option}`)}</span>
      </label>)}
    </fieldset>
    {choice === 'custom' && <>
      <label className="cxu-settings-field" htmlFor={`${id}-custom`}>
        <span>{t('settings.browser.backend.input')}</span>
        <input id={`${id}-custom`} className="cxu-settings-input" dir="ltr" value={custom} aria-describedby={`${id}-hint`}
          spellCheck={false} autoComplete="off" disabled={disabled} onChange={event => setCustom(event.currentTarget.value)} />
      </label>
      <p id={`${id}-hint`}>{t('settings.browser.backend.iab')}</p>
    </>}
    <div className="cxu-settings-controls">
      <button type="submit" className="cxu-settings-button" disabled={disabled || next === value}>{t('settings.save')}</button>
    </div>
  </form>
}

function BrowserDiagnostic({ browser, t }: { browser: BrowserDiagnosticEntry; t: SettingsTranslator }) {
  const native = browser.nativeHost
  const suggestion = !browser.installed ? 'settings.browser.diagnostic.installBrowser'
    : !native.valid ? 'settings.browser.diagnostic.nativeHost'
      : browser.extensions.length === 0 ? 'settings.browser.diagnostic.installExtension'
        : browser.extensions.every(extension => extension.enabled === false) ? 'settings.browser.diagnostic.enableExtension' : null
  return <SettingsPanel title={browser.displayName}>
    <SettingsRow label={t('settings.browser.installation')}>
      <div className="cxu-settings-controls">
        <SettingsBadge tone={browser.installed ? 'neutral' : 'warning'}>{t(browser.installed ? 'settings.browser.installed' : 'settings.browser.notInstalled')}</SettingsBadge>
        {browser.installed && <SettingsBadge tone={browser.ready ? 'success' : 'warning'}>{t(browser.ready ? 'settings.state.ready' : 'settings.state.unavailable')}</SettingsBadge>}
      </div>
    </SettingsRow>
    <SettingsRow label={t('settings.browser.nativeHost')} detail={<>
      <bdi>com.openai.codexextension</bdi>{native.viaChromeFallback && ` · ${t('settings.browser.nativeHost.fallback')}`}
    </>}>
      <SettingsBadge tone={native.valid ? 'success' : 'warning'}>{t(native.valid ? 'settings.browser.nativeHost.valid'
        : native.registered ? 'settings.browser.nativeHost.invalid' : 'settings.browser.nativeHost.missing')}</SettingsBadge>
    </SettingsRow>
    <div className="cxu-settings-group">
      <h4>{t('settings.browser.extensions')}</h4>
      {browser.extensions.length === 0 ? <p>{t('settings.browser.extensions.empty')}</p> : <ul className="cxu-settings-list">
        {browser.extensions.map((extension, index) => <li key={`${extension.id}-${extension.profileName}-${index}`}>
          <SettingsRow label={<bdi>{extension.label}</bdi>} detail={t('settings.browser.extensionDetail', {
            profile: extension.profileName, version: extension.version === 'unknown' ? t('settings.state.unknown') : extension.version,
          })}>
            <SettingsBadge tone={extension.enabled === true ? 'success' : extension.enabled === false ? 'warning' : 'neutral'}>
              {t(extension.enabled === null ? 'settings.state.unknown'
                : extension.enabled ? 'settings.browser.extensionEnabled' : 'settings.browser.extensionDisabled')}
            </SettingsBadge>
          </SettingsRow>
        </li>)}
      </ul>}
    </div>
    {suggestion && <p className="cxu-settings-note">{t(suggestion)}</p>}
    {(browser.diagnostic || native.error) && <details className="cxu-settings-details">
      <summary>{t('settings.browser.diagnostic.details')}</summary>
      {browser.diagnostic && <p>{browser.diagnostic}</p>}
      {native.error && !browser.diagnostic.includes(native.error) && <p>{native.error}</p>}
    </details>}
  </SettingsPanel>
}

function applyBrowserConfig(snapshot: BrowserSettingsResponse, config: SavedSettingsConfig): BrowserSettingsResponse {
  return { ...snapshot, config: { ...snapshot.config, availableBackends: config.browser.availableBackends } }
}

export function BrowserSettingsSection({ t: translate, locale, onConfigSaved, api = settingsApi }: SettingsSectionProps) {
  const t = settingsTranslator(locale, translate)
  const load = useCallback((signal: AbortSignal) => api.getBrowserSettings(signal), [api])
  const page = useSettingsPage(load, api, applyBrowserConfig, onConfigSaved)
  const { snapshot, busy, refreshing, refresh, save, revoke, feedback } = page
  const diagnostics = snapshot?.diagnostics
  const access = snapshot?.grants.browserAccess
  const revokeSite = (origin: string) => { void revoke({ kind: 'site', origin }) }

  return <div className="cxu-settings">
    {snapshot && <SettingsPanel title={t('settings.browser.backend')}>
      {!snapshot.configWritable && <p className="cxu-settings-note">{t('settings.readOnly')}</p>}
      <SettingsFeedback feedback={feedback} kind="save" t={t} />
      <BackendControls key={snapshot.config.availableBackends} value={snapshot.config.availableBackends} disabled={busy || !snapshot.configWritable}
        t={t} save={availableBackends => { void save({ browser: { availableBackends } }) }} />
    </SettingsPanel>}
    <SettingsPanel title={t('settings.browser.diagnostics')} action={
      <button className="cxu-settings-button" type="button" disabled={refreshing || busy} onClick={refresh}>{t('settings.refresh')}</button>
    }>
      <SettingsLoadFeedback page={page} t={t} />
      {diagnostics?.runtimeError && <SettingsAlert t={t} retry={refresh} disabled={refreshing || busy}>
        {t('settings.browser.runtimeError')} {diagnostics.runtimeError}
      </SettingsAlert>}
      {diagnostics && <>
        <SettingsRow label="@oai/browser-desktop" detail={diagnostics.runtimeVersion ?? undefined}>
          <SettingsBadge tone={diagnostics.runtimeFound ? 'success' : 'warning'}>{t(diagnostics.runtimeFound ? 'settings.state.found' : 'settings.state.notFound')}</SettingsBadge>
        </SettingsRow>
        <SettingsRow label={t('settings.browser.codexVersion')}><bdi>{diagnostics.codexAppVersion ?? t('settings.state.unknown')}</bdi></SettingsRow>
        <SettingsRow label={t('settings.browser.pipes')}>{diagnostics.activeExtensionPipes.length}</SettingsRow>
        <SettingsRow label={t('settings.browser.workers')}>{diagnostics.workerActiveSessions}</SettingsRow>
      </>}
    </SettingsPanel>
    {diagnostics && <div className="cxu-settings-diagnostics">
      <BrowserDiagnostic browser={diagnostics.browsers.edge} t={t} />
      <BrowserDiagnostic browser={diagnostics.browsers.chrome} t={t} />
    </div>}
    {snapshot && access && <SettingsPanel title={t('settings.browser.grants')}>
      <SettingsFeedback feedback={feedback} kind="revoke" t={t} />
      {!snapshot.grants.persistentAvailable && <p className="cxu-settings-note">{t('settings.persistentUnavailable')}</p>}
      <SettingsRow label={t('settings.browser.access')} detail={sessionCount(t, access.activeSessions)}>
        <div className="cxu-settings-controls">
          <SettingsBadge tone={access.always ? 'success' : 'neutral'}>{t(access.always ? 'settings.browser.access.always' : 'settings.browser.access.notAlways')}</SettingsBadge>
          <RevokeButton t={t} target={t('settings.browser.access')} disabled={busy || (!access.always && access.activeSessions === 0)}
            onClick={() => { void revoke({ kind: 'browserAccess' }) }} />
        </div>
      </SettingsRow>
      <GrantList title={t('settings.browser.always')} empty={t('settings.browser.emptySites')} t={t}
        entries={snapshot.grants.sites.map(site => ({ identifier: site.origin, label: site.label }))} disabled={busy} revoke={revokeSite} />
      <GrantList title={t('settings.browser.session')} empty={t('settings.browser.emptySites')} t={t}
        entries={snapshot.grants.sessionSites.map(site => ({ identifier: site.origin, label: site.label, sessionCount: site.sessionCount }))}
        disabled={busy} revoke={revokeSite} />
    </SettingsPanel>}
  </div>
}

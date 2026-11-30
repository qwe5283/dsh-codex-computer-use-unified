import type { Appearance } from '../ui-bridge'

export interface ComputerSettingsResponse {
  version: 1
  config: {
    appearance: Appearance
    useLocalCodexAssets: boolean
    overlay: {
      enabled: boolean
      accentColor: string | null
      effectiveAccentColor: string
      locale: string | null
      effectiveLocale: string
      direction: 'ltr' | 'rtl'
    }
    allowedAppsFilter: string[]
  }
  configWritable: boolean
  permissions: {
    platform: string
    sessionLocked: boolean | null
    captureAvailable: boolean
    elevated: boolean
    checkedAt: number
    error: string | null
  }
  runtime: {
    runtimeFound: boolean
    runtimeVersion: string | null
    codexCliReady: boolean
    workerRunning: boolean
    error: string | null
  }
  grants: Pick<SettingsGrants, 'persistentAvailable' | 'apps' | 'sessionApps'>
}

export interface BrowserDiagnosticEntry {
  key: 'edge' | 'chrome'
  displayName: string
  installed: boolean
  ready: boolean
  diagnostic: string
  nativeHost: { registered: boolean; valid: boolean; viaChromeFallback?: boolean; error: string | null }
  extensions: Array<{ id: string; label: string; profileName: string; version: string; enabled: boolean | null }>
}

export interface BrowserSettingsResponse {
  version: 1
  config: { availableBackends: string; timeoutMs: number; approvalTimeoutMs: number }
  configWritable: boolean
  diagnostics: {
    runtimeFound: boolean
    runtimeVersion: string | null
    runtimeError: string | null
    codexAppVersion: string | null
    readyBrowsers: string[]
    activeExtensionPipes: string[]
    browsers: { edge: BrowserDiagnosticEntry; chrome: BrowserDiagnosticEntry }
    workerActiveSessions: number
  }
  grants: Pick<SettingsGrants, 'persistentAvailable' | 'sites' | 'sessionSites' | 'browserAccess'>
}

export interface SettingsGrants {
  persistentAvailable: boolean
  apps: Array<{ id: string; name: string; scope: 'always'; grantedAt: number; revoked: number }>
  sessionApps: Array<{ id: string; name: string; scope: 'session'; sessionCount: number }>
  sites: Array<{ origin: string; label: string; scope: 'always'; grantedAt: number; revoked: number }>
  sessionSites: Array<{ origin: string; label: string; scope: 'session'; sessionCount: number }>
  browserAccess: { always: boolean; grantedAt: number | null; activeSessions: number; revoked: number }
}

export interface SavedSettingsConfig {
  appearance: Appearance
  assets: { useLocalCodexAssets: boolean }
  computer: { overlay: { enabled: boolean; accentColor: string | null } }
  browser: { availableBackends: string }
}

export interface SettingsConfigPatch {
  appearance?: Appearance
  assets?: Partial<SavedSettingsConfig['assets']>
  computer?: { overlay?: Partial<SavedSettingsConfig['computer']['overlay']> }
  browser?: Partial<SavedSettingsConfig['browser']>
}

export type RevokeSettingsGrant = { kind: 'app'; id: string } | { kind: 'site'; origin: string } | { kind: 'browserAccess' }

export interface SettingsApi {
  getComputerSettings(signal?: AbortSignal): Promise<ComputerSettingsResponse>
  getBrowserSettings(signal?: AbortSignal): Promise<BrowserSettingsResponse>
  saveConfig(patch: SettingsConfigPatch): Promise<{ ok: true; config: SavedSettingsConfig }>
  revokeGrant(grant: RevokeSettingsGrant): Promise<{ ok: true; grants: SettingsGrants }>
}

const httpErrors: Record<number, string> = {
  400: 'The host rejected an invalid value.',
  409: 'A higher-priority configuration layer overrides this setting.',
  503: 'The current profile does not allow configuration changes.',
}

export class SettingsApiError extends Error {
  constructor(public readonly status: number, public readonly code: string, public readonly detail?: string, message?: string) {
    const description = message ?? httpErrors[status] ?? `Settings request failed (HTTP ${status}).`
    super(detail && detail !== description ? `${description} ${detail}` : description)
    this.name = 'SettingsApiError'
  }
}

function retryDelay(signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal?.throwIfAborted()
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancel)
      resolve()
    }, 250)
    function cancel() {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    signal?.addEventListener('abort', cancel, { once: true })
  })
}

export function createSettingsApi({ fetchImpl, baseUri }: { fetchImpl?: typeof fetch; baseUri?: string } = {}): SettingsApi {
  async function request(path: string, body?: SettingsConfigPatch | RevokeSettingsGrant, signal?: AbortSignal) {
    const url = new URL(`cxu/settings/${path}/v1`, baseUri ?? document.baseURI)
    const init: RequestInit = { method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', signal }
    if (body !== undefined) {
      init.headers = { 'Content-Type': 'application/json' }
      init.body = JSON.stringify(body)
    }
    signal?.throwIfAborted()
    let response: Response
    try {
      response = await (fetchImpl ?? fetch)(url, init)
    } catch (error) {
      signal?.throwIfAborted()
      throw new SettingsApiError(0, 'NETWORK_ERROR', error instanceof Error ? error.message : undefined, 'The host could not be reached.')
    }
    const data = await response.json().catch(() => null)
    signal?.throwIfAborted()
    if (response.status !== 200 || data?.ok === false) {
      throw new SettingsApiError(response.status, typeof data?.code === 'string' ? data.code : `HTTP_${response.status}`,
        typeof data?.error === 'string' ? data.error : undefined)
    }
    return data
  }

  function unexpectedResponse() {
    return new SettingsApiError(200, 'INVALID_RESPONSE', undefined, 'The host returned an unexpected settings response.')
  }

  async function read<T>(path: 'computer' | 'browser', signal?: AbortSignal): Promise<T> {
    for (let retry = 0; ; retry++) {
      try {
        const data = await request(path, undefined, signal)
        if (data?.version !== 1) throw unexpectedResponse()
        return data
      } catch (error) {
        if (retry === 3 || !(error instanceof SettingsApiError) || (error.status !== 404 && error.code !== 'NETWORK_ERROR')) throw error
        await retryDelay(signal)
      }
    }
  }

  return {
    getComputerSettings: signal => read<ComputerSettingsResponse>('computer', signal),
    getBrowserSettings: signal => read<BrowserSettingsResponse>('browser', signal),
    async saveConfig(patch) {
      const data = await request('config', patch)
      if (data?.ok !== true || !data.config) throw unexpectedResponse()
      return data
    },
    async revokeGrant(grant) {
      const data = await request('grants/revoke', grant)
      if (data?.ok !== true || !data.grants) throw unexpectedResponse()
      return data
    },
  }
}

export const settingsApi = createSettingsApi()

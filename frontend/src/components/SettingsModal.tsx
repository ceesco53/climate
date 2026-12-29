import { useEffect, useRef, useState } from 'react'
import clsx from 'clsx'
import { format, parseISO } from 'date-fns'
import {
  discoverGoveeDevices, errorText, fetchAuthStatus, fetchConfigStatus, fetchDevices, fetchHouseStatus, saveConfig,
  sendTestNotification, setAutoCorrect,
} from '../api'
import type { ConfigStatus, GoveeDiscoverDevice, Reading } from '../types'

interface Props {
  onClose: () => void
  onConfigSaved: () => void
}

function StatusDot({ on }: { on: boolean }) {
  return (
    <span
      className={clsx(
        'inline-block w-2 h-2 rounded-full',
        on ? 'bg-emerald-400' : 'bg-red-500'
      )}
    />
  )
}

function Field({
  label,
  value,
  onChange,
  type = 'text',
  placeholder,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  type?: string
  placeholder?: string
}) {
  const [show, setShow] = useState(false)
  const isSecret = type === 'password'
  return (
    <div className="space-y-1">
      <label className="block text-xs text-slate-400">{label}</label>
      <div className="flex">
        <input
          type={isSecret && !show ? 'password' : 'text'}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          className="flex-1 bg-surface border border-surface-border rounded-l px-3 py-1.5 text-sm text-slate-200 placeholder-slate-600 focus:outline-none focus:border-indigo-500 font-mono"
        />
        {isSecret && (
          <button
            type="button"
            onClick={() => setShow((s) => !s)}
            className="px-2.5 border border-l-0 border-surface-border rounded-r text-slate-500 hover:text-slate-300 text-xs"
          >
            {show ? 'hide' : 'show'}
          </button>
        )}
      </div>
    </div>
  )
}

export function SettingsModal({ onClose, onConfigSaved }: Props) {
  const [configStatus, setConfigStatus] = useState<ConfigStatus | null>(null)
  const [devices, setDevices] = useState<Reading[]>([])

  // Credential form
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const [projectId, setProjectId] = useState('')
  const [credSaving, setCredSaving] = useState(false)
  const [credError, setCredError] = useState<string | null>(null)
  const [credSaved, setCredSaved] = useState(false)

  // Device assignment form
  const [upstairsId, setUpstairsId] = useState('')
  const [downstairsId, setDownstairsId] = useState('')
  const [deviceSaving, setDeviceSaving] = useState(false)
  const [deviceError, setDeviceError] = useState<string | null>(null)
  const [deviceSaved, setDeviceSaved] = useState(false)

  const [tokenExpiresAt, setTokenExpiresAt] = useState<string | null>(null)

  // Automatic mode correction; null until loaded
  const [autoCorrect, setAutoCorrectState] = useState<boolean | null>(null)
  const [autoSaving, setAutoSaving] = useState(false)
  const [autoError, setAutoError] = useState<string | null>(null)

  // Kestrel form
  const [kestrelUrl, setKestrelUrl] = useState('')
  const [kestrelBusy, setKestrelBusy] = useState(false)
  const [kestrelError, setKestrelError] = useState<string | null>(null)
  const [kestrelNote, setKestrelNote] = useState<string | null>(null)

  // Discord form
  const [discordUrl, setDiscordUrl] = useState('')
  const [discordSaving, setDiscordSaving] = useState(false)
  const [discordError, setDiscordError] = useState<string | null>(null)
  const [discordSaved, setDiscordSaved] = useState(false)

  // Govee form
  const [goveeKey, setGoveeKey] = useState('')
  const [goveeKeySaving, setGoveeKeySaving] = useState(false)
  const [goveeKeyError, setGoveeKeyError] = useState<string | null>(null)
  const [goveeKeysaved, setGoveeKeysSaved] = useState(false)
  const [goveeDevices, setGoveeDevices] = useState<GoveeDiscoverDevice[]>([])
  const [goveeDiscovering, setGoveeDiscovering] = useState(false)
  const [goveeLabels, setGoveeLabels] = useState<Record<string, string>>({})
  const [goveeSelected, setGoveeSelected] = useState<Set<string>>(new Set())
  const [goveeLabelSaving, setGoveeLabelSaving] = useState(false)
  const [goveeLabelSaved, setGoveeLabelSaved] = useState(false)
  const [goveeLabelError, setGoveeLabelError] = useState<string | null>(null)

  const overlayRef = useRef<HTMLDivElement>(null)

  const reload = async () => {
    const status = await fetchConfigStatus()
    setConfigStatus(status)
    fetchHouseStatus().then((h) => setAutoCorrectState(h.auto_correct)).catch(() => setAutoError('Could not load this setting.'))
    fetchAuthStatus().then((a) => setTokenExpiresAt(a.token_expires_at ?? null)).catch(() => {})
    try {
      const res = await fetchDevices()
      setDevices(res.devices)
    } catch {
      // Not authenticated yet — ignore
    }
    if (status.govee_api_key) {
      handleGoveeDiscover()
    }
  }

  const handleGoveeDiscover = async () => {
    setGoveeDiscovering(true)
    try {
      const found = await discoverGoveeDevices()
      setGoveeDevices(found)
      setGoveeLabels((prev) => {
        const next = { ...prev }
        for (const d of found) {
          if (!next[d.device_id]) next[d.device_id] = d.device_name
        }
        return next
      })
    } catch {
      // ignore
    } finally {
      setGoveeDiscovering(false)
    }
  }

  const toggleGoveeDevice = (id: string) => {
    setGoveeSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  useEffect(() => {
    reload()
  }, [])

  const handleCredSave = async () => {
    setCredSaving(true)
    setCredError(null)
    setCredSaved(false)
    try {
      const payload: Record<string, string> = {}
      if (clientId.trim()) payload.google_client_id = clientId.trim()
      if (clientSecret.trim()) payload.google_client_secret = clientSecret.trim()
      if (projectId.trim()) payload.sdm_project_id = projectId.trim()
      await saveConfig(payload)
      setCredSaved(true)
      setClientId('')
      setClientSecret('')
      setProjectId('')
      await reload()
      onConfigSaved()
    } catch (e) {
      setCredError(e instanceof Error ? e.message : 'Save failed')
    } finally {
      setCredSaving(false)
    }
  }

  const handleDeviceSave = async () => {
    setDeviceSaving(true)
    setDeviceError(null)
    setDeviceSaved(false)
    try {
      await saveConfig({ upstairs_device_id: upstairsId, downstairs_device_id: downstairsId })
      setDeviceSaved(true)
      await reload()
      onConfigSaved()
    } catch (e) {
      setDeviceError(e instanceof Error ? e.message : 'Save failed')
    } finally {
      setDeviceSaving(false)
    }
  }

  const handleGoveeKeySave = async () => {
    setGoveeKeySaving(true)
    setGoveeKeyError(null)
    setGoveeKeysSaved(false)
    try {
      await saveConfig({ govee_api_key: goveeKey.trim() })
      setGoveeKeysSaved(true)
      setGoveeKey('')
      await reload()
    } catch (e) {
      setGoveeKeyError(e instanceof Error ? e.message : 'Save failed')
    } finally {
      setGoveeKeySaving(false)
    }
  }

  const handleGoveeLabelSave = async () => {
    setGoveeLabelSaving(true)
    setGoveeLabelError(null)
    setGoveeLabelSaved(false)
    try {
      await saveConfig({
        govee_device_labels: JSON.stringify(goveeLabels),
        govee_selected_devices: JSON.stringify([...goveeSelected]),
      })
      setGoveeLabelSaved(true)
      onConfigSaved()
    } catch (e) {
      setGoveeLabelError(e instanceof Error ? e.message : 'Save failed')
    } finally {
      setGoveeLabelSaving(false)
    }
  }

  const handleAutoCorrect = async () => {
    const next = !autoCorrect
    setAutoSaving(true)
    setAutoError(null)
    try {
      await setAutoCorrect(next)
      setAutoCorrectState(next)
      onConfigSaved()
    } catch (e) {
      setAutoError(errorText(e, 'The setting could not be saved.'))
    } finally {
      setAutoSaving(false)
    }
  }

  const runKestrel = async (action: () => Promise<void>, note: string, fallback: string) => {
    setKestrelBusy(true)
    setKestrelError(null)
    setKestrelNote(null)
    try {
      await action()
      setKestrelNote(note)
    } catch (e) {
      setKestrelError(errorText(e, fallback))
    } finally {
      setKestrelBusy(false)
    }
  }
  const handleKestrelSave = () => runKestrel(async () => {
    await saveConfig({ kestrel_webhook_url: kestrelUrl.trim() })
    setKestrelUrl('')
    await reload()
  }, 'Saved.', 'Save failed')
  const handleNotifyTest = () => runKestrel(sendTestNotification, 'Test sent.', 'The test could not be sent.')

  const handleDiscordSave = async () => {
    setDiscordSaving(true)
    setDiscordError(null)
    setDiscordSaved(false)
    try {
      await saveConfig({ discord_webhook_url: discordUrl.trim() })
      setDiscordSaved(true)
      setDiscordUrl('')
      await reload()
    } catch (e) {
      setDiscordError(e instanceof Error ? e.message : 'Save failed')
    } finally {
      setDiscordSaving(false)
    }
  }

  const credentialsConfigured =
    configStatus?.google_client_id && configStatus.google_client_secret && configStatus.sdm_project_id

  return (
    <div
      ref={overlayRef}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-2 sm:px-4"
      onClick={(e) => e.target === overlayRef.current && onClose()}
    >
      <div className="bg-surface-card border border-surface-border rounded-xl w-full max-w-lg shadow-2xl overflow-y-auto max-h-[90dvh]">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-surface-border">
          <h2 className="font-semibold text-slate-100">Settings</h2>
          <button onClick={onClose} aria-label="Close settings" className="w-11 h-11 -my-2 -mr-3 text-slate-400 hover:text-slate-200 text-lg leading-none">
            ✕
          </button>
        </div>

        <div className="px-5 py-4 space-y-7">
          {/* ── Section 1: Google credentials ───────────────────────────── */}
          <section className="space-y-3">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-slate-300">Google Credentials</h3>
              {configStatus && (
                <div className="flex gap-1.5 items-center">
                  <StatusDot on={configStatus.google_client_id} />
                  <StatusDot on={configStatus.google_client_secret} />
                  <StatusDot on={configStatus.sdm_project_id} />
                </div>
              )}
            </div>
            <p className="text-xs text-slate-500">
              Values are write-only — they are stored in the database and never returned by the API.
              Leave a field blank to keep the existing value.
            </p>
            <Field
              label="Google Client ID"
              value={clientId}
              onChange={setClientId}
              placeholder={configStatus?.google_client_id ? '(already set — enter to replace)' : 'xxxxxx.apps.googleusercontent.com'}
            />
            <Field
              label="Google Client Secret"
              value={clientSecret}
              onChange={setClientSecret}
              type="password"
              placeholder={configStatus?.google_client_secret ? '(already set — enter to replace)' : 'GOCSPX-…'}
            />
            <Field
              label="SDM Project ID"
              value={projectId}
              onChange={setProjectId}
              placeholder={configStatus?.sdm_project_id ? '(already set — enter to replace)' : 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx'}
            />
            {credError && <p className="text-xs text-red-400">{credError}</p>}
            {credSaved && <p className="text-xs text-emerald-400">Saved.</p>}
            <button
              onClick={handleCredSave}
              disabled={credSaving || (!clientId && !clientSecret && !projectId)}
              className="px-4 py-2.5 sm:py-1.5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-sm font-medium rounded transition-colors"
            >
              {credSaving ? 'Saving…' : 'Save credentials'}
            </button>
          </section>

          {/* ── Section 2: OAuth ─────────────────────────────────────────── */}
          <section className="space-y-3">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-slate-300">Nest Authorization</h3>
              {configStatus && <StatusDot on={configStatus.google_refresh_token} />}
            </div>
            {configStatus?.google_refresh_token ? (
              <p className="text-xs text-emerald-400">Connected — Google account authorized.
                {tokenExpiresAt && ` Expected to expire ${format(parseISO(tokenExpiresAt), 'EEE, MMM d, h:mm a')}.`}
              </p>
            ) : (
              <p className="text-xs text-slate-500">
                After saving credentials above, authorize access to your Nest thermostats.
              </p>
            )}
            <a
              href="/api/auth/start"
              className={clsx(
                'inline-block px-4 py-2.5 sm:py-1.5 text-sm font-medium rounded transition-colors',
                credentialsConfigured
                  ? 'bg-indigo-600 hover:bg-indigo-500 text-white'
                  : 'bg-slate-700 text-slate-500 pointer-events-none'
              )}
            >
              {configStatus?.google_refresh_token ? 'Re-authorize Google Nest' : 'Connect Google Nest →'}
            </a>
          </section>

          {/* ── Section 3: Thermostat assignment ─────────────────────────── */}
          <section className="space-y-3">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-slate-300">Thermostat Labels</h3>
              {configStatus && (
                <div className="flex gap-1.5 items-center">
                  <StatusDot on={configStatus.upstairs_device_id} />
                  <StatusDot on={configStatus.downstairs_device_id} />
                </div>
              )}
            </div>
            {devices.length === 0 ? (
              <p className="text-xs text-slate-500">
                Authorize Google Nest first to see your thermostats here.
              </p>
            ) : (
              <>
                <p className="text-xs text-slate-500">
                  Assign which thermostat is upstairs and which is downstairs.
                </p>
                <div className="space-y-2">
                  <div className="space-y-1">
                    <label className="block text-xs text-slate-400">Upstairs thermostat</label>
                    <select
                      value={upstairsId}
                      onChange={(e) => setUpstairsId(e.target.value)}
                      className="w-full bg-surface border border-surface-border rounded px-3 py-1.5 text-sm text-slate-200 focus:outline-none focus:border-indigo-500"
                    >
                      <option value="">— select —</option>
                      {devices.map((d) => (
                        <option key={d.device_id} value={d.device_id}>
                          {d.display_name} ({d.device_id.slice(-6)})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs text-slate-400">Downstairs thermostat</label>
                    <select
                      value={downstairsId}
                      onChange={(e) => setDownstairsId(e.target.value)}
                      className="w-full bg-surface border border-surface-border rounded px-3 py-1.5 text-sm text-slate-200 focus:outline-none focus:border-indigo-500"
                    >
                      <option value="">— select —</option>
                      {devices.map((d) => (
                        <option key={d.device_id} value={d.device_id}>
                          {d.display_name} ({d.device_id.slice(-6)})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                {deviceError && <p className="text-xs text-red-400">{deviceError}</p>}
                {deviceSaved && <p className="text-xs text-emerald-400">Saved.</p>}
                <button
                  onClick={handleDeviceSave}
                  disabled={deviceSaving || !upstairsId || !downstairsId}
                  className="px-4 py-2.5 sm:py-1.5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-sm font-medium rounded transition-colors"
                >
                  {deviceSaving ? 'Saving…' : 'Save labels'}
                </button>
              </>
            )}
          </section>

          {/* ── Automatic mode correction ─────────────────────────────── */}
          <section className="space-y-2">
            <div className="flex items-center justify-between gap-4">
              <h3 id="auto-correct-label" className="text-sm font-semibold text-slate-300">Automatic mode correction</h3>
              <button
                role="switch"
                aria-checked={autoCorrect === true}
                aria-labelledby="auto-correct-label"
                onClick={handleAutoCorrect}
                disabled={autoCorrect === null || autoSaving}
                className="flex items-center gap-2 min-h-[44px] disabled:opacity-50"
              >
                <span className="text-sm text-slate-300">{autoCorrect === null ? '—' : autoCorrect ? 'On' : 'Off'}</span>
                <span className={clsx('w-12 h-7 rounded-full p-1 transition-colors', autoCorrect ? 'bg-emerald-600' : 'bg-slate-600')}>
                  <span className={clsx('block w-5 h-5 rounded-full bg-white transition-transform', autoCorrect && 'translate-x-5')} />
                </span>
              </button>
            </div>
            <p className="text-xs text-slate-400">
              Changes a floor's mode when the two could work against each other. When off, you still see the
              conflict and can fix it with one tap.
            </p>
            {autoError && <p className="text-xs text-red-400" role="alert">{autoError}</p>}
          </section>

          {/* ── Section 4: Notifications ─────────────────────────────── */}
          <section className="space-y-3">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-slate-300">Notifications</h3>
              {configStatus && <StatusDot on={configStatus.kestrel_webhook_url || configStatus.discord_webhook_url} />}
            </div>
            <p className="text-xs text-slate-500">
              Get a message a day before the Google Nest sign-in expires, and again if it does. In Kestrel, open
              Webhooks, add one that targets RemindMe, and paste its URL here.
            </p>
            <Field
              label="Kestrel Webhook URL"
              value={kestrelUrl}
              onChange={setKestrelUrl}
              type="password"
              placeholder={configStatus?.kestrel_webhook_url ? '(already set — enter to replace)' : 'https://…/api/hooks/whk_…'}
            />
            {kestrelError && <p className="text-xs text-red-400" role="alert">{kestrelError}</p>}
            {kestrelNote && <p className="text-xs text-emerald-400" role="status">{kestrelNote}</p>}
            <div className="flex gap-2">
              <button
                onClick={handleKestrelSave}
                disabled={kestrelBusy || !kestrelUrl.trim()}
                className="px-4 py-2.5 sm:py-1.5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-sm font-medium rounded transition-colors"
              >
                Save webhook
              </button>
              <button
                onClick={handleNotifyTest}
                disabled={kestrelBusy || !(configStatus?.kestrel_webhook_url || configStatus?.discord_webhook_url)}
                className="px-4 py-2.5 sm:py-1.5 border border-surface-border hover:bg-surface-border disabled:opacity-40 text-slate-200 text-sm font-medium rounded transition-colors"
              >
                Send test
              </button>
            </div>
            <p className="text-xs text-slate-500">Discord is used if Kestrel isn't set or can't be reached.</p>
            <Field
              label="Discord Webhook URL"
              value={discordUrl}
              onChange={setDiscordUrl}
              type="password"
              placeholder={configStatus?.discord_webhook_url ? '(already set — enter to replace)' : 'https://discord.com/api/webhooks/…'}
            />
            {discordError && <p className="text-xs text-red-400">{discordError}</p>}
            {discordSaved && <p className="text-xs text-emerald-400">Saved.</p>}
            <button
              onClick={handleDiscordSave}
              disabled={discordSaving || !discordUrl.trim()}
              className="px-4 py-2.5 sm:py-1.5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-sm font-medium rounded transition-colors"
            >
              {discordSaving ? 'Saving…' : 'Save Discord webhook'}
            </button>
          </section>

          {/* ── Section 5: Govee Hygrometers ──────────────────────────── */}
          <section className="space-y-3">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-slate-300">Govee Hygrometers</h3>
              {configStatus && <StatusDot on={configStatus.govee_api_key} />}
            </div>
            <Field
              label="Govee API Key"
              value={goveeKey}
              onChange={setGoveeKey}
              type="password"
              placeholder={configStatus?.govee_api_key ? '(already set — enter to replace)' : 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx'}
            />
            {goveeKeyError && <p className="text-xs text-red-400">{goveeKeyError}</p>}
            {goveeKeysaved && <p className="text-xs text-emerald-400">Saved.</p>}
            <button
              onClick={handleGoveeKeySave}
              disabled={goveeKeySaving || !goveeKey.trim()}
              className="px-4 py-2.5 sm:py-1.5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-sm font-medium rounded transition-colors"
            >
              {goveeKeySaving ? 'Saving…' : 'Save API key'}
            </button>

            {configStatus?.govee_api_key && (
              <div className="space-y-3 pt-1">
                <div className="flex items-center gap-3">
                  <p className="text-xs text-slate-400">Device labels</p>
                  <button
                    onClick={handleGoveeDiscover}
                    disabled={goveeDiscovering}
                    className="text-xs text-indigo-400 hover:text-indigo-300 disabled:opacity-50"
                  >
                    {goveeDiscovering ? 'Discovering…' : '↻ Refresh devices'}
                  </button>
                </div>
                {goveeDevices.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    No devices found — check your API key or try refreshing.
                  </p>
                ) : (
                  <>
                    <p className="text-xs text-slate-500">Check the devices to display on the dashboard.</p>
                    {goveeDevices.map((d) => {
                      const checked = goveeSelected.has(d.device_id)
                      return (
                        <div key={d.device_id} className={clsx(
                          'flex items-center gap-3 p-2 rounded-lg border transition-colors',
                          checked ? 'border-indigo-600/50 bg-indigo-900/10' : 'border-surface-border'
                        )}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleGoveeDevice(d.device_id)}
                            className="w-4 h-4 accent-indigo-500 cursor-pointer flex-shrink-0"
                          />
                          <div className="flex-1 min-w-0 space-y-1">
                            <p className="text-xs text-slate-500 truncate">{d.device_id} · {d.sku}</p>
                            <input
                              type="text"
                              value={goveeLabels[d.device_id] ?? d.device_name}
                              onChange={(e) => setGoveeLabels((prev) => ({ ...prev, [d.device_id]: e.target.value }))}
                              placeholder="Display name"
                              className="w-full bg-surface border border-surface-border rounded px-2 py-1 text-sm text-slate-200 focus:outline-none focus:border-indigo-500"
                            />
                          </div>
                        </div>
                      )
                    })}
                    {goveeLabelError && <p className="text-xs text-red-400">{goveeLabelError}</p>}
                    {goveeLabelSaved && <p className="text-xs text-emerald-400">Labels saved.</p>}
                    <button
                      onClick={handleGoveeLabelSave}
                      disabled={goveeLabelSaving}
                      className="px-4 py-2.5 sm:py-1.5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-sm font-medium rounded transition-colors"
                    >
                      {goveeLabelSaving ? 'Saving…' : 'Save labels'}
                    </button>
                  </>
                )}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}

import { useCallback, useEffect, useRef, useState } from 'react'
import clsx from 'clsx'
import { format, parseISO } from 'date-fns'
import { fetchAuthStatus, fetchDevices, fetchGoveeDevices, fetchHouseStatus } from './api'
import type { AuthStatus, GoveeReading, HouseMode, HouseStatus, Reading } from './types'
import { ThermostatPanel } from './components/ThermostatPanel'
import { HouseModeControl } from './components/HouseModeControl'
import { GoveePanel } from './components/GoveePanel'
import { SettingsModal } from './components/SettingsModal'

const REFRESH_MS = 5 * 60 * 1000
// The server re-reads the thermostats 4 s after a command.
const AFTER_COMMAND_MS = 7000

function sortDevices(devices: Reading[]): Reading[] {
  const order = ['upstairs', 'downstairs']
  return [...devices].sort((a, b) => {
    const ai = order.indexOf((a.location ?? '').toLowerCase())
    const bi = order.indexOf((b.location ?? '').toLowerCase())
    if (ai === -1 && bi === -1) return a.display_name.localeCompare(b.display_name)
    if (ai === -1) return 1
    if (bi === -1) return -1
    return ai - bi
  })
}

type Tab = 'thermostats' | 'sensors'
const TABS: { id: Tab; label: string }[] = [
  { id: 'thermostats', label: 'Thermostats' },
  { id: 'sensors', label: 'Sensors' },
]

type Stage = 'loading' | 'needs-credentials' | 'needs-auth' | 'dashboard'

function stageFrom(status: AuthStatus): Stage {
  if (!status.credentials_configured) return 'needs-credentials'
  if (!status.authenticated) return 'needs-auth'
  return 'dashboard'
}

export default function App() {
  const [stage, setStage] = useState<Stage>('loading')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [devices, setDevices] = useState<Reading[]>([])
  const [goveeDevices, setGoveeDevices] = useState<GoveeReading[]>([])
  const [houseStatus, setHouseStatus] = useState<HouseStatus | null>(null)
  const [updatedAt, setUpdatedAt] = useState<string | null>(null)
  // Kept in the URL so a reload or bookmark opens the same tab.
  const [tab, setTab] = useState<Tab>(() => (window.location.hash === '#sensors' ? 'sensors' : 'thermostats'))
  const [sensorsOpened, setSensorsOpened] = useState(tab === 'sensors')
  const [error, setError] = useState<string | null>(null)
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const reloadRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const checkStatus = useCallback(async () => {
    try {
      const status = await fetchAuthStatus()
      setStage(stageFrom(status))
    } catch {
      setStage('needs-credentials')
    }
  }, [])

  const loadDevices = useCallback(async () => {
    try {
      const [nest, govee, house] = await Promise.all([fetchDevices(), fetchGoveeDevices(), fetchHouseStatus()])
      setHouseStatus(house)
      setDevices(sortDevices(nest.devices))
      setGoveeDevices(govee.devices)
      setUpdatedAt(nest.timestamp)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load devices')
    }
  }, [])

  useEffect(() => {
    checkStatus()
  }, [checkStatus])

  useEffect(() => {
    if (stage !== 'dashboard') {
      if (intervalRef.current) clearInterval(intervalRef.current)
      return
    }
    loadDevices()
    intervalRef.current = setInterval(loadDevices, REFRESH_MS)
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current)
    }
  }, [stage, loadDevices])

  useEffect(() => () => {
    if (reloadRef.current) clearTimeout(reloadRef.current)
  }, [])

  const reloadSoon = () => {
    if (reloadRef.current) clearTimeout(reloadRef.current)
    reloadRef.current = setTimeout(loadDevices, AFTER_COMMAND_MS)
  }

  // Show an accepted change straight away; reloadSoon then confirms it.
  const handleSetpoint = (deviceId: string, patch: Partial<Reading>) => {
    setDevices((ds) => ds.map((d) => (d.device_id === deviceId ? { ...d, ...patch } : d)))
    reloadSoon()
  }

  const handleHouseMode = (mode: HouseMode) => {
    setHouseStatus(null)
    setDevices((ds) => ds.map((d) => {
      if (d.location !== 'upstairs' && d.location !== 'downstairs') return d
      if (d.thermostat_mode === mode && d.eco_mode !== 'MANUAL_ECO') return d
      return { ...d, thermostat_mode: mode, eco_mode: 'OFF', heat_setpoint_c: null, cool_setpoint_c: null }
    }))
    reloadSoon()
  }

  const selectTab = (next: Tab) => {
    setTab(next)
    if (next === 'sensors') setSensorsOpened(true)
    window.history.replaceState(null, '', `#${next}`)
  }

  const handleConfigSaved = () => {
    checkStatus()
    if (stage === 'dashboard') loadDevices()
  }

  // ── Loading ────────────────────────────────────────────────────────────────
  if (stage === 'loading') {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-slate-500 text-sm animate-pulse">Loading…</div>
      </div>
    )
  }

  // ── Needs credentials ──────────────────────────────────────────────────────
  if (stage === 'needs-credentials') {
    return (
      <>
        <div className="min-h-screen flex flex-col items-center justify-center gap-6 px-4 text-center">
          <div className="space-y-1">
            <h1 className="text-2xl font-bold text-slate-100">Climate Dashboard</h1>
            <p className="text-slate-500 text-sm">Nest Learning Thermostat · Gen 4</p>
          </div>
          <p className="text-slate-400 text-sm max-w-sm">
            Enter your Google Cloud credentials to get started. They are stored only in this app's
            database — never in environment variables or k8s secrets.
          </p>
          <button
            onClick={() => setSettingsOpen(true)}
            className="px-6 py-2.5 bg-indigo-600 hover:bg-indigo-500 text-white font-semibold rounded-lg transition-colors"
          >
            Open Settings
          </button>
        </div>
        {settingsOpen && (
          <SettingsModal onClose={() => setSettingsOpen(false)} onConfigSaved={handleConfigSaved} />
        )}
      </>
    )
  }

  // ── Needs OAuth ────────────────────────────────────────────────────────────
  if (stage === 'needs-auth') {
    return (
      <>
        <div className="min-h-screen flex flex-col items-center justify-center gap-6 px-4 text-center">
          <div className="space-y-1">
            <h1 className="text-2xl font-bold text-slate-100">Climate Dashboard</h1>
            <p className="text-slate-500 text-sm">Nest Learning Thermostat · Gen 4</p>
          </div>
          <p className="text-slate-400 text-sm max-w-sm">
            Credentials saved. Now authorize access to your Nest thermostats.
          </p>
          <a
            href="/api/auth/start"
            className="px-6 py-2.5 bg-indigo-600 hover:bg-indigo-500 text-white font-semibold rounded-lg transition-colors"
          >
            Connect Google Nest →
          </a>
          <button
            onClick={() => setSettingsOpen(true)}
            className="text-xs text-slate-600 hover:text-slate-400 underline"
          >
            Edit credentials
          </button>
        </div>
        {settingsOpen && (
          <SettingsModal onClose={() => setSettingsOpen(false)} onConfigSaved={handleConfigSaved} />
        )}
      </>
    )
  }

  // ── Dashboard ──────────────────────────────────────────────────────────────
  const lastUpdated = updatedAt ? format(parseISO(updatedAt), 'MMM d, h:mm:ss a') : null

  return (
    <>
      <div className="min-h-screen px-3 sm:px-4 pb-8 max-w-7xl mx-auto">
        <header className="sticky top-0 z-10 bg-surface -mx-3 px-3 sm:-mx-4 sm:px-4 pt-3 pb-3 mb-3">
          <div className="flex items-center justify-between gap-3 mb-3">
            <div>
              <h1 className="text-xl font-bold text-slate-100 tracking-tight">Climate Dashboard</h1>
              {lastUpdated && <p className="text-xs text-slate-400 mt-0.5">Updated {lastUpdated}</p>}
            </div>
            <button
              onClick={() => setSettingsOpen(true)}
              title="Settings"
              aria-label="Settings"
              className="w-11 h-11 -mr-2 flex items-center justify-center text-slate-400 hover:text-slate-200 transition-colors text-xl"
            >
              ⚙
            </button>
          </div>
          <div role="tablist" aria-label="Dashboard sections" className="flex gap-1 bg-surface-card border border-surface-border rounded-lg p-1 sm:max-w-sm">
            {TABS.map((t) => (
              <button
                key={t.id}
                id={`tab-${t.id}`}
                role="tab"
                aria-selected={tab === t.id}
                aria-controls={`panel-${t.id}`}
                tabIndex={tab === t.id ? 0 : -1}
                onClick={() => selectTab(t.id)}
                onKeyDown={(e) => {
                  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
                  const other: Tab = t.id === 'sensors' ? 'thermostats' : 'sensors'
                  selectTab(other)
                  document.getElementById(`tab-${other}`)?.focus()
                }}
                className={clsx(
                  'flex-1 min-h-[44px] rounded-md text-sm font-semibold transition-colors',
                  tab === t.id ? 'bg-indigo-600 text-white' : 'text-slate-300 hover:bg-surface-border',
                )}
              >
                {t.label}
              </button>
            ))}
          </div>
        </header>

        {error && (
          <div className="mb-4 px-4 py-3 bg-red-900/30 border border-red-800 rounded-lg text-red-300 text-sm">
            {error}
          </div>
        )}

        {/* Hidden rather than unmounted, so switching tabs can't drop an unsaved setpoint. */}
        <div role="tabpanel" id="panel-thermostats" aria-labelledby="tab-thermostats" hidden={tab !== 'thermostats'}>
          {devices.length === 0 ? (
            <div className="text-center py-16 text-slate-400 text-sm space-y-2">
              <p>No thermostat data yet. Readings are collected every 5 minutes.</p>
              <p>
                If this persists, open{' '}
                <button onClick={() => setSettingsOpen(true)} className="underline">Settings</button>{' '}
                and verify your credentials.
              </p>
            </div>
          ) : (
            <>
              <HouseModeControl devices={devices} status={houseStatus} onChanged={handleHouseMode} onFailed={reloadSoon} />
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-5">
                {devices.map((d) => (
                  <ThermostatPanel key={d.device_id} current={d} onSetpoint={handleSetpoint} />
                ))}
              </div>
              <div className="mt-6 flex flex-wrap gap-4 text-xs text-slate-400 justify-center">
                <span className="flex items-center gap-1.5">
                  <span className="w-8 border-t-2 border-slate-300 inline-block" />
                  Actual temp
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="w-8 border-t-2 border-dashed border-orange-400 inline-block" />
                  Heat setpoint
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="w-8 border-t-2 border-dashed border-sky-400 inline-block" />
                  Cool setpoint
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="w-4 h-3 bg-red-500/20 border border-red-500/30 inline-block rounded-sm" />
                  Heating active
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="w-4 h-3 bg-blue-500/20 border border-blue-500/30 inline-block rounded-sm" />
                  Cooling active
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="w-8 border-t-2 border-indigo-400 inline-block" />
                  Humidity
                </span>
              </div>
            </>
          )}
        </div>

        <div role="tabpanel" id="panel-sensors" aria-labelledby="tab-sensors" hidden={tab !== 'sensors'}>
          {goveeDevices.length === 0 ? (
            <div className="text-center py-16 text-slate-400 text-sm">
              <p>
                No sensors to show. Add or select them in{' '}
                <button onClick={() => setSettingsOpen(true)} className="underline">Settings</button>.
              </p>
            </div>
          ) : sensorsOpened && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-5">
              {goveeDevices.map((d) => (
                <GoveePanel key={d.device_id} current={d} />
              ))}
            </div>
          )}
        </div>

        <footer className="mt-10 flex justify-center gap-6 text-sm text-slate-400">
          <a href="/privacy/" className="py-2 hover:text-slate-200">Privacy Policy</a>
          <a href="/terms/" className="py-2 hover:text-slate-200">Terms of Service</a>
        </footer>
      </div>

      {settingsOpen && (
        <SettingsModal onClose={() => setSettingsOpen(false)} onConfigSaved={handleConfigSaved} />
      )}
    </>
  )
}

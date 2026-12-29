import { useState } from 'react'
import clsx from 'clsx'
import { format, parseISO } from 'date-fns'
import { errorText, setHouseMode } from '../api'
import type { HouseMode, HouseStatus, Reading } from '../types'

const OPTIONS: { mode: HouseMode; label: string; active: string }[] = [
  { mode: 'HEAT', label: 'Heat', active: 'bg-orange-600 text-white' },
  { mode: 'COOL', label: 'Cool', active: 'bg-sky-600 text-white' },
  { mode: 'OFF', label: 'Off', active: 'bg-slate-600 text-white' },
]

const NAMES: Record<string, string> = { HEAT: 'Heat', COOL: 'Cool', HEATCOOL: 'Heat·Cool', OFF: 'Off', ECO: 'Eco' }

const modeOf = (d: Reading) => (d.eco_mode === 'MANUAL_ECO' ? 'ECO' : d.thermostat_mode ?? '')
const nameOf = (d: Reading) => NAMES[modeOf(d)] ?? 'unknown'

interface Props {
  devices: Reading[]
  status: HouseStatus | null
  onChanged: (mode: HouseMode) => void
  onFailed: () => void
}

/** One mode for both floors, so they can't be set against each other from here. */
export function HouseModeControl({ devices, status, onChanged, onFailed }: Props) {
  const [saving, setSaving] = useState<HouseMode | null>(null)
  const [error, setError] = useState<string | null>(null)

  const up = devices.find((d) => d.location === 'upstairs')
  const down = devices.find((d) => d.location === 'downstairs')
  if (!up || !down) {
    return (
      <p className="mb-5 text-sm text-slate-400">
        To change modes, label your Upstairs and Downstairs thermostats in Settings.
      </p>
    )
  }

  const same = modeOf(up) === modeOf(down)
  const problem = status && status.kind !== 'ok' ? status : null
  const choose = async (mode: HouseMode) => {
    setSaving(mode)
    setError(null)
    try {
      await setHouseMode(mode)
      onChanged(mode)
    } catch (e) {
      setError(errorText(e, 'The mode could not be changed.'))
      onFailed()
    } finally {
      setSaving(null)
    }
  }

  return (
    <div className="mb-5 bg-surface-card border border-surface-border rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
      <div className="flex-1 basis-64">
        <h3 className="text-sm font-semibold text-slate-100">House mode</h3>
        <p className={clsx('text-sm mt-0.5', same && !problem ? 'text-slate-400' : 'text-amber-300')} role="status">
          {saving
            ? `Setting both floors to ${NAMES[saving]}…`
            : problem
              ? problem.message
              : same
              ? `Both floors: ${nameOf(up)}`
              : `Modes differ. Upstairs: ${nameOf(up)}, Downstairs: ${nameOf(down)}. Choose one for both.`}
        </p>
        {problem && problem.options.length > 0 && !saving && (
          <div className="flex flex-wrap gap-2 mt-3">
            {problem.options.map((mode) => (
              <button
                key={mode}
                onClick={() => choose(mode)}
                className="px-4 min-h-[44px] rounded-md bg-amber-500 hover:bg-amber-400 text-slate-900 text-sm font-semibold transition-colors"
              >
                Set both to {NAMES[mode]}
              </button>
            ))}
          </div>
        )}
        {status?.last_fix && !saving && (
          <p className="text-xs text-slate-400 mt-2">
            {format(parseISO(status.last_fix.at), 'MMM d, h:mm a')}: {status.last_fix.message}
          </p>
        )}
        {error && <p className="text-sm text-red-300 mt-1" role="alert">{error}</p>}
      </div>
      <div className="flex gap-1 bg-surface rounded-lg p-1 w-full sm:w-auto" role="group" aria-label="House mode">
        {OPTIONS.map((o) => {
          const active = same && modeOf(up) === o.mode
          return (
            <button
              key={o.mode}
              onClick={() => choose(o.mode)}
              disabled={saving !== null || active}
              aria-pressed={active}
              className={clsx(
                'flex-1 sm:w-24 min-h-[44px] rounded-md text-sm font-semibold transition-colors',
                active ? o.active : 'text-slate-300 hover:bg-surface-border disabled:opacity-50',
              )}
            >
              {o.label}
            </button>
          )
        })}
      </div>
    </div>
  )
}

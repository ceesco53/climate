import { useEffect, useRef, useState } from 'react'
import clsx from 'clsx'
import { errorText, setSetpoint } from '../api'
import type { Reading } from '../types'
import { MAX_F, MIN_F, ThermostatDial } from './ThermostatDial'
import type { Target } from './ThermostatDial'

// Wait for the user to settle: Google allows 5 commands a minute per thermostat.
const SAVE_DELAY_MS = 1000
const MIN_GAP_F = 3
const STALE_MS = 15 * 60 * 1000

type Targets = Partial<Record<Target, number>>

const toF = (c: number | null | undefined) => (c == null ? null : Math.round((c * 9) / 5 + 32))
const toC = (f: number) => Math.round((((f - 32) * 5) / 9) * 100) / 100

interface Props {
  current: Reading
  label: string
  onSetpoint: (deviceId: string, patch: Partial<Reading>) => void
}

export function ThermostatControl({ current, label, onSetpoint }: Props) {
  const mode = current.thermostat_mode
  const eco = current.eco_mode === 'MANUAL_ECO'
  const offline = current.online === 0
  const stale = Date.now() - Date.parse(current.timestamp) > STALE_MS

  const [draft, setDraft] = useState<Targets | null>(null)
  const [selected, setSelected] = useState<Target>('heat')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const draftRef = useRef<Targets | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const cancelTimer = () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
  }
  const updateDraft = (next: Targets | null) => {
    draftRef.current = next
    setDraft(next)
  }

  // A pending setpoint no longer applies once the mode changes.
  useEffect(() => {
    updateDraft(null)
    setError(null)
    return cancelTimer
  }, [mode, eco, offline])

  const saved: Targets = {}
  if (!eco && !offline) {
    const heat = toF(current.heat_setpoint_c)
    const cool = toF(current.cool_setpoint_c)
    if ((mode === 'HEAT' || mode === 'HEATCOOL') && heat != null) saved.heat = heat
    if ((mode === 'COOL' || mode === 'HEATCOOL') && cool != null) saved.cool = cool
  }
  const targets = draft ?? saved
  const isRange = targets.heat != null && targets.cool != null
  const active: Target | null = isRange ? selected : targets.heat != null ? 'heat' : targets.cool != null ? 'cool' : null

  const change = (t: Target, f: number) => {
    cancelTimer()
    const base = draftRef.current ?? saved
    let low = MIN_F
    let high = MAX_F
    if (t === 'heat' && base.cool != null) high = base.cool - MIN_GAP_F
    if (t === 'cool' && base.heat != null) low = base.heat + MIN_GAP_F
    setError(null)
    updateDraft({ ...base, [t]: Math.max(low, Math.min(high, f)) })
  }

  const save = async () => {
    const sent = draftRef.current
    if (!sent) return
    if (sent.heat === saved.heat && sent.cool === saved.cool) {
      updateDraft(null)
      return
    }
    const heat_c = sent.heat != null ? toC(sent.heat) : undefined
    const cool_c = sent.cool != null ? toC(sent.cool) : undefined
    setSaving(true)
    try {
      await setSetpoint(current.device_id, { heat_c, cool_c })
      onSetpoint(current.device_id, { heat_setpoint_c: heat_c ?? null, cool_setpoint_c: cool_c ?? null })
    } catch (e) {
      setError(errorText(e, 'The temperature could not be changed.'))
    } finally {
      setSaving(false)
      // Keep any newer adjustment made while this one was being sent.
      if (draftRef.current === sent) updateDraft(null)
    }
  }

  const commit = () => {
    cancelTimer()
    timer.current = setTimeout(save, SAVE_DELAY_MS)
  }
  const nudge = (by: number) => {
    if (!active) return
    change(active, targets[active]! + by)
    commit()
  }

  let title = 'Updating…'
  let value = '—'
  if (offline) title = 'Offline'
  else if (eco) {
    title = 'Eco'
    const low = toF(current.eco_heat_c)
    const high = toF(current.eco_cool_c)
    if (low != null && high != null) value = `${low}–${high}°`
  } else if (mode === 'OFF') {
    title = 'Mode'
    value = 'Off'
  } else if (isRange) {
    title = 'Keep between'
    value = `${targets.heat}–${targets.cool}°`
  } else if (active) {
    const running = current.hvac_status === (active === 'heat' ? 'HEATING' : 'COOLING')
    title = active === 'heat' ? (running ? 'Heating to' : 'Heat to') : running ? 'Cooling to' : 'Cool to'
    value = `${targets[active]}°`
  }

  const message = error
    ?? (saving ? 'Saving…'
      : offline ? 'This thermostat is offline.'
      : stale ? 'These readings are more than 15 minutes old.'
      : eco ? 'Choose a house mode to leave Eco.'
      : null)

  const stepButton =
    'w-14 h-14 rounded-full bg-surface border border-surface-border text-2xl text-slate-100 hover:bg-surface-border disabled:opacity-30 transition-colors'

  return (
    <div className="flex flex-col items-center gap-3">
      <ThermostatDial
        label={label}
        ambient={toF(current.ambient_temp_c)}
        targets={targets}
        running={offline ? null : current.hvac_status}
        title={title}
        value={value}
        onSelect={setSelected}
        onChange={change}
        onCommit={commit}
      />

      {isRange && (
        <div className="flex gap-1 bg-surface rounded-lg p-1" role="group" aria-label={`${label} setpoint to adjust`}>
          {(['heat', 'cool'] as Target[]).map((t) => (
            <button
              key={t}
              onClick={() => setSelected(t)}
              aria-pressed={selected === t}
              className={clsx(
                'px-4 min-h-[40px] rounded-md text-sm font-medium',
                selected === t ? 'bg-slate-600 text-white' : 'text-slate-300',
              )}
            >
              {t === 'heat' ? 'Heat' : 'Cool'} {targets[t]}°
            </button>
          ))}
        </div>
      )}

      <div className="flex items-center gap-6">
        <button className={stepButton} disabled={!active} onClick={() => nudge(-1)} aria-label={`Lower ${label} temperature`}>−</button>
        <div className="text-center w-24">
          <p className="text-lg font-semibold text-slate-100">
            {current.ambient_humidity != null ? `${Math.round(current.ambient_humidity)}%` : '—'}
          </p>
          <p className="text-xs text-slate-400">Humidity</p>
        </div>
        <button className={stepButton} disabled={!active} onClick={() => nudge(1)} aria-label={`Raise ${label} temperature`}>+</button>
      </div>

      <p className={clsx('text-sm min-h-[20px] text-center', error ? 'text-red-300' : 'text-slate-400')} role={error ? 'alert' : 'status'}>
        {message}
      </p>
    </div>
  )
}

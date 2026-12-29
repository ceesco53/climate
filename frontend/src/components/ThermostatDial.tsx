import { useRef } from 'react'
import type { KeyboardEvent, PointerEvent } from 'react'
import { C, R, SIZE, START, SWEEP, makeScale } from './arc'

export const MIN_F = 50
export const MAX_F = 90

export type Target = 'heat' | 'cool'
export const COLORS: Record<Target, string> = { heat: '#f97316', cool: '#38bdf8' }

const { point, arc } = makeScale(MIN_F, MAX_F)

interface Props {
  label: string
  ambient: number | null
  targets: Partial<Record<Target, number>>
  running: 'HEATING' | 'COOLING' | 'OFF' | null
  title: string
  value: string
  onSelect: (t: Target) => void
  onChange: (t: Target, f: number) => void
  onCommit: () => void
}

export function ThermostatDial({
  label, ambient, targets, running, title, value, onSelect, onChange, onCommit,
}: Props) {
  const svg = useRef<SVGSVGElement>(null)
  const dragging = useRef<Target | null>(null)

  const valueAt = (e: PointerEvent): number => {
    const box = svg.current!.getBoundingClientRect()
    const x = e.clientX - box.left - box.width / 2
    const y = e.clientY - box.top - box.height / 2
    let a = (Math.atan2(y, x) * 180) / Math.PI - START
    a = ((a % 360) + 360) % 360
    if (a > SWEEP) a = a > SWEEP + (360 - SWEEP) / 2 ? 0 : SWEEP
    return Math.round(MIN_F + (a / SWEEP) * (MAX_F - MIN_F))
  }

  const move = (e: PointerEvent, t: Target) => {
    if (dragging.current !== t) return
    const f = valueAt(e)
    // Crossing the gap at the bottom must not jump from one extreme to the other.
    if (Math.abs(f - targets[t]!) <= (MAX_F - MIN_F) / 2) onChange(t, f)
  }

  const release = (t: Target) => {
    if (dragging.current !== t) return
    dragging.current = null
    onCommit()
  }

  const key = (e: KeyboardEvent, t: Target) => {
    const step: Record<string, number> = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 5, PageDown: -5 }
    if (!(e.key in step)) return
    e.preventDefault()
    onSelect(t)
    onChange(t, targets[t]! + step[e.key])
    onCommit()
  }

  const { heat, cool } = targets
  const glow = running === 'HEATING' ? '#7c2d12' : running === 'COOLING' ? '#0c4a6e' : '#1e293b'

  return (
    <svg ref={svg} viewBox={`0 0 ${SIZE} ${SIZE}`} className="w-full max-w-[300px] select-none">
      <circle cx={C} cy={C} r={100} fill={glow} />
      <path d={arc(MIN_F, MAX_F)} fill="none" stroke="#334155" strokeWidth={12} strokeLinecap="round" />
      {heat != null && (
        <path d={arc(MIN_F, heat)} fill="none" stroke={COLORS.heat} strokeWidth={12} strokeLinecap="round" />
      )}
      {cool != null && (
        <path d={arc(cool, MAX_F)} fill="none" stroke={COLORS.cool} strokeWidth={12} strokeLinecap="round" />
      )}

      {ambient != null && (() => {
        const [x1, y1] = point(ambient, R - 12)
        const [x2, y2] = point(ambient, R + 12)
        return <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#f1f5f9" strokeWidth={4} strokeLinecap="round" />
      })()}

      <g textAnchor="middle" fill="#f1f5f9" pointerEvents="none">
        <text x={C} y={C - 38} fontSize={15} fill="#cbd5e1">{title}</text>
        <text x={C} y={C + 20} fontSize={value.length > 4 ? 40 : 60} fontWeight={700}>{value}</text>
        <text x={C} y={C + 52} fontSize={15} fill="#cbd5e1">
          Inside {ambient != null ? `${ambient}°` : '—'}
        </text>
      </g>
      <g fontSize={12} fill="#94a3b8" textAnchor="middle">
        <text x={point(MIN_F, R)[0]} y={point(MIN_F, R)[1] + 26}>{MIN_F}°</text>
        <text x={point(MAX_F, R)[0]} y={point(MAX_F, R)[1] + 26}>{MAX_F}°</text>
      </g>

      {(['heat', 'cool'] as Target[]).map((t) => {
        const f = targets[t]
        if (f == null) return null
        const [x, y] = point(f, R)
        return (
          <g
            key={t}
            role="slider"
            tabIndex={0}
            aria-label={`${label} ${t} setpoint`}
            aria-valuemin={MIN_F}
            aria-valuemax={MAX_F}
            aria-valuenow={f}
            aria-valuetext={`${f} degrees Fahrenheit`}
            className="cursor-grab active:cursor-grabbing outline-none [&:focus-visible>.knob]:stroke-white"
            style={{ touchAction: 'none' }}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId)
              dragging.current = t
              onSelect(t)
            }}
            onPointerMove={(e) => move(e, t)}
            onPointerUp={() => release(t)}
            onPointerCancel={() => release(t)}
            onKeyDown={(e) => key(e, t)}
          >
            <circle cx={x} cy={y} r={24} fill="transparent" />
            <circle className="knob" cx={x} cy={y} r={13} fill={COLORS[t]} stroke="#0a0f1e" strokeWidth={4} />
          </g>
        )
      })}
    </svg>
  )
}

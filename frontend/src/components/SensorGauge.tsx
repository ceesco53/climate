import { C, R, SIZE, makeScale } from './arc'

export interface Zone {
  upTo: number
  color: string
  label: string
}

interface Props {
  name: string
  value: number | null
  text: string
  min: number
  max: number
  unit: string
  zones: Zone[]
  /** Lowest and highest over the selected time range. */
  range: [number, number] | null
  muted: boolean
}

/** Read-only gauge: coloured zones, a needle for now, and an inner arc for the recent range. */
export function SensorGauge({ name, value, text, min, max, unit, zones, range, muted }: Props) {
  const { point, arc } = makeScale(min, max)
  const zone = value == null ? null : zones.find((z) => value < z.upTo) ?? zones[zones.length - 1]
  const spoken = value == null ? `${name}: no reading` : `${name}: ${text}${zone ? `, ${zone.label}` : ''}`

  return (
    <svg
      viewBox={`0 0 ${SIZE} ${SIZE - 14}`}
      role="img"
      aria-label={spoken}
      className="w-full max-w-[230px] mx-auto"
      opacity={muted ? 0.45 : 1}
    >
      {zones.map((z, i) => {
        const from = i === 0 ? min : zones[i - 1].upTo
        return (
          <path
            key={z.label}
            d={arc(from, Math.min(z.upTo, max))}
            fill="none"
            stroke={z.color}
            strokeWidth={14}
            opacity={z === zone ? 1 : 0.28}
          />
        )
      })}
      {range && (
        <path d={arc(range[0], range[1], R - 21)} fill="none" stroke="#cbd5e1" strokeWidth={5} strokeLinecap="round" />
      )}
      {value != null && (() => {
        const [x1, y1] = point(value, R - 5)
        const [x2, y2] = point(value, R + 15)
        return (
          <>
            <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#111827" strokeWidth={14} strokeLinecap="round" />
            <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#f8fafc" strokeWidth={7} strokeLinecap="round" />
          </>
        )
      })()}
      <g textAnchor="middle">
        <text x={C} y={C - 40} fontSize={24} fill="#cbd5e1">{name}</text>
        <text x={C} y={C + 20} fontSize={56} fontWeight={700} fill="#f1f5f9">{text}</text>
        <text x={C} y={C + 54} fontSize={24} fontWeight={600} fill={zone?.color ?? '#94a3b8'}>{zone?.label ?? 'No reading'}</text>
        <text x={point(min)[0]} y={point(min)[1] + 32} fontSize={22} fill="#94a3b8">{min}{unit}</text>
        <text x={point(max)[0]} y={point(max)[1] + 32} fontSize={22} fill="#94a3b8">{max}{unit}</text>
      </g>
    </svg>
  )
}

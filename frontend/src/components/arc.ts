/** Geometry for 270° gauges in a 300×300 viewBox, with the gap at the bottom. */
export const SIZE = 300
export const C = SIZE / 2
export const R = 122
export const START = 135 // degrees clockwise from 3 o'clock
export const SWEEP = 270

export function makeScale(min: number, max: number) {
  const angleOf = (v: number) => START + ((Math.min(max, Math.max(min, v)) - min) / (max - min)) * SWEEP
  const point = (v: number, r: number = R): [number, number] => {
    const a = (angleOf(v) * Math.PI) / 180
    return [C + r * Math.cos(a), C + r * Math.sin(a)]
  }
  const arc = (from: number, to: number, r: number = R): string => {
    const [x1, y1] = point(from, r)
    const [x2, y2] = point(to, r)
    return `M ${x1} ${y1} A ${r} ${r} 0 ${angleOf(to) - angleOf(from) > 180 ? 1 : 0} 1 ${x2} ${y2}`
  }
  return { point, arc }
}

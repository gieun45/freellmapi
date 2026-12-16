// Trends for the briefing dashboard's stat tiles: one saved value per local
// day for each metric (so a tile can say "▲ 12% vs yesterday" and draw a
// sparkline), the request delta from the gateway's hourly timeline, and the
// geometry of the sparkline and semicircle goal gauge. Pure functions only.

import type { Board, DayValue } from '@/lib/briefing'

/** Days of history kept per metric. */
export const HISTORY_DAYS = 60
/** Points a sparkline shows. */
export const SPARK_POINTS = 14

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/** The local calendar day, `YYYY-MM-DD`. */
export function dayKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** `days` days before `day` (local calendar arithmetic, DST-safe). */
export function shiftDay(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number)
  return dayKey(new Date(y, m - 1, d + days))
}

/** Sets today's value, dropping days past the retention window. Same array back when nothing changed. */
export function recordDay(history: readonly DayValue[], day: string, value: number): DayValue[] {
  const last = history[history.length - 1]
  if (last?.day === day && last.value === value) return history as DayValue[]
  const kept = history.filter(e => e.day < day && e.day > shiftDay(day, -HISTORY_DAYS))
  return [...kept, { day, value }]
}

/**
 * Records today's metric values and tasks-done count. Returns the same board
 * object when nothing changed, so it can run on a timer without re-rendering.
 */
export function snapshotBoard(board: Board, day: string, done: number): Board {
  let changed = false
  const metrics = board.metrics.map(m => {
    const history = recordDay(m.history, day, m.value)
    if (history === m.history) return m
    changed = true
    return { ...m, history }
  })
  const doneHistory = recordDay(board.doneHistory, day, done)
  if (doneHistory !== board.doneHistory) changed = true
  return changed ? { ...board, metrics, doneHistory } : board
}

export interface Delta {
  /** current − previous. */
  change: number
  /** Percent change, or null when the previous value was 0. */
  pct: number | null
  /** The day compared against. */
  sinceDay: string
  /** Whether that day is yesterday (for "vs yesterday" wording). */
  yesterday: boolean
}

/** Current value against the last value saved on an earlier day. */
export function dayDelta(history: readonly DayValue[], current: number, today: string): Delta | null {
  let prev: DayValue | undefined
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].day < today) { prev = history[i]; break }
  }
  if (!prev) return null
  const change = Math.round((current - prev.value) * 100) / 100
  return {
    change,
    pct: prev.value === 0 ? null : ((current - prev.value) / Math.abs(prev.value)) * 100,
    sinceDay: prev.day,
    yesterday: prev.day === shiftDay(today, -1),
  }
}

export type Tone = 'good' | 'bad' | 'flat'

export function deltaTone(change: number, higherIsBetter: boolean): Tone {
  if (change === 0) return 'flat'
  return (change > 0) === higherIsBetter ? 'good' : 'bad'
}

/** The last `SPARK_POINTS` daily values, with today's live value as the final point. */
export function sparkSeries(history: readonly DayValue[], current: number, today: string): DayValue[] {
  const past = history.filter(e => e.day < today)
  return [...past, { day: today, value: current }].slice(-SPARK_POINTS)
}

/** Polyline points for a sparkline in a `w`×`h` box with `pad` inset. */
export function sparkPath(values: readonly number[], w: number, h: number, padding = 2): { x: number; y: number }[] {
  if (values.length === 0) return []
  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = max - min
  const step = values.length > 1 ? (w - padding * 2) / (values.length - 1) : 0
  return values.map((v, i) => ({
    x: padding + step * i,
    // A flat series sits in the middle rather than on the floor.
    y: span === 0 ? h / 2 : padding + (1 - (v - min) / span) * (h - padding * 2),
  }))
}

/**
 * SVG arc for a semicircle gauge filled to `fraction` (clamped to 0..1),
 * centred at (cx, cy) with radius r, sweeping left to right over the top.
 */
export function gaugeArc(fraction: number, cx: number, cy: number, r: number): string {
  const f = Math.min(1, Math.max(0, fraction))
  if (f === 0) return ''
  const angle = Math.PI * (1 - f)
  const x = cx + r * Math.cos(angle)
  const y = cy - r * Math.sin(angle)
  return `M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${round(x)} ${round(y)}`
}

function round(n: number): number {
  return Math.round(n * 100) / 100
}

// ── Gateway requests ───────────────────────────────────────────────────────

export interface HourBucket {
  /** Local wall-clock hour, `YYYY-MM-DDTHH:00:00` (the timeline's tzOffset format). */
  timestamp: string
  requests: number
}

function bucketTime(ts: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})/.exec(ts)
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4]).getTime() : NaN
}

export interface RequestTrend {
  last24h: number
  prev24h: number
  /** Requests per rolling 24h window, oldest first, ending with the current one. */
  daily: number[]
}

/** Rolling 24h windows over hourly buckets, ending at the hour that holds `now`. */
export function requestTrend(buckets: readonly HourBucket[], now: Date, windows = 7): RequestTrend {
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours() + 1).getTime()
  const day = 24 * 3600_000
  const daily = new Array<number>(windows).fill(0)
  for (const b of buckets) {
    const t = bucketTime(b.timestamp)
    if (!Number.isFinite(t) || t >= end) continue
    const w = Math.floor((end - 1 - t) / day)
    if (w < windows) daily[windows - 1 - w] += b.requests || 0
  }
  return { last24h: daily[windows - 1], prev24h: daily[windows - 2] ?? 0, daily }
}

/** Tile numbers: exact up to 99,999, then compact (128.4K, 4.2M; 12.8만 in Korean). */
export function compactNumber(n: number, locale: string): string {
  if (Math.abs(n) < 100_000) return n.toLocaleString(locale)
  return new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(n)
}

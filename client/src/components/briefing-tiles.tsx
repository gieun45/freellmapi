import { useId, useState, type PointerEvent, type ReactNode } from 'react'
import { ArrowDownRight, ArrowRight, ArrowUpRight } from 'lucide-react'
import { gaugeArc, sparkPath, type Tone } from '@/lib/briefing-trends'

// The briefing dashboard's stat tiles: a glass card with the value, a signed
// delta against a named period (arrow + text, so it never rests on colour
// alone), an optional semicircle goal gauge and an optional sparkline whose
// points can be read on hover.

export interface TileDelta {
  /** e.g. "12.5%" or "+3". */
  text: string
  /** e.g. "vs yesterday". */
  period: string
  tone: Tone
  direction: 'up' | 'down' | 'flat'
}

export interface SparkPoint {
  label: string
  value: number
  /** Formatted for the tooltip. */
  display: string
}

const toneClass: Record<Tone, string> = {
  good: 'text-emerald-400',
  bad: 'text-rose-400',
  flat: 'text-slate-400',
}

export function GlassCard({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={`rounded-xl border border-white/10 bg-white/[0.035] shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_8px_24px_-12px_rgba(0,0,0,0.6)] backdrop-blur-md transition duration-200 hover:border-cyan-300/25 hover:bg-white/[0.05] motion-safe:hover:-translate-y-0.5 ${className}`}
    >
      {children}
    </div>
  )
}

/** Semicircle progress toward a goal. The track is a dim step of the fill's hue. */
export function Gauge({ fraction, label }: { fraction: number; label: string }) {
  const pct = Math.round(Math.max(0, fraction) * 100)
  const w = 84
  const r = 34
  const cx = w / 2
  const cy = 40
  const track = gaugeArc(1, cx, cy, r)
  const fill = gaugeArc(fraction, cx, cy, r)
  return (
    <div className="relative shrink-0" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(pct, 100)} aria-valuetext={`${pct}%`}>
      <svg width={w} height={46} viewBox={`0 0 ${w} 46`} aria-hidden>
        <path d={track} fill="none" stroke="#164e63" strokeWidth={7} strokeLinecap="round" />
        {fill && <path d={fill} fill="none" stroke={pct >= 100 ? '#34d399' : '#22d3ee'} strokeWidth={7} strokeLinecap="round" className="transition-[d] duration-500" />}
      </svg>
      <span className="absolute inset-x-0 bottom-0 text-center font-mono text-xs tabular-nums text-slate-200">{pct}%</span>
    </div>
  )
}

/** A small trend line: de-emphasised line, current point in the accent, hover readout. */
export function Sparkline({ points, label }: { points: SparkPoint[]; label: string }) {
  const [hover, setHover] = useState<number | null>(null)
  const gradient = useId()
  const w = 200
  const h = 32
  const xy = sparkPath(points.map(p => p.value), w, h, 3)
  if (xy.length < 2) return <div className="h-8" />
  const line = xy.map((p, i) => `${i ? 'L' : 'M'} ${p.x} ${p.y}`).join(' ')
  const area = `${line} L ${xy[xy.length - 1].x} ${h} L ${xy[0].x} ${h} Z`
  const last = xy[xy.length - 1]
  const shown = hover ?? null

  function onMove(e: PointerEvent<SVGSVGElement>) {
    const box = e.currentTarget.getBoundingClientRect()
    const x = ((e.clientX - box.left) / box.width) * w
    let best = 0
    for (let i = 1; i < xy.length; i++) if (Math.abs(xy[i].x - x) < Math.abs(xy[best].x - x)) best = i
    setHover(best)
  }

  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${w} ${h}`}
        preserveAspectRatio="none"
        className="block h-8 w-full cursor-crosshair overflow-visible"
        role="img"
        aria-label={`${label}: ${points.map(p => `${p.label} ${p.display}`).join(', ')}`}
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
      >
        <defs>
          <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="#22d3ee" stopOpacity="0.18" />
            <stop offset="1" stopColor="#22d3ee" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={area} fill={`url(#${gradient})`} />
        <path d={line} fill="none" stroke="#64748b" strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
        {shown !== null && <line x1={xy[shown].x} x2={xy[shown].x} y1={0} y2={h} stroke="#94a3b8" strokeWidth={1} vectorEffect="non-scaling-stroke" strokeDasharray="2 2" />}
      </svg>
      {/* Dots as HTML so they stay round when the line stretches with the tile. */}
      <span className="pointer-events-none absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-cyan-400 ring-2 ring-slate-950" style={{ left: `${(last.x / w) * 100}%`, top: `${(last.y / h) * 100}%` }} />
      {shown !== null && (
        <>
          <span className="pointer-events-none absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-slate-200 ring-2 ring-slate-950" style={{ left: `${(xy[shown].x / w) * 100}%`, top: `${(xy[shown].y / h) * 100}%` }} />
          <span
            className="pointer-events-none absolute -top-7 z-10 -translate-x-1/2 whitespace-nowrap rounded-md border border-white/10 bg-slate-900/95 px-2 py-0.5 font-mono text-[11px] text-slate-100 shadow-lg"
            style={{ left: `${Math.min(85, Math.max(15, (xy[shown].x / w) * 100))}%` }}
          >
            {points[shown].label} · {points[shown].display}
          </span>
        </>
      )}
    </div>
  )
}

export function StatTile({ label, value, sub, delta, gauge, spark }: {
  label: string
  value: string
  sub?: string
  delta?: TileDelta | null
  gauge?: { fraction: number; label: string }
  spark?: SparkPoint[]
}) {
  const Arrow = delta?.direction === 'up' ? ArrowUpRight : delta?.direction === 'down' ? ArrowDownRight : ArrowRight
  return (
    <GlassCard className="flex min-w-0 flex-col gap-2 p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate font-mono text-[11px] uppercase tracking-[0.2em] text-cyan-300/70">{label}</div>
          <div className="mt-1 truncate font-mono text-3xl font-semibold tabular-nums text-slate-50">{value}</div>
          <div className="mt-1 flex min-h-4 flex-wrap items-center gap-x-1.5 text-xs">
            {delta && (
              <span className={`inline-flex items-center gap-0.5 font-medium tabular-nums ${toneClass[delta.tone]}`}>
                <Arrow className="size-3.5" aria-hidden />
                {delta.text}
              </span>
            )}
            {delta && <span className="text-slate-500">{delta.period}</span>}
            {!delta && sub && <span className="truncate text-slate-400">{sub}</span>}
          </div>
        </div>
        {gauge && <Gauge fraction={gauge.fraction} label={gauge.label} />}
      </div>
      {delta && sub && <div className="-mt-1 truncate text-xs text-slate-400">{sub}</div>}
      {spark && <Sparkline points={spark} label={label} />}
    </GlassCard>
  )
}

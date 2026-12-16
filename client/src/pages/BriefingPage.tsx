import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Mic, Plus, Radio, RotateCcw, Send, Sparkles, Square, Trash2, TrendingDown, TrendingUp, Volume2, VolumeX } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { StatTile, type SparkPoint, type TileDelta } from '@/components/briefing-tiles'
import { ConfirmButton } from '@/components/confirm-button'
import { Markdown } from '@/components/markdown'
import { useI18n } from '@/i18n'
import { apiFetch } from '@/lib/api'
import { toast } from '@/lib/toast'
import { readChatStream } from '@/lib/playground-stream'
import { ASSISTANT_PROFILE_KEY, SentenceChunker, parseProfile } from '@/lib/assistant'
import { SpeechQueue, apiBase, errorMessage } from '@/lib/speech-queue'
import {
  compactNumber,
  dayDelta,
  dayKey,
  deltaTone,
  requestTrend,
  snapshotBoard,
  sparkSeries,
  type Delta,
  type HourBucket,
} from '@/lib/briefing-trends'
import {
  BRIEFING_BOARD_KEY,
  BRIEFING_LAST_KEY,
  TASK_STATUSES,
  briefingMessages,
  buildBriefingSystemPrompt,
  defaultBoard,
  fitLabel,
  layoutGraph,
  nextStatus,
  overallLevel,
  parseBoard,
  parseLastBriefing,
  systemsFromHealth,
  taskStats,
  type Board,
  type BoardMetric,
  type DayValue,
  type DefaultBoardText,
  type GraphNode,
  type HealthPlatformLike,
  type LastBriefing,
  type SystemLevel,
  type TaskStatus,
} from '@/lib/briefing'

// A live "briefing" control room on top of the gateway: a node graph of the
// user's agents and their tasks, business metric panels, the gateway's own
// provider health as a SYSTEMS panel, and an assistant that reads all of it
// back as a short briefing through /v1/chat/completions, spoken sentence by
// sentence with the voice chosen on the Assistant page. The board lives in
// localStorage; systems and request numbers come from /api/health and
// /api/analytics and refresh on their own.

// The graph is drawn in its own pixel space: as wide as its box (so labels
// keep their real size instead of shrinking with the SVG), up to 1000 wide,
// and squarer on narrow screens where a wide strip would leave no room.
const MAX_W = 1000
const MIN_W = 360
const LABEL_CELL_PX = 7.2 // 12px Geist Mono, one cell; wide characters take two

function graphSize(width: number): { w: number; h: number } {
  const w = Math.round(Math.min(MAX_W, Math.max(MIN_W, width)))
  return { w, h: Math.round(w < 700 ? w * 0.95 : w * 0.62) }
}

/** Width of an element, following resizes; `fallback` until measured. */
function useWidth(fallback: number): [(el: HTMLElement | null) => void, number] {
  const [width, setWidth] = useState(fallback)
  const [el, setEl] = useState<HTMLElement | null>(null)
  useEffect(() => {
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(entries => {
      const w = entries[0]?.contentRect.width
      if (w) setWidth(w)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [el])
  return [setEl, width]
}

interface LabelPlacement { anchor: GraphNode['anchor']; dx: number; dy: number; cells: number }

/**
 * Where a node's label goes and how many cells of it fit before the edge of
 * the graph. A side label with too little room (a phone-width graph) moves
 * under its node instead of being cut to a stub.
 */
function placeLabel(n: GraphNode, w: number): LabelPlacement {
  if (n.kind !== 'task') return { anchor: n.anchor, dx: n.labelDx, dy: n.labelDy, cells: n.kind === 'agent' ? 10 : 12 }
  const fit = (room: number, max: number) => Math.min(max, Math.floor((room - 8) / LABEL_CELL_PX))
  if (n.anchor !== 'middle') {
    const cells = fit(n.anchor === 'start' ? w - n.x - n.labelDx : n.x + n.labelDx, 26)
    if (cells >= 10) return { anchor: n.anchor, dx: n.labelDx, dy: n.labelDy, cells }
    return { anchor: 'middle', dx: 0, dy: 24, cells: Math.max(6, fit(2 * Math.min(n.x, w - n.x), 14)) }
  }
  return { anchor: 'middle', dx: 0, dy: n.labelDy, cells: Math.max(6, fit(2 * Math.min(n.x, w - n.x), 18)) }
}

type Translate = (key: string, vars?: Record<string, string | number>) => string

/** Records today's values on the board (a no-op when they are already recorded). */
function snapshot(b: Board): Board {
  return snapshotBoard(b, dayKey(new Date()), taskStats(b.tasks).done)
}

function newId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`
}

function read(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}

function write(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* storage full or blocked */ }
}

function defaultText(t: Translate): DefaultBoardText {
  return {
    agents: [
      [t('briefing.defaults.research'), t('briefing.defaults.researchRole')],
      [t('briefing.defaults.content'), t('briefing.defaults.contentRole')],
      [t('briefing.defaults.sales'), t('briefing.defaults.salesRole')],
      [t('briefing.defaults.ops'), t('briefing.defaults.opsRole')],
    ],
    tasks: [
      [t('briefing.defaults.task1'), 2, 'running'],
      [t('briefing.defaults.task2'), 1, 'todo'],
      [t('briefing.defaults.task3'), 3, 'done'],
    ],
  }
}

type Overall = SystemLevel | 'checking'

const levelDot: Record<Overall, string> = {
  ok: 'bg-emerald-400 shadow-[0_0_8px_#34d399]',
  degraded: 'bg-amber-400 shadow-[0_0_8px_#fbbf24]',
  down: 'bg-rose-500 shadow-[0_0_8px_#f43f5e]',
  checking: 'bg-slate-500 motion-safe:animate-pulse',
}

const nodeColor: Record<GraphNode['state'], string> = {
  core: '#22d3ee',
  working: '#34d399',
  blocked: '#f43f5e',
  idle: '#64748b',
  running: '#22d3ee',
  todo: '#64748b',
  done: '#10b981',
}

const statusKey: Record<TaskStatus, string> = {
  todo: 'briefing.status.todo',
  running: 'briefing.status.running',
  blocked: 'briefing.status.blocked',
  done: 'briefing.status.done',
}

function Panel({ title, children, className = '' }: { title: string; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-xl border border-white/10 bg-white/[0.03] p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)] backdrop-blur-md ${className}`}>
      <h2 className="mb-3 font-mono text-[11px] uppercase tracking-[0.2em] text-cyan-300/70">{title}</h2>
      {children}
    </section>
  )
}

/** Ticks on its own so the rest of the page does not re-render every second. */
function LiveClock({ locale }: { locale: string }) {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(id)
  }, [])
  return (
    <div className="hidden shrink-0 text-right sm:block">
      <div className="font-mono text-lg leading-tight tabular-nums text-slate-50">
        {now.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
      </div>
      <div className="text-[11px] text-slate-400">{now.toLocaleDateString(locale, { weekday: 'short', month: 'short', day: 'numeric' })}</div>
    </div>
  )
}

function isTyping(el: EventTarget | null): boolean {
  const node = el as HTMLElement | null
  return !!node && (node.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(node.tagName))
}

export default function BriefingPage() {
  const { t, locale } = useI18n()
  const [board, setBoard] = useState<Board>(() => snapshot(parseBoard(read(BRIEFING_BOARD_KEY), () => defaultBoard(defaultText(t)))))
  const [last, setLast] = useState<LastBriefing | null>(() => parseLastBriefing(read(BRIEFING_LAST_KEY)))
  const [streaming, setStreaming] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [speaking, setSpeaking] = useState(false)
  const [speak, setSpeak] = useState(true)
  const [question, setQuestion] = useState('')
  const [editing, setEditing] = useState(false)
  const [newTask, setNewTask] = useState({ title: '', agentId: '' })
  const [newAgent, setNewAgent] = useState('')
  const abortRef = useRef<AbortController | null>(null)
  const queueRef = useRef<SpeechQueue | null>(null)
  // The Assistant page's profile names the assistant and picks its model and
  // voice. Before one is saved, speak and answer in the dashboard's language.
  const [{ profile, profileSaved }] = useState(() => {
    const raw = read(ASSISTANT_PROFILE_KEY)
    return { profile: parseProfile(raw), profileSaved: raw !== null }
  })
  const language = profileSaved ? profile.language : locale

  useEffect(() => { write(BRIEFING_BOARD_KEY, board) }, [board])

  // Every edit records today's values; a timer catches the day rolling over
  // while the page stays open.
  function updateBoard(next: Board | ((b: Board) => Board)) {
    setBoard(b => snapshot(typeof next === 'function' ? next(b) : next))
  }
  useEffect(() => {
    const id = setInterval(() => setBoard(b => snapshot(b)), 60_000)
    return () => clearInterval(id)
  }, [])

  // "/" jumps to the ask bar, as in most dashboards with a command input.
  const askRef = useRef<HTMLInputElement>(null)
  const answerRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !isTyping(e.target)) {
        e.preventDefault()
        askRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => () => {
    abortRef.current?.abort()
    queueRef.current?.stop()
  }, [])

  const { data: keyData } = useQuery<{ apiKey: string }>({
    queryKey: ['unified-key'],
    queryFn: () => apiFetch('/api/settings/api-key'),
  })
  const health = useQuery<{ platforms: HealthPlatformLike[] }>({
    queryKey: ['health'],
    queryFn: () => apiFetch('/api/health'),
    refetchInterval: 30_000,
  })
  const { data: summary } = useQuery<{ totalRequests: number; successRate: number; p50LatencyMs: number | null }>({
    queryKey: ['analytics', 'summary', '24h'],
    queryFn: () => apiFetch('/api/analytics/summary?range=24h'),
    refetchInterval: 60_000,
  })

  const [tzOffset] = useState(() => -new Date().getTimezoneOffset())
  const { data: timeline } = useQuery<HourBucket[]>({
    queryKey: ['analytics', 'timeline', '7d', 'hour', tzOffset],
    queryFn: () => apiFetch(`/api/analytics/timeline?range=7d&interval=hour&tzOffset=${tzOffset}`),
    refetchInterval: 5 * 60_000,
  })
  const requests = useMemo(() => (timeline ? requestTrend(timeline, new Date()) : null), [timeline])

  const gatewayUp = health.isSuccess
  const systems = useMemo(() => systemsFromHealth(health.data?.platforms), [health.data])
  const overall: Overall = health.isPending ? 'checking' : overallLevel(systems, gatewayUp)
  const stats = taskStats(board.tasks)
  const coreLabel = (profileSaved && profile.assistantName.trim()) || t('briefing.core')
  const [graphRef, graphWidth] = useWidth(MAX_W)
  const { w: W, h: H } = graphSize(graphWidth)
  const nodeScale = Math.max(0.75, Math.min(1, W / 900))
  const graph = useMemo(() => layoutGraph(board, W, H, coreLabel), [board, W, H, coreLabel])
  const nodeById = useMemo(() => new Map(graph.nodes.map(n => [n.id, n])), [graph])
  const roles = useMemo(() => new Map(board.agents.map(a => [`agent:${a.id}`, a.role])), [board.agents])

  function cycleTask(taskId: string) {
    updateBoard(b => ({
      ...b,
      tasks: b.tasks.map(x => (x.id === taskId ? { ...x, status: nextStatus(x.status), updatedAt: Date.now() } : x)),
    }))
  }

  function onNodeKey(e: KeyboardEvent, taskId: string) {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); cycleTask(taskId) }
  }

  function stop() {
    abortRef.current?.abort()
    abortRef.current = null
    queueRef.current?.stop()
    queueRef.current = null
    setBusy(false)
    setSpeaking(false)
  }

  function toggleSpeak() {
    if (speak) { queueRef.current?.stop(); queueRef.current = null; setSpeaking(false) }
    setSpeak(s => !s)
  }

  async function ask(userText: string, followUp: boolean) {
    const previous = followUp ? last ?? undefined : undefined
    stop()
    const controller = new AbortController()
    abortRef.current = controller
    setBusy(true)
    setStreaming('')
    const system = buildBriefingSystemPrompt({
      assistantName: coreLabel,
      userName: profile.userName,
      language,
      board,
      systems,
      gateway: {
        up: gatewayUp,
        requests24h: summary?.totalRequests,
        successRate24h: summary?.successRate,
        p50LatencyMs: summary?.p50LatencyMs,
        requestsPrev24h: requests?.prev24h,
      },
      now: new Date(),
    })
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (keyData?.apiKey) headers['Authorization'] = `Bearer ${keyData.apiKey}`
    const body: Record<string, unknown> = { messages: briefingMessages(system, userText, previous), stream: true }
    if (profile.model.trim() && profile.model.trim() !== 'auto') body.model = profile.model.trim()

    const queue = speak
      ? new SpeechQueue({ tts: profile.tts, voice: profile.voice, language }, keyData?.apiKey, m => toast.error(t('briefing.speechFailed', { reason: m })))
      : null
    queueRef.current = queue
    const chunker = new SentenceChunker()
    const say = (parts: string[]) => { if (queue && queueRef.current === queue) parts.forEach(p => queue.enqueue(p)) }
    if (queue) setSpeaking(true)

    let answer = ''
    try {
      const res = await fetch(`${apiBase()}/v1/chat/completions`, {
        method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal,
      })
      if (!res.ok) throw new Error(await errorMessage(res))
      if (res.body && (res.headers.get('Content-Type') ?? '').includes('text/event-stream')) {
        const result = await readChatStream(res.body, {
          onDelta: d => { answer += d; setStreaming(answer); say(chunker.push(d)) },
        })
        if (result.error && !answer) throw new Error(result.error)
      } else {
        const data = await res.json()
        answer = data.choices?.[0]?.message?.content ?? ''
        say(chunker.push(answer))
      }
      say(chunker.flush())
      if (!answer.trim()) throw new Error(t('briefing.emptyAnswer'))
      const next = { question: userText, answer, at: Date.now() }
      setLast(next)
      write(BRIEFING_LAST_KEY, next)
    } catch (err) {
      if (!controller.signal.aborted) {
        toast.error(t('briefing.failed', { reason: err instanceof Error ? err.message : String(err) }))
        queue?.stop()
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null
        setBusy(false)
        setStreaming(null)
      }
      if (queue) {
        void queue.idle().then(() => {
          if (queueRef.current === queue) { queueRef.current = null; setSpeaking(false) }
        })
      }
    }
  }

  const today = dayKey(new Date())
  const shortDay = (day: string) => {
    const [y, mo, d] = day.split('-').map(Number)
    return new Date(y, mo - 1, d).toLocaleDateString(locale, { month: 'short', day: 'numeric' })
  }

  function tileDelta(d: Delta | null, higherIsBetter: boolean, kind: 'percent' | 'count'): TileDelta | null {
    if (!d) return null
    const direction = d.change > 0 ? 'up' : d.change < 0 ? 'down' : 'flat'
    const sign = d.change > 0 ? '+' : ''
    const text = kind === 'percent' && d.pct !== null
      ? `${Math.abs(d.pct) >= 10 ? Math.round(Math.abs(d.pct)) : Math.abs(Math.round(d.pct * 10) / 10)}%`
      : `${sign}${d.change.toLocaleString(locale)}`
    return {
      text,
      period: d.yesterday ? t('briefing.vsYesterday') : t('briefing.vsDay', { day: shortDay(d.sinceDay) }),
      tone: deltaTone(d.change, higherIsBetter),
      direction,
    }
  }

  function requestDelta(cur: number, prev: number): TileDelta | null {
    if (cur === 0 && prev === 0) return null
    const change = cur - prev
    return {
      text: prev === 0 ? `+${cur.toLocaleString(locale)}` : `${Math.round(Math.abs(change / prev) * 100)}%`,
      period: t('briefing.vsPrev24h'),
      // More traffic is neither good nor bad news on its own.
      tone: 'flat',
      direction: change > 0 ? 'up' : change < 0 ? 'down' : 'flat',
    }
  }

  function daySpark(series: DayValue[], display: (v: number) => string): SparkPoint[] | undefined {
    if (series.length < 2) return undefined
    return series.map(e => ({ label: e.day === today ? t('briefing.today') : shortDay(e.day), value: e.value, display: display(e.value) }))
  }

  const shown = streaming ?? last?.answer ?? ''
  const active = busy || speaking

  return (
    <div className="dark min-h-0 flex-1 overflow-y-auto bg-[radial-gradient(ellipse_at_center,#0b1724_0%,#03060a_70%)] text-slate-200">
      <div className="mx-auto max-w-[1600px] px-4 pb-6 sm:px-6">
        {/* Pinned ask bar */}
        <div className="sticky top-0 z-20 -mx-4 mb-4 border-b border-white/5 bg-[#03060a]/75 px-4 py-3 backdrop-blur-xl sm:-mx-6 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="hidden shrink-0 items-center gap-2 font-mono text-xs tracking-[0.3em] text-cyan-300 md:flex">
              <span className="relative flex size-2">
                <span className="absolute inline-flex size-full rounded-full bg-rose-500 opacity-75 motion-safe:animate-ping" />
                <span className="relative inline-flex size-2 rounded-full bg-rose-500" />
              </span>
              BRIEFING · LIVE
            </div>
            <form
              className="relative min-w-0 flex-1"
              onSubmit={e => {
                e.preventDefault()
                const q = question.trim()
                if (!q) return
                void ask(q, true)
                setQuestion('')
                answerRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
              }}
            >
              <Sparkles className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-cyan-300/80" aria-hidden />
              <input
                ref={askRef}
                value={question}
                onChange={e => setQuestion(e.target.value)}
                placeholder={t('briefing.askBar', { name: coreLabel })}
                aria-label={t('briefing.askBar', { name: coreLabel })}
                className="h-10 w-full rounded-full border border-white/10 bg-white/[0.04] pl-9 pr-20 text-sm text-slate-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)] outline-none transition placeholder:text-slate-500 focus:border-cyan-300/40 focus:bg-white/[0.06] focus:ring-2 focus:ring-cyan-400/20"
              />
              <kbd className="pointer-events-none absolute right-11 top-1/2 hidden -translate-y-1/2 rounded border border-white/10 px-1.5 font-mono text-[10px] text-slate-500 sm:block" aria-hidden>/</kbd>
              <button
                type="submit"
                disabled={!question.trim()}
                aria-label={t('briefing.ask')}
                className="absolute right-1.5 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-full bg-cyan-400 text-slate-950 transition hover:bg-cyan-300 disabled:bg-white/10 disabled:text-slate-500"
              >
                <Send className="size-3.5" />
              </button>
            </form>
            <LiveClock locale={locale} />
          </div>
        </div>

        <div className="mb-5">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-50">{t('briefing.title')}</h1>
          <p className="text-sm text-slate-400">{t('briefing.description')}</p>
        </div>

        {/* Metric row */}
        <div className="mb-4 grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-3">
          {board.metrics.map(m => (
            <StatTile
              key={m.id}
              label={m.label}
              value={`${m.prefix}${compactNumber(m.value, locale)}`}
              delta={tileDelta(dayDelta(m.history, m.value, today), m.higherIsBetter, 'percent')}
              sub={m.target > 0 ? t('briefing.ofTarget', { target: `${m.prefix}${compactNumber(m.target, locale)}` }) : undefined}
              gauge={m.target > 0 ? { fraction: m.value / m.target, label: t('briefing.goalProgress', { name: m.label }) } : undefined}
              spark={daySpark(sparkSeries(m.history, m.value, today), v => `${m.prefix}${compactNumber(v, locale)}`)}
            />
          ))}
          <StatTile
            label={t('briefing.tile.tasks')}
            value={`${stats.done}/${stats.total}`}
            delta={tileDelta(dayDelta(board.doneHistory, stats.done, today), true, 'count')}
            sub={t('briefing.taskSummary', { running: stats.running, blocked: stats.blocked })}
            gauge={stats.total ? { fraction: stats.done / stats.total, label: t('briefing.goalProgress', { name: t('briefing.tile.tasks') }) } : undefined}
            spark={daySpark(sparkSeries(board.doneHistory, stats.done, today), v => t('briefing.doneCount', { count: v }))}
          />
          <StatTile
            label={t('briefing.tile.requests')}
            value={summary ? compactNumber(summary.totalRequests, locale) : '—'}
            delta={requests ? requestDelta(requests.last24h, requests.prev24h) : null}
            sub={summary && summary.totalRequests > 0 ? t('briefing.successRate', { rate: summary.successRate }) : undefined}
            spark={requests && requests.daily.some(v => v > 0) ? requests.daily.map((v, i, all) => ({
              label: i === all.length - 1 ? t('briefing.last24h') : t('briefing.daysAgo', { count: all.length - 1 - i }),
              value: v,
              display: compactNumber(v, locale),
            })) : undefined}
          />
        </div>

        <div className="grid gap-4 xl:grid-cols-[1fr_360px]">
          {/* Node graph */}
          <section ref={graphRef} className="relative overflow-hidden rounded-xl border border-white/10 bg-slate-950/50 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]">
            <h2 className="absolute left-4 top-3 font-mono text-[11px] uppercase tracking-[0.2em] text-cyan-300/70">{t('briefing.graph')}</h2>
            <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full" role="group" aria-label={t('briefing.graph')}>
              <defs>
                <pattern id="briefing-grid" width="40" height="40" patternUnits="userSpaceOnUse">
                  <path d="M 40 0 L 0 0 0 40" fill="none" stroke="#0e2a36" strokeWidth="1" />
                </pattern>
                <filter id="briefing-glow"><feGaussianBlur stdDeviation="4" /></filter>
              </defs>
              <rect width={W} height={H} fill="url(#briefing-grid)" />
              {graph.edges.map(e => {
                const a = nodeById.get(e.from)!
                const b = nodeById.get(e.to)!
                return (
                  <line
                    key={`${e.from}-${e.to}`}
                    x1={a.x} y1={a.y} x2={b.x} y2={b.y}
                    stroke={e.active ? '#22d3ee' : '#1e3a4a'}
                    strokeWidth={e.active ? 2 : 1.25}
                    strokeDasharray={e.active ? '6 6' : undefined}
                    className={e.active ? 'briefing-flow' : undefined}
                  />
                )
              })}
              {graph.nodes.map(n => {
                const color = nodeColor[n.state]
                const r = n.kind === 'core' ? 38 * nodeScale : n.kind === 'agent' ? 32 * nodeScale : 9
                const taskId = n.kind === 'task' ? n.id.slice(5) : null
                const status = taskId ? t(statusKey[n.state as TaskStatus]) : ''
                const label = placeLabel(n, W)
                return (
                  <g
                    key={n.id}
                    transform={`translate(${n.x},${n.y})`}
                    className={taskId ? 'briefing-node cursor-pointer outline-none' : undefined}
                    onClick={taskId ? () => cycleTask(taskId) : undefined}
                    onKeyDown={taskId ? e => onNodeKey(e, taskId) : undefined}
                    tabIndex={taskId ? 0 : undefined}
                    role={taskId ? 'button' : undefined}
                    aria-label={taskId ? `${n.label}: ${status}. ${t('briefing.clickToCycle')}` : undefined}
                  >
                    <title>{taskId ? `${n.label} · ${status}` : n.kind === 'agent' ? [n.label, roles.get(n.id)].filter(Boolean).join(' · ') : n.label}</title>
                    {taskId && <circle r={r + 8} fill="transparent" className="briefing-focus" />}
                    {(n.kind !== 'task' || n.state === 'running') && (
                      <circle
                        r={r + 6}
                        fill={color}
                        opacity={0.25}
                        filter="url(#briefing-glow)"
                        className={n.state === 'working' || n.state === 'core' ? 'motion-safe:animate-pulse' : undefined}
                      />
                    )}
                    <circle r={r} fill="#04121a" stroke={color} strokeWidth={n.kind === 'task' ? 2 : 2.5} />
                    {n.kind === 'task' && n.state === 'done' && <circle r={4} fill={color} />}
                    {n.kind === 'task' && n.state === 'blocked' && <path d="M-3.5,-3.5 L3.5,3.5 M3.5,-3.5 L-3.5,3.5" stroke={color} strokeWidth={2} />}
                    {n.kind === 'core' && <Radio x={-12 * nodeScale} y={-20 * nodeScale} width={24 * nodeScale} height={24 * nodeScale} color={color} aria-hidden />}
                    <text
                      x={label.dx}
                      y={n.kind === 'core' ? 18 * nodeScale : label.dy}
                      textAnchor={label.anchor}
                      className="pointer-events-none select-none font-mono"
                      fontSize={n.kind === 'task' ? 12 : n.kind === 'agent' ? 11 : 13}
                      fill={n.kind === 'task' ? (n.state === 'done' ? '#64748b' : '#94a3b8') : '#e2e8f0'}
                      textDecoration={n.state === 'done' ? 'line-through' : undefined}
                    >
                      {fitLabel(n.label, label.cells)}
                    </text>
                  </g>
                )
              })}
              {board.agents.length === 0 && board.tasks.length === 0 && (
                <text x={W / 2} y={H / 2 + 70} textAnchor="middle" fill="#64748b" fontSize={14}>{t('briefing.emptyBoard')}</text>
              )}
            </svg>
            <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-cyan-500/10 px-4 py-2 font-mono text-[11px] text-slate-400">
              {TASK_STATUSES.map(s => (
                <span key={s} className="flex items-center gap-1.5">
                  <span className="inline-block size-2 rounded-full" style={{ background: nodeColor[s] }} />
                  {t(statusKey[s])}
                </span>
              ))}
              <span className="ml-auto">{t('briefing.clickToCycle')}</span>
            </div>
          </section>

          <div className="flex min-w-0 flex-col gap-4">
            {/* Systems */}
            <Panel title={t('briefing.panel.systems')}>
              <div className="mb-3 flex items-center gap-2 text-sm">
                <span className={`inline-block size-2.5 rounded-full ${levelDot[overall]}`} />
                <span className="text-slate-100">{t('briefing.gateway')}</span>
                <span className="ml-auto font-mono text-xs text-slate-400" aria-live="polite">
                  {overall === 'checking' ? t('briefing.checking') : gatewayUp ? t(`briefing.level.${overall}`) : t('briefing.offline')}
                </span>
              </div>
              {summary?.p50LatencyMs ? (
                <div className="mb-3 font-mono text-xs text-slate-400">p50 {Math.round(summary.p50LatencyMs)} ms</div>
              ) : null}
              {systems.length === 0 ? (
                <p className="text-xs text-slate-500">{gatewayUp ? t('briefing.noSystems') : ''}</p>
              ) : (
                <ul className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
                  {systems.map(s => (
                    <li key={s.name} className="flex items-center gap-2 font-mono text-xs">
                      <span className={`inline-block size-2 shrink-0 rounded-full ${levelDot[s.level]}`} />
                      <span className="truncate text-slate-300">{s.name}</span>
                      <span className="sr-only">{t(`briefing.level.${s.level}`)}</span>
                      <span className="ml-auto tabular-nums text-slate-500">{s.healthy}/{s.total}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>

            {/* Assistant briefing */}
            <Panel title={t('briefing.panel.briefing', { name: coreLabel })} className="flex flex-1 flex-col">
              <div className="mb-3 flex items-center gap-2">
                {active ? (
                  <Button size="sm" variant="secondary" onClick={stop}><Square className="size-4" />{t('briefing.stop')}</Button>
                ) : (
                  <Button size="sm" onClick={() => void ask(t('briefing.briefMe'), false)}><Mic className="size-4" />{t('briefing.start')}</Button>
                )}
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={speak ? t('briefing.mute') : t('briefing.unmute')}
                  aria-pressed={speak}
                  title={speak ? t('briefing.mute') : t('briefing.unmute')}
                  onClick={toggleSpeak}
                >
                  {speak ? <Volume2 className="size-4" /> : <VolumeX className="size-4" />}
                </Button>
                <span className="ml-auto font-mono text-[11px] text-slate-500" aria-live="polite">
                  {busy ? t('briefing.thinking') : speaking ? t('briefing.speaking') : last ? t('briefing.updatedAt', { time: new Date(last.at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }) }) : ''}
                </span>
              </div>
              <div ref={answerRef} className="max-h-96 min-h-40 flex-1 scroll-mt-20 overflow-y-auto rounded-lg border border-white/5 bg-black/30 p-3 text-slate-200" aria-live="polite" aria-busy={busy}>
                {shown
                  ? <Markdown className="[&_p]:my-1.5 [&_ul]:my-1.5">{shown}</Markdown>
                  : <span className="text-sm text-slate-500">{busy ? t('briefing.thinking') : t('briefing.empty')}</span>}
              </div>
            </Panel>
          </div>
        </div>

        {/* Board editor */}
        <div className="mt-4 flex items-center gap-2">
          <Button size="sm" variant="outline" aria-expanded={editing} onClick={() => setEditing(e => !e)}>
            {editing ? t('briefing.closeEditor') : t('briefing.editBoard')}
          </Button>
          {editing && (
            <ConfirmButton size="sm" onConfirm={() => updateBoard(defaultBoard(defaultText(t)))} confirmLabel={t('briefing.resetConfirm')}>
              <RotateCcw className="size-4" />{t('briefing.reset')}
            </ConfirmButton>
          )}
        </div>
        {editing && (
          <div className="mt-3 grid gap-4 lg:grid-cols-3">
            <Panel title={t('briefing.panel.metrics')}>
              <div className="space-y-2">
                <div className="grid grid-cols-[1fr_3rem_1fr_1fr_2rem_2rem] gap-1.5 text-[11px] text-slate-500">
                  <span>{t('briefing.metricLabel')}</span><span>{t('briefing.metricPrefix')}</span><span>{t('briefing.metricValue')}</span><span>{t('briefing.metricTarget')}</span><span /><span />
                </div>
                {board.metrics.map(m => {
                  const set = (patch: Partial<BoardMetric>) => updateBoard(b => ({ ...b, metrics: b.metrics.map(x => x.id === m.id ? { ...x, ...patch } : x) }))
                  return (
                    <div key={m.id} className="grid grid-cols-[1fr_3rem_1fr_1fr_2rem_2rem] items-center gap-1.5">
                      <Input aria-label={t('briefing.metricLabel')} value={m.label} onChange={e => set({ label: e.target.value })} />
                      <Input aria-label={t('briefing.metricPrefix')} value={m.prefix} onChange={e => set({ prefix: e.target.value })} />
                      <Input aria-label={t('briefing.metricValue')} type="number" inputMode="decimal" value={m.value} onChange={e => set({ value: Number(e.target.value) || 0 })} />
                      <Input aria-label={t('briefing.metricTarget')} type="number" inputMode="decimal" min={0} value={m.target} onChange={e => set({ target: Math.max(0, Number(e.target.value) || 0) })} />
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={m.higherIsBetter ? t('briefing.higherIsBetter') : t('briefing.lowerIsBetter')}
                        title={m.higherIsBetter ? t('briefing.higherIsBetter') : t('briefing.lowerIsBetter')}
                        onClick={() => set({ higherIsBetter: !m.higherIsBetter })}
                      >
                        {m.higherIsBetter ? <TrendingUp className="size-4 text-emerald-400" /> : <TrendingDown className="size-4 text-rose-400" />}
                      </Button>
                      <Button size="icon-sm" variant="ghost" aria-label={t('briefing.remove')} onClick={() => updateBoard(b => ({ ...b, metrics: b.metrics.filter(x => x.id !== m.id) }))}><Trash2 className="size-4" /></Button>
                    </div>
                  )
                })}
                <p className="text-[11px] text-slate-500">{t('briefing.metricHint')}</p>
                <Button size="sm" variant="secondary" onClick={() => updateBoard(b => ({ ...b, metrics: [...b.metrics, { id: newId(), label: t('briefing.newMetric'), value: 0, target: 0, prefix: '', higherIsBetter: true, history: [] }] }))}>
                  <Plus className="size-4" />{t('briefing.addMetric')}
                </Button>
              </div>
            </Panel>

            <Panel title={t('briefing.panel.agents')}>
              <ul className="mb-2 space-y-1.5">
                {board.agents.map(a => {
                  const set = (patch: Partial<typeof a>) => updateBoard(b => ({ ...b, agents: b.agents.map(x => x.id === a.id ? { ...x, ...patch } : x) }))
                  return (
                    <li key={a.id} className="grid grid-cols-[1fr_1.4fr_2rem] items-center gap-1.5">
                      <Input aria-label={t('briefing.agentName')} value={a.name} onChange={e => set({ name: e.target.value })} />
                      <Input aria-label={t('briefing.agentRole')} placeholder={t('briefing.agentRole')} value={a.role} onChange={e => set({ role: e.target.value })} />
                      <Button size="icon-sm" variant="ghost" aria-label={t('briefing.remove')} onClick={() => updateBoard(b => ({ ...b, agents: b.agents.filter(x => x.id !== a.id), tasks: b.tasks.map(x => x.agentId === a.id ? { ...x, agentId: '' } : x) }))}><Trash2 className="size-4" /></Button>
                    </li>
                  )
                })}
              </ul>
              <form
                className="flex gap-2"
                onSubmit={e => { e.preventDefault(); const name = newAgent.trim(); if (!name) return; updateBoard(b => ({ ...b, agents: [...b.agents, { id: newId(), name, role: '' }] })); setNewAgent('') }}
              >
                <Input value={newAgent} onChange={e => setNewAgent(e.target.value)} placeholder={t('briefing.agentName')} aria-label={t('briefing.agentName')} />
                <Button type="submit" size="sm" variant="secondary" disabled={!newAgent.trim()}><Plus className="size-4" />{t('briefing.addAgent')}</Button>
              </form>
            </Panel>

            <Panel title={t('briefing.panel.tasks')}>
              <ul className="mb-2 max-h-72 space-y-1.5 overflow-y-auto pr-1">
                {board.tasks.map(task => (
                  <li key={task.id} className="flex items-center gap-1.5 text-sm">
                    <button
                      type="button"
                      className="w-20 shrink-0 rounded border border-slate-700 px-1.5 py-0.5 font-mono text-[11px] hover:bg-slate-800"
                      style={{ color: nodeColor[task.status] }}
                      onClick={() => cycleTask(task.id)}
                      aria-label={`${task.title}: ${t(statusKey[task.status])}. ${t('briefing.clickToCycle')}`}
                    >
                      {t(statusKey[task.status])}
                    </button>
                    <span className="min-w-0 flex-1 truncate text-slate-200" title={task.title}>{task.title}</span>
                    <select
                      aria-label={t('briefing.assignTo')}
                      className="h-7 w-24 shrink-0 rounded-md border border-input bg-transparent px-1 text-xs text-slate-400"
                      value={task.agentId}
                      onChange={e => updateBoard(b => ({ ...b, tasks: b.tasks.map(x => x.id === task.id ? { ...x, agentId: e.target.value, updatedAt: Date.now() } : x) }))}
                    >
                      <option value="" className="bg-slate-900">{t('briefing.unassigned')}</option>
                      {board.agents.map(a => <option key={a.id} value={a.id} className="bg-slate-900">{a.name}</option>)}
                    </select>
                    <Button size="icon-sm" variant="ghost" aria-label={t('briefing.remove')} onClick={() => updateBoard(b => ({ ...b, tasks: b.tasks.filter(x => x.id !== task.id) }))}><Trash2 className="size-4" /></Button>
                  </li>
                ))}
              </ul>
              <form
                className="flex flex-col gap-2"
                onSubmit={e => {
                  e.preventDefault()
                  const title = newTask.title.trim()
                  if (!title) return
                  updateBoard(b => ({ ...b, tasks: [...b.tasks, { id: newId(), title, agentId: b.agents.some(a => a.id === newTask.agentId) ? newTask.agentId : '', status: 'todo', updatedAt: Date.now() }] }))
                  setNewTask(n => ({ ...n, title: '' }))
                }}
              >
                <Input value={newTask.title} onChange={e => setNewTask(n => ({ ...n, title: e.target.value }))} placeholder={t('briefing.taskTitle')} aria-label={t('briefing.taskTitle')} />
                <div className="flex gap-2">
                  <select
                    aria-label={t('briefing.assignTo')}
                    className="h-8 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 text-sm"
                    value={board.agents.some(a => a.id === newTask.agentId) ? newTask.agentId : ''}
                    onChange={e => setNewTask(n => ({ ...n, agentId: e.target.value }))}
                  >
                    <option value="" className="bg-slate-900">{t('briefing.unassigned')}</option>
                    {board.agents.map(a => <option key={a.id} value={a.id} className="bg-slate-900">{a.name}</option>)}
                  </select>
                  <Button type="submit" size="sm" variant="secondary" disabled={!newTask.title.trim()}><Plus className="size-4" />{t('briefing.addTask')}</Button>
                </div>
              </form>
            </Panel>
          </div>
        )}
      </div>
    </div>
  )
}

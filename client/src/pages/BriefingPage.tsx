import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Mic, Plus, Radio, Send, Square, Trash2, Volume2, VolumeX } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useI18n } from '@/i18n'
import { apiFetch } from '@/lib/api'
import { toast } from '@/lib/toast'
import { readChatStream } from '@/lib/playground-stream'
import { ASSISTANT_PROFILE_KEY, SentenceChunker, parseProfile, speakable } from '@/lib/assistant'
import {
  BRIEFING_BOARD_KEY,
  TASK_STATUSES,
  buildBriefingSystemPrompt,
  layoutGraph,
  nextStatus,
  overallLevel,
  parseBoard,
  systemsFromHealth,
  taskStats,
  type Board,
  type BoardMetric,
  type GraphNode,
  type HealthPlatformLike,
  type SystemLevel,
  type TaskStatus,
} from '@/lib/briefing'

// A live "briefing" control room on top of the gateway: a node graph of the
// user's agents and their tasks, business metric panels, the gateway's own
// provider health as a SYSTEMS panel, and an assistant that reads all of it
// back as a short briefing through /v1/chat/completions (optionally spoken
// with the browser's voice). The board lives in localStorage; the systems
// and request numbers come from /api/health and /api/analytics.

const W = 1000
const H = 620

function newId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`
}

function apiBase(): string {
  return import.meta.env.BASE_URL.replace(/\/$/, '')
}

function loadBoard(): Board {
  try { return parseBoard(localStorage.getItem(BRIEFING_BOARD_KEY)) } catch { return parseBoard(null) }
}

function loadProfile() {
  try { return parseProfile(localStorage.getItem(ASSISTANT_PROFILE_KEY)) } catch { return parseProfile(null) }
}

const levelDot: Record<SystemLevel, string> = {
  ok: 'bg-emerald-400 shadow-[0_0_8px_#34d399]',
  degraded: 'bg-amber-400 shadow-[0_0_8px_#fbbf24]',
  down: 'bg-rose-500 shadow-[0_0_8px_#f43f5e]',
}

const nodeColor: Record<GraphNode['state'], string> = {
  core: '#22d3ee',
  working: '#34d399',
  blocked: '#f43f5e',
  idle: '#64748b',
  running: '#22d3ee',
  todo: '#475569',
  done: '#10b981',
}

const statusKey: Record<TaskStatus, string> = {
  todo: 'briefing.status.todo',
  running: 'briefing.status.running',
  blocked: 'briefing.status.blocked',
  done: 'briefing.status.done',
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s
}

function formatMetric(m: BoardMetric): string {
  return `${m.prefix}${m.value.toLocaleString()}`
}

function Panel({ title, children, className = '' }: { title: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={`rounded-lg border border-cyan-500/15 bg-slate-950/70 p-4 backdrop-blur ${className}`}>
      <h2 className="mb-3 font-mono text-[11px] tracking-[0.2em] text-cyan-300/70">{title}</h2>
      {children}
    </section>
  )
}

function MetricTile({ label, value, sub, progress }: { label: string; value: string; sub?: string; progress?: number }) {
  return (
    <div className="rounded-lg border border-cyan-500/15 bg-slate-950/70 p-4">
      <div className="font-mono text-[11px] tracking-[0.2em] text-cyan-300/70">{label}</div>
      <div className="mt-1 font-mono text-3xl font-semibold tabular-nums text-slate-50">{value}</div>
      {sub && <div className="mt-1 text-xs text-slate-400">{sub}</div>}
      {progress !== undefined && (
        <div className="mt-2 h-1 overflow-hidden rounded bg-slate-800">
          <div className="h-full bg-cyan-400" style={{ width: `${Math.min(100, Math.max(0, progress * 100))}%` }} />
        </div>
      )}
    </div>
  )
}

export default function BriefingPage() {
  const { t } = useI18n()
  const [board, setBoard] = useState<Board>(loadBoard)
  const [now, setNow] = useState(() => new Date())
  const [briefing, setBriefing] = useState('')
  const [busy, setBusy] = useState(false)
  const [speak, setSpeak] = useState(true)
  const [question, setQuestion] = useState('')
  const [editing, setEditing] = useState(false)
  const [newTask, setNewTask] = useState({ title: '', agentId: '' })
  const [newAgent, setNewAgent] = useState('')
  const abortRef = useRef<AbortController | null>(null)
  const [profile] = useState(loadProfile)

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(id)
  }, [])

  useEffect(() => {
    try { localStorage.setItem(BRIEFING_BOARD_KEY, JSON.stringify(board)) } catch { /* storage blocked */ }
  }, [board])

  useEffect(() => () => {
    abortRef.current?.abort()
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel()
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

  const gatewayUp = health.isSuccess
  const systems = useMemo(() => systemsFromHealth(health.data?.platforms), [health.data])
  const overall = overallLevel(systems, gatewayUp)
  const stats = taskStats(board.tasks)
  const coreLabel = profile.assistantName || t('briefing.core')
  const graph = useMemo(() => layoutGraph(board, W, H, coreLabel), [board, coreLabel])
  const nodeById = useMemo(() => new Map(graph.nodes.map(n => [n.id, n])), [graph])

  function updateBoard(fn: (b: Board) => Board) {
    setBoard(b => fn(b))
  }

  function cycleTask(taskId: string) {
    updateBoard(b => ({
      ...b,
      tasks: b.tasks.map(x => (x.id === taskId ? { ...x, status: nextStatus(x.status), updatedAt: Date.now() } : x)),
    }))
  }

  function speakSentence(s: string) {
    if (typeof speechSynthesis === 'undefined') return
    const u = new SpeechSynthesisUtterance(speakable(s))
    u.lang = profile.language || 'ko-KR'
    const voice = speechSynthesis.getVoices().find(v => v.name === profile.voice)
      ?? speechSynthesis.getVoices().find(v => v.lang === u.lang)
    if (voice) u.voice = voice
    speechSynthesis.speak(u)
  }

  function stop() {
    abortRef.current?.abort()
    abortRef.current = null
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel()
    setBusy(false)
  }

  async function ask(userText: string) {
    stop()
    const controller = new AbortController()
    abortRef.current = controller
    setBusy(true)
    setBriefing('')
    const system = buildBriefingSystemPrompt({
      assistantName: coreLabel,
      userName: profile.userName,
      language: profile.language,
      board,
      systems,
      gateway: {
        up: gatewayUp,
        requests24h: summary?.totalRequests,
        successRate24h: summary?.successRate,
        p50LatencyMs: summary?.p50LatencyMs,
      },
      now: new Date(),
    })
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (keyData?.apiKey) headers['Authorization'] = `Bearer ${keyData.apiKey}`
    const body: Record<string, unknown> = {
      messages: [{ role: 'system', content: system }, { role: 'user', content: userText }],
      stream: true,
    }
    if (profile.model.trim() && profile.model.trim() !== 'auto') body.model = profile.model.trim()
    const chunker = new SentenceChunker()
    const say = (parts: string[]) => { if (speak) parts.forEach(speakSentence) }
    let answer = ''
    try {
      const res = await fetch(`${apiBase()}/v1/chat/completions`, {
        method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal,
      })
      if (!res.ok) {
        const err = await res.json().catch(() => null) as { error?: { message?: string } } | null
        throw new Error(err?.error?.message || `HTTP ${res.status}`)
      }
      if (res.body && (res.headers.get('Content-Type') ?? '').includes('text/event-stream')) {
        const result = await readChatStream(res.body, {
          onDelta: d => { answer += d; setBriefing(answer); say(chunker.push(d)) },
        })
        if (result.error && !answer) throw new Error(result.error)
      } else {
        const data = await res.json()
        answer = data.choices?.[0]?.message?.content ?? ''
        setBriefing(answer)
        say(chunker.push(answer))
      }
      say(chunker.flush())
    } catch (err) {
      if (!controller.signal.aborted) {
        toast.error(t('briefing.failed', { reason: err instanceof Error ? err.message : String(err) }))
      }
    } finally {
      if (abortRef.current === controller) { abortRef.current = null; setBusy(false) }
    }
  }

  const clock = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  const date = now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })

  return (
    <div className="dark min-h-0 flex-1 overflow-y-auto bg-[radial-gradient(ellipse_at_center,#0b1724_0%,#03060a_70%)] px-4 py-6 text-slate-200 sm:px-6">
      {/* Header */}
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 font-mono text-xs tracking-[0.3em] text-cyan-300">
            <span className="relative flex size-2">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-rose-500 opacity-75" />
              <span className="relative inline-flex size-2 rounded-full bg-rose-500" />
            </span>
            BRIEFING · LIVE
          </div>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-slate-50">{t('briefing.title')}</h1>
          <p className="text-sm text-slate-400">{t('briefing.description')}</p>
        </div>
        <div className="text-right">
          <div className="font-mono text-3xl tabular-nums text-slate-50">{clock}</div>
          <div className="text-xs text-slate-400">{date}</div>
        </div>
      </div>

      {/* Metric row */}
      <div className="mb-4 grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-3">
        {board.metrics.map(m => (
          <MetricTile
            key={m.id}
            label={m.label}
            value={formatMetric(m)}
            sub={m.target > 0 ? t('briefing.ofTarget', { target: `${m.prefix}${m.target.toLocaleString()}` }) : undefined}
            progress={m.target > 0 ? m.value / m.target : undefined}
          />
        ))}
        <MetricTile
          label="TASKS"
          value={`${stats.done}/${stats.total}`}
          sub={t('briefing.taskSummary', { running: stats.running, blocked: stats.blocked })}
          progress={stats.total ? stats.done / stats.total : 0}
        />
        <MetricTile
          label="REQUESTS · 24H"
          value={summary ? summary.totalRequests.toLocaleString() : '—'}
          sub={summary ? t('briefing.successRate', { rate: summary.successRate }) : undefined}
        />
      </div>

      <div className="grid gap-4 xl:grid-cols-[1fr_340px]">
        {/* Node graph */}
        <section className="relative overflow-hidden rounded-lg border border-cyan-500/15 bg-slate-950/60">
          <div className="absolute left-4 top-3 font-mono text-[11px] tracking-[0.2em] text-cyan-300/70">{t('briefing.graph')}</div>
          <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full" role="img" aria-label={t('briefing.graph')}>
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
              const r = n.kind === 'core' ? 38 : n.kind === 'agent' ? 32 : 9
              const taskId = n.kind === 'task' ? n.id.slice(5) : null
              return (
                <g
                  key={n.id}
                  transform={`translate(${n.x},${n.y})`}
                  className={taskId ? 'cursor-pointer' : undefined}
                  onClick={taskId ? () => cycleTask(taskId) : undefined}
                >
                  {taskId && <title>{`${n.label} · ${t(statusKey[n.state as TaskStatus])} · ${t('briefing.clickToCycle')}`}</title>}
                  {(n.kind !== 'task' || n.state === 'running') && (
                    <circle r={r + 6} fill={color} opacity={0.25} filter="url(#briefing-glow)" className={n.state === 'working' || n.state === 'core' ? 'animate-pulse' : undefined} />
                  )}
                  <circle r={r} fill="#04121a" stroke={color} strokeWidth={n.kind === 'task' ? 2 : 2.5} />
                  {n.kind === 'task' && n.state === 'done' && <circle r={4} fill={color} />}
                  {n.kind === 'core' && <Radio x={-12} y={-20} width={24} height={24} color={color} />}
                  <text
                    y={n.kind === 'core' ? 18 : n.kind === 'agent' ? 5 : 24}
                    textAnchor="middle"
                    className="select-none font-mono"
                    fontSize={n.kind === 'task' ? 12 : n.kind === 'agent' ? 11 : 13}
                    fill={n.kind === 'task' ? '#94a3b8' : '#e2e8f0'}
                  >
                    {truncate(n.label, n.kind === 'task' ? 22 : 10)}
                  </text>
                </g>
              )
            })}
          </svg>
          <div className="flex flex-wrap gap-4 border-t border-cyan-500/10 px-4 py-2 font-mono text-[11px] text-slate-400">
            {TASK_STATUSES.map(s => (
              <span key={s} className="flex items-center gap-1.5">
                <span className="inline-block size-2 rounded-full" style={{ background: nodeColor[s] }} />
                {t(statusKey[s])}
              </span>
            ))}
            <span className="ml-auto">{t('briefing.clickToCycle')}</span>
          </div>
        </section>

        <div className="flex flex-col gap-4">
          {/* Systems */}
          <Panel title="SYSTEMS">
            <div className="mb-3 flex items-center gap-2 text-sm">
              <span className={`inline-block size-2.5 rounded-full ${levelDot[overall]}`} />
              <span className="text-slate-100">{t('briefing.gateway')}</span>
              <span className="ml-auto font-mono text-xs text-slate-400">
                {gatewayUp ? t(`briefing.level.${overall}`) : t('briefing.offline')}
              </span>
            </div>
            {summary?.p50LatencyMs ? (
              <div className="mb-3 font-mono text-xs text-slate-400">p50 {Math.round(summary.p50LatencyMs)} ms</div>
            ) : null}
            {systems.length === 0 ? (
              <p className="text-xs text-slate-500">{t('briefing.noSystems')}</p>
            ) : (
              <ul className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
                {systems.map(s => (
                  <li key={s.name} className="flex items-center gap-2 font-mono text-xs">
                    <span className={`inline-block size-2 rounded-full ${levelDot[s.level]}`} />
                    <span className="text-slate-300">{s.name}</span>
                    <span className="ml-auto tabular-nums text-slate-500">{s.healthy}/{s.total}</span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          {/* Assistant briefing */}
          <Panel title={`${coreLabel.toUpperCase()} · BRIEFING`} className="flex-1">
            <div className="mb-3 flex gap-2">
              {busy ? (
                <Button size="sm" variant="secondary" onClick={stop}><Square className="size-4" />{t('briefing.stop')}</Button>
              ) : (
                <Button size="sm" onClick={() => void ask(t('briefing.briefMe'))}><Mic className="size-4" />{t('briefing.start')}</Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                aria-label={speak ? t('briefing.mute') : t('briefing.unmute')}
                title={speak ? t('briefing.mute') : t('briefing.unmute')}
                onClick={() => { setSpeak(s => !s); if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel() }}
              >
                {speak ? <Volume2 className="size-4" /> : <VolumeX className="size-4" />}
              </Button>
            </div>
            <div className="min-h-32 whitespace-pre-wrap rounded border border-slate-800 bg-black/40 p-3 text-sm leading-relaxed text-slate-200">
              {briefing || <span className="text-slate-500">{busy ? t('briefing.thinking') : t('briefing.empty')}</span>}
            </div>
            <form
              className="mt-3 flex gap-2"
              onSubmit={e => { e.preventDefault(); if (question.trim()) { void ask(question.trim()); setQuestion('') } }}
            >
              <Input value={question} onChange={e => setQuestion(e.target.value)} placeholder={t('briefing.askPlaceholder')} />
              <Button type="submit" size="sm" disabled={!question.trim()} aria-label={t('briefing.ask')}><Send className="size-4" /></Button>
            </form>
          </Panel>
        </div>
      </div>

      {/* Board editor */}
      <div className="mt-4">
        <Button size="sm" variant="outline" onClick={() => setEditing(e => !e)}>
          {editing ? t('briefing.closeEditor') : t('briefing.editBoard')}
        </Button>
        {editing && (
          <div className="mt-3 grid gap-4 lg:grid-cols-3">
            <Panel title="METRICS">
              <div className="space-y-2">
                {board.metrics.map(m => (
                  <div key={m.id} className="grid grid-cols-[1fr_3rem_1fr_1fr_auto] items-center gap-1.5">
                    <Input aria-label={t('briefing.metricLabel')} value={m.label} onChange={e => updateBoard(b => ({ ...b, metrics: b.metrics.map(x => x.id === m.id ? { ...x, label: e.target.value } : x) }))} />
                    <Input aria-label={t('briefing.metricPrefix')} value={m.prefix} onChange={e => updateBoard(b => ({ ...b, metrics: b.metrics.map(x => x.id === m.id ? { ...x, prefix: e.target.value } : x) }))} />
                    <Input aria-label={t('briefing.metricValue')} type="number" value={m.value} onChange={e => updateBoard(b => ({ ...b, metrics: b.metrics.map(x => x.id === m.id ? { ...x, value: Number(e.target.value) || 0 } : x) }))} />
                    <Input aria-label={t('briefing.metricTarget')} type="number" value={m.target} onChange={e => updateBoard(b => ({ ...b, metrics: b.metrics.map(x => x.id === m.id ? { ...x, target: Number(e.target.value) || 0 } : x) }))} />
                    <Button size="icon" variant="ghost" aria-label={t('briefing.remove')} onClick={() => updateBoard(b => ({ ...b, metrics: b.metrics.filter(x => x.id !== m.id) }))}><Trash2 className="size-4" /></Button>
                  </div>
                ))}
                <p className="text-[11px] text-slate-500">{t('briefing.metricHint')}</p>
                <Button size="sm" variant="secondary" onClick={() => updateBoard(b => ({ ...b, metrics: [...b.metrics, { id: newId(), label: 'NEW', value: 0, target: 0, prefix: '' }] }))}>
                  <Plus className="size-4" />{t('briefing.addMetric')}
                </Button>
              </div>
            </Panel>

            <Panel title="AGENTS">
              <ul className="mb-2 space-y-1.5">
                {board.agents.map(a => (
                  <li key={a.id} className="grid grid-cols-[1fr_1.4fr_auto] items-center gap-1.5">
                    <Input aria-label={t('briefing.agentName')} value={a.name} onChange={e => updateBoard(b => ({ ...b, agents: b.agents.map(x => x.id === a.id ? { ...x, name: e.target.value } : x) }))} />
                    <Input aria-label={t('briefing.agentRole')} placeholder={t('briefing.agentRole')} value={a.role} onChange={e => updateBoard(b => ({ ...b, agents: b.agents.map(x => x.id === a.id ? { ...x, role: e.target.value } : x) }))} />
                    <Button size="icon" variant="ghost" aria-label={t('briefing.remove')} onClick={() => updateBoard(b => ({ ...b, agents: b.agents.filter(x => x.id !== a.id), tasks: b.tasks.map(x => x.agentId === a.id ? { ...x, agentId: '' } : x) }))}><Trash2 className="size-4" /></Button>
                  </li>
                ))}
              </ul>
              <form
                className="flex gap-2"
                onSubmit={e => { e.preventDefault(); const name = newAgent.trim(); if (!name) return; updateBoard(b => ({ ...b, agents: [...b.agents, { id: newId(), name, role: '' }] })); setNewAgent('') }}
              >
                <Input value={newAgent} onChange={e => setNewAgent(e.target.value)} placeholder={t('briefing.agentName')} />
                <Button type="submit" size="sm" variant="secondary" disabled={!newAgent.trim()}><Plus className="size-4" />{t('briefing.addAgent')}</Button>
              </form>
            </Panel>

            <Panel title="TASKS">
              <ul className="mb-2 max-h-72 space-y-1.5 overflow-y-auto pr-1">
                {board.tasks.map(task => (
                  <li key={task.id} className="flex items-center gap-1.5 text-sm">
                    <button
                      type="button"
                      className="w-20 shrink-0 rounded border border-slate-700 px-1.5 py-0.5 font-mono text-[11px]"
                      style={{ color: nodeColor[task.status] }}
                      onClick={() => cycleTask(task.id)}
                    >
                      {t(statusKey[task.status])}
                    </button>
                    <span className="min-w-0 flex-1 truncate text-slate-200" title={task.title}>{task.title}</span>
                    <span className="shrink-0 text-xs text-slate-500">{board.agents.find(a => a.id === task.agentId)?.name ?? t('briefing.unassigned')}</span>
                    <Button size="icon" variant="ghost" aria-label={t('briefing.remove')} onClick={() => updateBoard(b => ({ ...b, tasks: b.tasks.filter(x => x.id !== task.id) }))}><Trash2 className="size-4" /></Button>
                  </li>
                ))}
              </ul>
              <form
                className="flex flex-col gap-2"
                onSubmit={e => {
                  e.preventDefault()
                  const title = newTask.title.trim()
                  if (!title) return
                  updateBoard(b => ({ ...b, tasks: [...b.tasks, { id: newId(), title, agentId: newTask.agentId, status: 'todo', updatedAt: Date.now() }] }))
                  setNewTask(n => ({ ...n, title: '' }))
                }}
              >
                <Input value={newTask.title} onChange={e => setNewTask(n => ({ ...n, title: e.target.value }))} placeholder={t('briefing.taskTitle')} />
                <div className="flex gap-2">
                  <select
                    aria-label={t('briefing.assignTo')}
                    className="h-8 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 text-sm"
                    value={newTask.agentId}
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

// The briefing dashboard's pure logic: the board the user keeps (business
// metrics, agents and the tasks assigned to them), the live gateway systems
// read from /api/health, the node-graph layout drawn on the page, and the
// prompt that turns all of it into a spoken-style morning briefing through
// /v1/chat/completions. Nothing here touches the DOM, so it is unit-tested.

import { formatNow } from '@/lib/assistant'
import { dayDelta, dayKey, type Delta } from '@/lib/briefing-trends'

export const BRIEFING_BOARD_KEY = 'briefing.board'

export type TaskStatus = 'todo' | 'running' | 'blocked' | 'done'
export const TASK_STATUSES: readonly TaskStatus[] = ['todo', 'running', 'blocked', 'done']

export interface BoardMetric {
  id: string
  label: string
  value: number
  /** 0 or less means "no target". */
  target: number
  /** Shown before the number, such as `$` or `₩`. */
  prefix: string
  /** Whether a rise is good news (MRR) or bad (churn); colours the delta. */
  higherIsBetter: boolean
  /** One value per local day, oldest first, for the delta and sparkline. */
  history: DayValue[]
}

export interface DayValue {
  /** Local calendar day, `YYYY-MM-DD`. */
  day: string
  value: number
}

export interface BoardAgent {
  id: string
  name: string
  role: string
}

export interface BoardTask {
  id: string
  title: string
  agentId: string
  status: TaskStatus
  updatedAt: number
}

export interface Board {
  metrics: BoardMetric[]
  agents: BoardAgent[]
  tasks: BoardTask[]
  /** Tasks done at the end of each local day, oldest first. */
  doneHistory: DayValue[]
}

/** The seed board's wording, so a first visit reads in the user's language. */
export interface DefaultBoardText {
  agents: [name: string, role: string][]
  tasks: [title: string, agentIndex: number, status: TaskStatus][]
}

export const DEFAULT_BOARD_TEXT_EN: DefaultBoardText = {
  agents: [
    ['Research', 'Market and competitor research'],
    ['Content', 'Posts, scripts and edits'],
    ['Sales', 'Leads and follow-ups'],
    ['Ops', 'Systems and automation'],
  ],
  tasks: [
    ['Find 10 new leads', 2, 'running'],
    ['Draft this week\'s reel script', 1, 'todo'],
    ['Check API keys and quotas', 3, 'done'],
  ],
}

export function defaultBoard(text: DefaultBoardText = DEFAULT_BOARD_TEXT_EN, now = Date.now()): Board {
  const agents = text.agents.map(([name, role], i) => ({ id: `agent-${i + 1}`, name, role }))
  return {
    metrics: [
      { id: 'mrr', label: 'MRR', value: 0, target: 10000, prefix: '$', higherIsBetter: true, history: [] },
      { id: 'leads', label: 'LEADS', value: 0, target: 50, prefix: '', higherIsBetter: true, history: [] },
    ],
    doneHistory: [],
    agents,
    tasks: text.tasks.map(([title, agentIndex, status], i) => ({
      id: `task-${i + 1}`, title, agentId: agents[agentIndex]?.id ?? '', status, updatedAt: now,
    })),
  }
}

function str(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

/** Reads a saved board, dropping anything malformed instead of failing. */
export function parseBoard(raw: string | null | undefined, fallback: () => Board = () => defaultBoard()): Board {
  if (!raw) return fallback()
  let value: Partial<Board>
  try { value = JSON.parse(raw) as Partial<Board> } catch { return fallback() }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fallback()
  const arr = (v: unknown) => (Array.isArray(v) ? v : []) as Record<string, unknown>[]
  const metrics = arr(value.metrics)
    .filter(m => m && typeof m.id === 'string' && typeof m.label === 'string')
    .map(m => ({
      id: str(m.id), label: str(m.label), value: num(m.value), target: num(m.target), prefix: str(m.prefix),
      higherIsBetter: m.higherIsBetter !== false,
      history: parseDays(m.history),
    }))
  const agents = arr(value.agents)
    .filter(a => a && typeof a.id === 'string' && typeof a.name === 'string')
    .map(a => ({ id: str(a.id), name: str(a.name), role: str(a.role) }))
  const agentIds = new Set(agents.map(a => a.id))
  const tasks = arr(value.tasks)
    .filter(t => t && typeof t.id === 'string' && typeof t.title === 'string')
    .map(t => ({
      id: str(t.id),
      title: str(t.title),
      // A task whose agent was removed stays on the board, unassigned.
      agentId: agentIds.has(str(t.agentId)) ? str(t.agentId) : '',
      status: (TASK_STATUSES as readonly string[]).includes(str(t.status)) ? t.status as TaskStatus : 'todo',
      updatedAt: num(t.updatedAt),
    }))
  return { metrics, agents, tasks, doneHistory: parseDays(value.doneHistory) }
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

/** Valid day entries only, one per day (the last wins), oldest first. */
export function parseDays(v: unknown): DayValue[] {
  if (!Array.isArray(v)) return []
  const byDay = new Map<string, number>()
  for (const e of v as Record<string, unknown>[]) {
    if (e && typeof e.day === 'string' && DAY_RE.test(e.day) && typeof e.value === 'number' && Number.isFinite(e.value)) byDay.set(e.day, e.value)
  }
  return [...byDay].sort(([a], [b]) => a.localeCompare(b)).map(([day, value]) => ({ day, value }))
}

export function nextStatus(s: TaskStatus): TaskStatus {
  return TASK_STATUSES[(TASK_STATUSES.indexOf(s) + 1) % TASK_STATUSES.length]
}

export interface TaskStats {
  total: number
  done: number
  running: number
  blocked: number
  todo: number
}

export function taskStats(tasks: readonly BoardTask[]): TaskStats {
  const s: TaskStats = { total: tasks.length, done: 0, running: 0, blocked: 0, todo: 0 }
  for (const t of tasks) s[t.status]++
  return s
}

/** An agent is busy while it has a running task, stuck when one is blocked. */
export type AgentState = 'idle' | 'working' | 'blocked'

export function agentState(agentId: string, tasks: readonly BoardTask[]): AgentState {
  const mine = tasks.filter(t => t.agentId === agentId)
  if (mine.some(t => t.status === 'blocked')) return 'blocked'
  if (mine.some(t => t.status === 'running')) return 'working'
  return 'idle'
}

// ── Systems ────────────────────────────────────────────────────────────────

export interface HealthPlatformLike {
  platform: string
  totalKeys: number
  healthyKeys: number
  rateLimitedKeys: number
  invalidKeys: number
  errorKeys: number
}

export type SystemLevel = 'ok' | 'degraded' | 'down'

export interface SystemRow {
  name: string
  level: SystemLevel
  healthy: number
  total: number
}

/** One row per provider that has keys, worst first, then by name. */
export function systemsFromHealth(platforms: readonly HealthPlatformLike[] | undefined): SystemRow[] {
  const rank: Record<SystemLevel, number> = { down: 0, degraded: 1, ok: 2 }
  return (platforms ?? [])
    .filter(p => p.totalKeys > 0)
    .map(p => {
      const level: SystemLevel = p.healthyKeys === 0
        ? (p.rateLimitedKeys > 0 ? 'degraded' : 'down')
        : (p.healthyKeys < p.totalKeys ? 'degraded' : 'ok')
      return { name: p.platform, level, healthy: p.healthyKeys, total: p.totalKeys }
    })
    .sort((a, b) => rank[a.level] - rank[b.level] || a.name.localeCompare(b.name))
}

export function overallLevel(rows: readonly SystemRow[], gatewayUp: boolean): SystemLevel {
  if (!gatewayUp) return 'down'
  if (rows.length === 0) return 'degraded'
  if (rows.every(r => r.level === 'down')) return 'down'
  return rows.some(r => r.level !== 'ok') ? 'degraded' : 'ok'
}

// ── Graph layout ───────────────────────────────────────────────────────────

export interface GraphNode {
  id: string
  kind: 'core' | 'agent' | 'task'
  label: string
  x: number
  y: number
  /** Agent state or task status, used for colour. */
  state: AgentState | TaskStatus | 'core'
  /** Task labels sit outside the ring, on the side facing away from the core. */
  anchor: 'start' | 'middle' | 'end'
  /** Label offset from the node centre. */
  labelDx: number
  labelDy: number
}

export interface GraphEdge {
  from: string
  to: string
  /** Animated while work flows along it. */
  active: boolean
}

export interface Graph {
  nodes: GraphNode[]
  edges: GraphEdge[]
}

/**
 * Lays the board out as a radial graph inside a `width`×`height` box: the
 * briefing core in the middle, agents on an inner ring, and each agent's
 * tasks fanned out on an outer ring behind it. Unassigned tasks hang off the
 * core directly. Deterministic, so the picture does not jump between renders.
 */
export function layoutGraph(board: Board, width: number, height: number, coreLabel: string): Graph {
  const cx = width / 2
  const cy = height / 2
  const r1 = Math.min(width, height) * 0.24
  const r2 = Math.min(width, height) * 0.4
  const nodes: GraphNode[] = [{ id: 'core', kind: 'core', label: coreLabel, x: cx, y: cy, state: 'core', anchor: 'middle', labelDx: 0, labelDy: 0 }]
  const edges: GraphEdge[] = []

  const groups: { id: string; label: string; state: AgentState; tasks: BoardTask[] }[] = board.agents.map(a => ({
    id: `agent:${a.id}`,
    label: a.name,
    state: agentState(a.id, board.tasks),
    tasks: board.tasks.filter(t => t.agentId === a.id),
  }))
  const loose = board.tasks.filter(t => !t.agentId)

  const slots = groups.length + (loose.length ? 1 : 0)
  if (slots === 0) return { nodes, edges }
  const step = (Math.PI * 2) / slots
  const start = -Math.PI / 2

  const fan = (tasks: BoardTask[], angle: number, parent: string) => {
    const spread = Math.min(step * 0.8, 0.35 * Math.max(tasks.length - 1, 0))
    tasks.forEach((t, i) => {
      const a = tasks.length === 1 ? angle : angle - spread / 2 + (spread * i) / (tasks.length - 1)
      const id = `task:${t.id}`
      const cos = Math.cos(a)
      const sin = Math.sin(a)
      // Left or right of the node when the ring runs vertically there, else
      // above or below, so labels point away from the graph instead of
      // across the edges.
      // Centred labels of neighbouring tasks alternate between two rows so
      // they do not run into each other.
      const side = Math.abs(cos) > 0.35
      const row = i % 2 === 0 ? 0 : 16
      nodes.push({
        id, kind: 'task', label: t.title, x: cx + r2 * cos, y: cy + r2 * sin, state: t.status,
        anchor: side ? (cos > 0 ? 'start' : 'end') : 'middle',
        labelDx: side ? Math.sign(cos) * 16 : 0,
        labelDy: side ? 4 : (sin > 0 ? 26 + row : -16 - row),
      })
      edges.push({ from: parent, to: id, active: t.status === 'running' })
    })
  }

  groups.forEach((g, i) => {
    const angle = start + step * i
    nodes.push({ id: g.id, kind: 'agent', label: g.label, x: cx + r1 * Math.cos(angle), y: cy + r1 * Math.sin(angle), state: g.state, anchor: 'middle', labelDx: 0, labelDy: 4 })
    edges.push({ from: 'core', to: g.id, active: g.state === 'working' })
    fan(g.tasks, angle, g.id)
  })
  if (loose.length) fan(loose, start + step * groups.length, 'core')
  return { nodes, edges }
}

/**
 * Shortens a label to about `width` monospace cells, counting wide (CJK,
 * Hangul, emoji) characters as two, so Korean names fit a node as well as
 * English ones do.
 */
export function fitLabel(label: string, width: number): string {
  const cells = (ch: string) => (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]|\p{Extended_Pictographic}/u.test(ch) ? 2 : 1)
  const chars = [...label]
  let used = 0
  for (let i = 0; i < chars.length; i++) {
    used += cells(chars[i])
    if (used > width) {
      // Make room for the ellipsis.
      let out = chars.slice(0, i)
      let w = out.reduce((n, c) => n + cells(c), 0)
      while (out.length && w + 1 > width) { w -= cells(out[out.length - 1]); out = out.slice(0, -1) }
      return `${out.join('')}…`
    }
  }
  return label
}

// ── Briefing prompt ────────────────────────────────────────────────────────

export interface GatewayStats {
  up: boolean
  requests24h?: number
  successRate24h?: number
  p50LatencyMs?: number | null
  requestsPrev24h?: number
}

export interface BriefingContext {
  assistantName: string
  userName: string
  language: string
  board: Board
  systems: SystemRow[]
  gateway: GatewayStats
  now: Date
}

function changeText(d: Delta | null): string {
  if (!d) return ''
  const pct = d.pct === null ? '' : ` (${d.pct > 0 ? '+' : ''}${Math.round(d.pct * 10) / 10}%)`
  return `, ${d.change > 0 ? '+' : ''}${d.change}${pct} since ${d.sinceDay}`
}

function metricLine(m: BoardMetric, today: string): string {
  const target = m.target > 0 ? ` / target ${m.prefix}${m.target} (${Math.round((m.value / m.target) * 100)}%)` : ''
  return `- ${m.label}: ${m.prefix}${m.value}${target}${changeText(dayDelta(m.history, m.value, today))}${m.higherIsBetter ? '' : ' (lower is better)'}`
}

/** A plain-text snapshot of the board, the same facts the screen shows. */
export function briefingSnapshot(ctx: BriefingContext): string {
  const { board, systems, gateway } = ctx
  const names = new Map(board.agents.map(a => [a.id, a.name]))
  const stats = taskStats(board.tasks)
  const lines: string[] = []
  lines.push(`Time: ${formatNow(ctx.now)}`)
  lines.push('', 'METRICS')
  const today = dayKey(ctx.now)
  for (const m of board.metrics) lines.push(metricLine(m, today))
  const doneDelta = dayDelta(board.doneHistory, stats.done, today)
  const doneChange = doneDelta ? `, ${doneDelta.change > 0 ? '+' : ''}${doneDelta.change} done since ${doneDelta.sinceDay}` : ''
  lines.push(`- TASKS: ${stats.done}/${stats.total} done, ${stats.running} running, ${stats.blocked} blocked, ${stats.todo} to do${doneChange}`)
  lines.push('', 'AGENTS')
  for (const a of board.agents) {
    lines.push(`- ${a.name}${a.role ? ` (${a.role})` : ''}: ${agentState(a.id, board.tasks)}`)
  }
  lines.push('', 'TASKS')
  if (board.tasks.length === 0) lines.push('- none')
  for (const t of board.tasks) {
    lines.push(`- [${t.status}] ${t.title} — ${names.get(t.agentId) ?? 'unassigned'}`)
  }
  lines.push('', 'SYSTEMS')
  lines.push(`- Gateway: ${gateway.up ? 'online' : 'offline'}`)
  if (gateway.requests24h !== undefined) {
    const rate = gateway.successRate24h !== undefined && gateway.requests24h > 0 ? `, ${Math.round(gateway.successRate24h)}% success` : ''
    const p50 = gateway.p50LatencyMs ? `, p50 ${Math.round(gateway.p50LatencyMs)} ms` : ''
    const vs = gateway.requestsPrev24h !== undefined ? `, previous 24h ${gateway.requestsPrev24h}` : ''
    lines.push(`- Requests in last 24h: ${gateway.requests24h}${rate}${p50}${vs}`)
  }
  if (systems.length === 0) lines.push('- No provider keys configured')
  for (const s of systems) lines.push(`- ${s.name}: ${s.level} (${s.healthy}/${s.total} keys healthy)`)
  return lines.join('\n')
}

export function buildBriefingSystemPrompt(ctx: BriefingContext): string {
  const who = ctx.userName.trim() ? ` for ${ctx.userName.trim()}` : ''
  return [
    `You are ${ctx.assistantName || 'the assistant'}, a chief-of-staff giving a live business briefing${who}.`,
    `Reply in the language of this locale: ${ctx.language || 'en'}.`,
    'Use only the facts in the dashboard snapshot below. Never invent numbers.',
    'When asked for a briefing, give it in this order, in short spoken sentences without markdown tables:',
    '1. One-line status of the day. 2. Metrics versus target. 3. What each busy or blocked agent is doing and what needs a decision.',
    '4. Any system that is degraded or down. 5. The top three things to do next.',
    'Keep it under 150 words unless asked for more. For other questions, answer briefly from the snapshot.',
    '',
    'DASHBOARD SNAPSHOT',
    briefingSnapshot(ctx),
  ].join('\n')
}

/**
 * The request messages: the snapshot as the system prompt, then, for a
 * follow-up question, the briefing the user is looking at, so "why is that
 * blocked?" has something to refer to.
 */
export function briefingMessages(system: string, userText: string, previous?: { question: string; answer: string }): { role: string; content: string }[] {
  const out = [{ role: 'system', content: system }]
  if (previous?.answer.trim()) {
    out.push({ role: 'user', content: previous.question }, { role: 'assistant', content: previous.answer })
  }
  out.push({ role: 'user', content: userText })
  return out
}

// ── Last briefing ──────────────────────────────────────────────────────────

export const BRIEFING_LAST_KEY = 'briefing.last'

export interface LastBriefing {
  question: string
  answer: string
  at: number
}

export function parseLastBriefing(raw: string | null | undefined): LastBriefing | null {
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as LastBriefing
    return v && typeof v.question === 'string' && typeof v.answer === 'string' && typeof v.at === 'number' ? v : null
  } catch {
    return null
  }
}

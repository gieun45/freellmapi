// The briefing dashboard's pure logic: the board the user keeps (business
// metrics, agents and the tasks assigned to them), the live gateway systems
// read from /api/health, the node-graph layout drawn on the page, and the
// prompt that turns all of it into a spoken-style morning briefing through
// /v1/chat/completions. Nothing here touches the DOM, so it is unit-tested.

import { formatNow } from '@/lib/assistant'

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
}

export function defaultBoard(now = Date.now()): Board {
  return {
    metrics: [
      { id: 'mrr', label: 'MRR', value: 0, target: 10000, prefix: '$' },
      { id: 'leads', label: 'LEADS', value: 0, target: 50, prefix: '' },
    ],
    agents: [
      { id: 'research', name: 'Research', role: 'Market and competitor research' },
      { id: 'content', name: 'Content', role: 'Posts, scripts and edits' },
      { id: 'sales', name: 'Sales', role: 'Leads and follow-ups' },
      { id: 'ops', name: 'Ops', role: 'Systems and automation' },
    ],
    tasks: [
      { id: 't1', title: 'Find 10 new leads', agentId: 'sales', status: 'running', updatedAt: now },
      { id: 't2', title: 'Draft this week\'s reel script', agentId: 'content', status: 'todo', updatedAt: now },
      { id: 't3', title: 'Check API keys and quotas', agentId: 'ops', status: 'done', updatedAt: now },
    ],
  }
}

function str(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

/** Reads a saved board, dropping anything malformed instead of failing. */
export function parseBoard(raw: string | null | undefined): Board {
  if (!raw) return defaultBoard()
  let value: Partial<Board>
  try { value = JSON.parse(raw) as Partial<Board> } catch { return defaultBoard() }
  if (!value || typeof value !== 'object') return defaultBoard()
  const arr = (v: unknown) => (Array.isArray(v) ? v : []) as Record<string, unknown>[]
  const metrics = arr(value.metrics)
    .filter(m => m && typeof m.id === 'string' && typeof m.label === 'string')
    .map(m => ({ id: str(m.id), label: str(m.label), value: num(m.value), target: num(m.target), prefix: str(m.prefix) }))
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
  return { metrics, agents, tasks }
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
  const r2 = Math.min(width, height) * 0.43
  const nodes: GraphNode[] = [{ id: 'core', kind: 'core', label: coreLabel, x: cx, y: cy, state: 'core' }]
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
      nodes.push({ id, kind: 'task', label: t.title, x: cx + r2 * Math.cos(a), y: cy + r2 * Math.sin(a), state: t.status })
      edges.push({ from: parent, to: id, active: t.status === 'running' })
    })
  }

  groups.forEach((g, i) => {
    const angle = start + step * i
    nodes.push({ id: g.id, kind: 'agent', label: g.label, x: cx + r1 * Math.cos(angle), y: cy + r1 * Math.sin(angle), state: g.state })
    edges.push({ from: 'core', to: g.id, active: g.state === 'working' })
    fan(g.tasks, angle, g.id)
  })
  if (loose.length) fan(loose, start + step * groups.length, 'core')
  return { nodes, edges }
}

// ── Briefing prompt ────────────────────────────────────────────────────────

export interface GatewayStats {
  up: boolean
  requests24h?: number
  successRate24h?: number
  p50LatencyMs?: number | null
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

function metricLine(m: BoardMetric): string {
  const target = m.target > 0 ? ` / target ${m.prefix}${m.target} (${Math.round((m.value / m.target) * 100)}%)` : ''
  return `- ${m.label}: ${m.prefix}${m.value}${target}`
}

/** A plain-text snapshot of the board, the same facts the screen shows. */
export function briefingSnapshot(ctx: BriefingContext): string {
  const { board, systems, gateway } = ctx
  const names = new Map(board.agents.map(a => [a.id, a.name]))
  const stats = taskStats(board.tasks)
  const lines: string[] = []
  lines.push(`Time: ${formatNow(ctx.now)}`)
  lines.push('', 'METRICS')
  for (const m of board.metrics) lines.push(metricLine(m))
  lines.push(`- TASKS: ${stats.done}/${stats.total} done, ${stats.running} running, ${stats.blocked} blocked, ${stats.todo} to do`)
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
    const rate = gateway.successRate24h !== undefined ? `, ${Math.round(gateway.successRate24h)}% success` : ''
    const p50 = gateway.p50LatencyMs ? `, p50 ${Math.round(gateway.p50LatencyMs)} ms` : ''
    lines.push(`- Requests in last 24h: ${gateway.requests24h}${rate}${p50}`)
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

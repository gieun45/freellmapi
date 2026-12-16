import { describe, expect, it } from 'vitest'
import {
  agentState,
  briefingMessages,
  parseLastBriefing,
  buildBriefingSystemPrompt,
  defaultBoard,
  fitLabel,
  layoutGraph,
  nextStatus,
  overallLevel,
  parseBoard,
  systemsFromHealth,
  taskStats,
  type Board,
} from './briefing'

const board: Board = {
  metrics: [{ id: 'mrr', label: 'MRR', value: 2500, target: 10000, prefix: '$', higherIsBetter: true, history: [{ day: '2026-12-15', value: 2000 }] }],
  agents: [
    { id: 'a', name: 'Sales', role: 'Leads' },
    { id: 'b', name: 'Ops', role: '' },
  ],
  tasks: [
    { id: '1', title: 'Call leads', agentId: 'a', status: 'running', updatedAt: 0 },
    { id: '2', title: 'Fix quota', agentId: 'b', status: 'blocked', updatedAt: 0 },
    { id: '3', title: 'Write post', agentId: '', status: 'done', updatedAt: 0 },
  ],
  doneHistory: [{ day: '2026-12-15', value: 0 }],
}

describe('parseBoard', () => {
  it('falls back to the default board on empty or broken input', () => {
    expect(parseBoard(null).agents.length).toBe(defaultBoard().agents.length)
    expect(parseBoard('{nope').metrics.map(m => m.id)).toEqual(['mrr', 'leads'])
  })

  it('drops malformed entries and unassigns tasks of removed agents', () => {
    const raw = JSON.stringify({
      metrics: [{ id: 'x', label: 'X', value: 'bad' }, { label: 'no id' }],
      agents: [{ id: 'a', name: 'A' }],
      tasks: [
        { id: '1', title: 'ok', agentId: 'a', status: 'done' },
        { id: '2', title: 'orphan', agentId: 'gone', status: 'weird' },
        { title: 'no id' },
      ],
    })
    const b = parseBoard(raw)
    expect(b.metrics).toEqual([{ id: 'x', label: 'X', value: 0, target: 0, prefix: '', higherIsBetter: true, history: [] }])
    expect(b.tasks.map(t => [t.agentId, t.status])).toEqual([['a', 'done'], ['', 'todo']])
  })
})

describe('tasks and agents', () => {
  it('counts tasks by status', () => {
    expect(taskStats(board.tasks)).toEqual({ total: 3, done: 1, running: 1, blocked: 1, todo: 0 })
  })

  it('derives agent state, blocked winning over working', () => {
    expect(agentState('a', board.tasks)).toBe('working')
    expect(agentState('b', board.tasks)).toBe('blocked')
    expect(agentState('z', board.tasks)).toBe('idle')
  })

  it('cycles status', () => {
    expect(nextStatus('todo')).toBe('running')
    expect(nextStatus('done')).toBe('todo')
  })
})

describe('systems', () => {
  const rows = systemsFromHealth([
    { platform: 'groq', totalKeys: 2, healthyKeys: 2, rateLimitedKeys: 0, invalidKeys: 0, errorKeys: 0 },
    { platform: 'gemini', totalKeys: 1, healthyKeys: 0, rateLimitedKeys: 1, invalidKeys: 0, errorKeys: 0 },
    { platform: 'mistral', totalKeys: 1, healthyKeys: 0, rateLimitedKeys: 0, invalidKeys: 1, errorKeys: 0 },
    { platform: 'none', totalKeys: 0, healthyKeys: 0, rateLimitedKeys: 0, invalidKeys: 0, errorKeys: 0 },
  ])

  it('lists providers with keys, worst first', () => {
    expect(rows.map(r => [r.name, r.level])).toEqual([['mistral', 'down'], ['gemini', 'degraded'], ['groq', 'ok']])
  })

  it('summarises the overall level', () => {
    expect(overallLevel(rows, true)).toBe('degraded')
    expect(overallLevel(rows, false)).toBe('down')
    expect(overallLevel(rows.filter(r => r.level === 'ok'), true)).toBe('ok')
    expect(overallLevel([], true)).toBe('degraded')
  })
})

describe('layoutGraph', () => {
  it('places core, agents and tasks with an edge per link', () => {
    const g = layoutGraph(board, 800, 600, 'Core')
    expect(g.nodes.filter(n => n.kind === 'agent')).toHaveLength(2)
    expect(g.nodes.filter(n => n.kind === 'task')).toHaveLength(3)
    expect(g.nodes[0]).toMatchObject({ id: 'core', x: 400, y: 300 })
    // core→2 agents, agent→task ×2, core→loose task
    expect(g.edges).toHaveLength(5)
    expect(g.edges.filter(e => e.active).map(e => e.to).sort()).toEqual(['agent:a', 'task:1'])
    for (const n of g.nodes) {
      expect(n.x).toBeGreaterThanOrEqual(0)
      expect(n.x).toBeLessThanOrEqual(800)
      expect(n.y).toBeGreaterThanOrEqual(0)
      expect(n.y).toBeLessThanOrEqual(600)
    }
  })

  it('is just the core for an empty board', () => {
    expect(layoutGraph({ metrics: [], agents: [], tasks: [], doneHistory: [] }, 100, 100, 'C').nodes).toHaveLength(1)
  })
})

describe('buildBriefingSystemPrompt', () => {
  it('embeds the snapshot facts and the reply language', () => {
    const p = buildBriefingSystemPrompt({
      assistantName: 'Zero',
      userName: 'Kim',
      language: 'ko-KR',
      board,
      systems: [{ name: 'groq', level: 'ok', healthy: 2, total: 2 }],
      gateway: { up: true, requests24h: 42, successRate24h: 97.4, p50LatencyMs: 812, requestsPrev24h: 30 },
      now: new Date(2026, 11, 16, 9, 5),
    })
    expect(p).toContain('You are Zero')
    expect(p).toContain('for Kim')
    expect(p).toContain('ko-KR')
    expect(p).toContain('- MRR: $2500 / target $10000 (25%), +500 (+25%) since 2026-12-15')
    expect(p).toContain('- TASKS: 1/3 done, 1 running, 1 blocked, 0 to do, +1 done since 2026-12-15')
    expect(p).toContain('- [blocked] Fix quota — Ops')
    expect(p).toContain('- [done] Write post — unassigned')
    expect(p).toContain('- Requests in last 24h: 42, 97% success, p50 812 ms, previous 24h 30')
    expect(p).toContain('- groq: ok (2/2 keys healthy)')
    expect(p).toContain('2026-12-16')
  })
})

describe('defaults and follow-ups', () => {
  it('seeds the board from localized text with agents linked to tasks', () => {
    const b = defaultBoard({ agents: [['리서치', '조사']], tasks: [['할 일', 0, 'running'], ['미배정', 5, 'todo']] }, 1)
    expect(b.agents).toEqual([{ id: 'agent-1', name: '리서치', role: '조사' }])
    expect(b.tasks.map(t => [t.title, t.agentId, t.status])).toEqual([['할 일', 'agent-1', 'running'], ['미배정', '', 'todo']])
  })

  it('uses the given fallback for a missing board', () => {
    const fallback = { metrics: [], agents: [], tasks: [], doneHistory: [] }
    expect(parseBoard(null, () => fallback)).toBe(fallback)
    expect(parseBoard('[]', () => fallback)).toBe(fallback)
  })

  it('puts task labels on the outward side', () => {
    const g = layoutGraph({ metrics: [], doneHistory: [], agents: [{ id: 'a', name: 'A', role: '' }, { id: 'b', name: 'B', role: '' }], tasks: [
      { id: 'top', title: 'x', agentId: 'a', status: 'todo', updatedAt: 0 },
      { id: 'bottom', title: 'y', agentId: 'b', status: 'todo', updatedAt: 0 },
    ] }, 800, 600, 'C')
    const top = g.nodes.find(n => n.id === 'task:top')!
    const bottom = g.nodes.find(n => n.id === 'task:bottom')!
    expect(top.y).toBeLessThan(300)
    expect(top.labelDy).toBeLessThan(0)
    expect(bottom.labelDy).toBeGreaterThan(0)
  })

  it('carries the previous briefing into a follow-up', () => {
    expect(briefingMessages('S', 'why?', { question: 'brief', answer: 'A is blocked' }).map(m => m.role))
      .toEqual(['system', 'user', 'assistant', 'user'])
    expect(briefingMessages('S', 'brief')).toHaveLength(2)
  })

  it('reads the last briefing back, rejecting junk', () => {
    expect(parseLastBriefing(JSON.stringify({ question: 'q', answer: 'a', at: 5 }))).toEqual({ question: 'q', answer: 'a', at: 5 })
    expect(parseLastBriefing('{"answer":1}')).toBeNull()
    expect(parseLastBriefing('nope')).toBeNull()
  })

  it('leaves out the success rate when there were no requests', () => {
    const p = buildBriefingSystemPrompt({
      assistantName: '', userName: '', language: 'en', board, systems: [],
      gateway: { up: true, requests24h: 0, successRate24h: 0 }, now: new Date(),
    })
    expect(p).toContain('- Requests in last 24h: 0\n')
    expect(p).toContain('- No provider keys configured')
  })
})

describe('fitLabel', () => {
  it('keeps short labels and counts Hangul as two cells', () => {
    expect(fitLabel('Sales', 10)).toBe('Sales')
    expect(fitLabel('Researching', 10)).toBe('Researchi…')
    expect(fitLabel('세일즈', 10)).toBe('세일즈')
    expect(fitLabel('편집자에이전트', 10)).toBe('편집자에…')
  })
})

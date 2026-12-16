import { describe, expect, it } from 'vitest'
import {
  compactNumber,
  dayDelta,
  dayKey,
  deltaTone,
  gaugeArc,
  recordDay,
  requestTrend,
  shiftDay,
  snapshotBoard,
  sparkPath,
  sparkSeries,
} from './briefing-trends'
import { parseDays, type Board } from './briefing'

describe('days', () => {
  it('formats and shifts local days across month and year ends', () => {
    expect(dayKey(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05')
    expect(shiftDay('2026-03-01', -1)).toBe('2026-02-28')
    expect(shiftDay('2026-12-31', 1)).toBe('2027-01-01')
  })

  it('records one value per day and trims old days', () => {
    const h = [{ day: '2026-10-01', value: 1 }, { day: '2026-12-15', value: 5 }]
    const same = [{ day: '2026-12-16', value: 7 }]
    expect(recordDay(same, '2026-12-16', 7)).toBe(same)
    expect(recordDay(h, '2026-12-16', 9)).toEqual([{ day: '2026-12-15', value: 5 }, { day: '2026-12-16', value: 9 }])
    expect(recordDay([...h, { day: '2026-12-16', value: 1 }], '2026-12-16', 2).at(-1)).toEqual({ day: '2026-12-16', value: 2 })
  })

  it('parses saved days, deduping and sorting, dropping junk', () => {
    expect(parseDays([{ day: '2026-12-02', value: 2 }, { day: '2026-12-01', value: 1 }, { day: '2026-12-02', value: 3 }, { day: 'x', value: 1 }, { day: '2026-12-03' }]))
      .toEqual([{ day: '2026-12-01', value: 1 }, { day: '2026-12-02', value: 3 }])
    expect(parseDays('nope')).toEqual([])
  })
})

describe('snapshotBoard', () => {
  const board: Board = {
    metrics: [{ id: 'm', label: 'M', value: 3, target: 0, prefix: '', higherIsBetter: true, history: [] }],
    agents: [], tasks: [], doneHistory: [],
  }

  it('returns the same board when today is already recorded', () => {
    const once = snapshotBoard(board, '2026-12-16', 0)
    expect(once).not.toBe(board)
    expect(once.metrics[0].history).toEqual([{ day: '2026-12-16', value: 3 }])
    expect(once.doneHistory).toEqual([{ day: '2026-12-16', value: 0 }])
    expect(snapshotBoard(once, '2026-12-16', 0)).toBe(once)
  })
})

describe('dayDelta', () => {
  const h = [{ day: '2026-12-10', value: 40 }, { day: '2026-12-15', value: 80 }, { day: '2026-12-16', value: 90 }]

  it('compares with the last earlier day, ignoring today', () => {
    expect(dayDelta(h, 100, '2026-12-16')).toEqual({ change: 20, pct: 25, sinceDay: '2026-12-15', yesterday: true })
    expect(dayDelta(h.slice(0, 1), 30, '2026-12-16')).toMatchObject({ change: -10, pct: -25, yesterday: false })
  })

  it('has no percent from zero and no delta without history', () => {
    expect(dayDelta([{ day: '2026-12-15', value: 0 }], 5, '2026-12-16')?.pct).toBeNull()
    expect(dayDelta([{ day: '2026-12-16', value: 1 }], 5, '2026-12-16')).toBeNull()
  })

  it('colours by direction and whether up is good', () => {
    expect(deltaTone(5, true)).toBe('good')
    expect(deltaTone(5, false)).toBe('bad')
    expect(deltaTone(-1, false)).toBe('good')
    expect(deltaTone(0, true)).toBe('flat')
  })
})

describe('sparkline', () => {
  it('ends with the live value and keeps the last 14 points', () => {
    const h = Array.from({ length: 20 }, (_, i) => ({ day: shiftDay('2026-12-16', i - 20), value: i }))
    const s = sparkSeries([...h, { day: '2026-12-16', value: 99 }], 100, '2026-12-16')
    expect(s).toHaveLength(14)
    expect(s.at(-1)).toEqual({ day: '2026-12-16', value: 100 })
  })

  it('maps values into the box, flat series centred', () => {
    expect(sparkPath([0, 10], 100, 20, 0)).toEqual([{ x: 0, y: 20 }, { x: 100, y: 0 }])
    expect(sparkPath([5, 5], 100, 20).map(p => p.y)).toEqual([10, 10])
    expect(sparkPath([], 10, 10)).toEqual([])
  })
})

describe('gaugeArc', () => {
  it('sweeps from the left end over the top', () => {
    expect(gaugeArc(0, 50, 50, 40)).toBe('')
    expect(gaugeArc(0.5, 50, 50, 40)).toBe('M 10 50 A 40 40 0 0 1 50 10')
    expect(gaugeArc(2, 50, 50, 40)).toBe('M 10 50 A 40 40 0 0 1 90 50')
  })
})

describe('requestTrend', () => {
  it('sums rolling 24h windows ending at the current hour', () => {
    const now = new Date(2026, 11, 16, 13, 20)
    const t = requestTrend([
      { timestamp: '2026-12-16T13:00:00', requests: 2 }, // current hour
      { timestamp: '2026-12-15T14:00:00', requests: 3 }, // 23h ago, same window
      { timestamp: '2026-12-15T13:00:00', requests: 5 }, // 24h ago, previous window
      { timestamp: '2026-12-01T00:00:00', requests: 9 }, // outside
      { timestamp: 'bad', requests: 9 },
    ], now)
    expect(t.last24h).toBe(5)
    expect(t.prev24h).toBe(5)
    expect(t.daily).toHaveLength(7)
  })
})

it('compacts only large numbers', () => {
  expect(compactNumber(1284, 'en')).toBe('1,284')
  expect(compactNumber(128400, 'en')).toBe('128.4K')
})

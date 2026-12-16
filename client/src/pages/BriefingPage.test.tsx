// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { I18nProvider } from '@/i18n'
import { BRIEFING_BOARD_KEY, BRIEFING_LAST_KEY, defaultBoard } from '@/lib/briefing'
import { dayKey, shiftDay } from '@/lib/briefing-trends'
import BriefingPage from './BriefingPage'

let root: Root
let container: HTMLDivElement
let client: QueryClient

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  HTMLElement.prototype.scrollIntoView ??= () => {}
  window.matchMedia ??= vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} })
})

beforeEach(() => {
  localStorage.clear()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  client = new QueryClient({ defaultOptions: { queries: { enabled: false } } })
  client.setQueryData(['unified-key'], { apiKey: 'gateway-key' })
  client.setQueryData(['health'], {
    platforms: [
      { platform: 'groq', totalKeys: 2, healthyKeys: 2, rateLimitedKeys: 0, invalidKeys: 0, errorKeys: 0 },
      { platform: 'gemini', totalKeys: 1, healthyKeys: 0, rateLimitedKeys: 0, invalidKeys: 1, errorKeys: 0 },
    ],
  })
  client.setQueryData(['analytics', 'summary', '24h'], { totalRequests: 12, successRate: 91.7, p50LatencyMs: 640 })
  vi.stubGlobal('fetch', vi.fn())
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  client.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function sse(...parts: string[]): Response {
  const body = parts.map(c => `data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`).join('') + 'data: [DONE]\n\n'
  return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
}

async function open() {
  await act(async () => root.render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="en"><BriefingPage /></I18nProvider>
    </QueryClientProvider>,
  ))
}

function button(name: RegExp | string): HTMLElement {
  const all = [...container.querySelectorAll<HTMLElement>('button, [role="button"]')]
  const found = all.find(b => {
    const label = b.getAttribute('aria-label') ?? b.textContent ?? ''
    return typeof name === 'string' ? label === name : name.test(label)
  })
  if (!found) throw new Error(`no button ${name}`)
  return found
}

function sentBody(call = 0) {
  const [, init] = vi.mocked(fetch).mock.calls[call]
  return JSON.parse((init as RequestInit).body as string) as { messages: { role: string; content: string }[]; stream: boolean }
}

it('draws the seeded board, metrics and provider health', async () => {
  await open()
  const text = container.textContent ?? ''
  expect(text).toContain('Research')
  expect(text).toContain('1/3')
  expect(text).toContain('12')
  expect(text).toContain('91.7% success')
  // No assistant profile saved yet: the core is labelled in the UI language.
  expect(text).toContain('Assistant · Briefing')
  expect(text).not.toContain('비서')
  // Worst provider first.
  const rows = [...container.querySelectorAll('li')].map(li => li.textContent)
  expect(rows[0]).toContain('gemini')
  expect(rows[1]).toContain('groq')
  expect(JSON.parse(localStorage.getItem(BRIEFING_BOARD_KEY)!).agents).toHaveLength(4)
})

it('cycles a task from its graph node, by click and by keyboard', async () => {
  await open()
  const node = button(/^Find 10 new leads: Running/)
  await act(async () => node.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  expect(button(/^Find 10 new leads: Blocked/)).toBeTruthy()
  await act(async () => button(/^Find 10 new leads: Blocked/).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(button(/^Find 10 new leads: Done/)).toBeTruthy()
  const saved = JSON.parse(localStorage.getItem(BRIEFING_BOARD_KEY)!)
  expect(saved.tasks.find((t: { title: string }) => t.title === 'Find 10 new leads').status).toBe('done')
})

it('streams a briefing built from the board and keeps it for follow-ups', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(sse('Good morning. ', 'Sales is finding leads.'))
  await open()
  await act(async () => button('Brief me').click())

  expect(fetch).toHaveBeenCalledWith('/v1/chat/completions', expect.objectContaining({
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer gateway-key' },
  }))
  const first = sentBody()
  expect(first.stream).toBe(true)
  expect(first.messages[0].role).toBe('system')
  expect(first.messages[0].content).toContain('- [running] Find 10 new leads — Sales')
  expect(first.messages[0].content).toContain('- gemini: down (0/1 keys healthy)')
  expect(first.messages[0].content).toContain('Reply in the language of this locale: en')
  expect(container.textContent).toContain('Sales is finding leads.')
  expect(JSON.parse(localStorage.getItem(BRIEFING_LAST_KEY)!).answer).toBe('Good morning. Sales is finding leads.')

  vi.mocked(fetch).mockResolvedValueOnce(sse('Because gemini is down.'))
  const input = container.querySelector<HTMLInputElement>('input[aria-label="Ask Assistant about anything on this board…"]')!
  await act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setValue.call(input, 'Why?')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => input.form!.requestSubmit())
  expect(sentBody(1).messages.map(m => m.role)).toEqual(['system', 'user', 'assistant', 'user'])
  expect(sentBody(1).messages[2].content).toBe('Good morning. Sales is finding leads.')
  expect(container.textContent).toContain('Because gemini is down.')
})

it('shows the gateway error instead of a blank briefing', async () => {
  const { toast } = await import('@/lib/toast')
  const error = vi.spyOn(toast, 'error').mockReturnValue(0)
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: { message: 'No keys' } }, { status: 503 }))
  await open()
  await act(async () => button('Brief me').click())
  expect(error).toHaveBeenCalledWith('The briefing failed: No keys')
  expect(localStorage.getItem(BRIEFING_LAST_KEY)).toBeNull()
  expect(button('Brief me')).toBeTruthy()
})

it('shows deltas against yesterday, goal gauges and records today', async () => {
  const today = dayKey(new Date())
  const yesterday = shiftDay(today, -1)
  const board = defaultBoard()
  board.metrics[0] = { ...board.metrics[0], value: 2500, history: [{ day: shiftDay(today, -3), value: 1000 }, { day: yesterday, value: 2000 }] }
  board.metrics[1] = { ...board.metrics[1], value: 8, higherIsBetter: false, history: [{ day: yesterday, value: 10 }] }
  board.doneHistory = [{ day: yesterday, value: 0 }]
  localStorage.setItem(BRIEFING_BOARD_KEY, JSON.stringify(board))
  await open()

  const tiles = [...container.querySelectorAll('[role="meter"]')].map(m => m.closest('.rounded-xl')!.textContent)
  expect(tiles[0]).toContain('$2,500')
  expect(tiles[0]).toContain('25%vs yesterday')
  expect(tiles[1]).toContain('20%vs yesterday')
  expect(tiles[2]).toContain('+1vs yesterday')
  // Lower-is-better LEADS dropping reads as good news.
  expect(container.querySelector('.text-emerald-400')).toBeTruthy()
  const gauge = container.querySelector('[role="meter"]')!
  expect(gauge.getAttribute('aria-valuenow')).toBe('25')
  expect(gauge.getAttribute('aria-label')).toBe('MRR progress to target')

  const saved = JSON.parse(localStorage.getItem(BRIEFING_BOARD_KEY)!)
  expect(saved.metrics[0].history.at(-1)).toEqual({ day: today, value: 2500 })
  expect(saved.doneHistory.at(-1)).toEqual({ day: today, value: 1 })
})

it('focuses the pinned ask bar with the slash key', async () => {
  await open()
  await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true })) })
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Ask Assistant about anything on this board…')
})

import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PROFILE,
  SentenceChunker,
  VoiceActivityDetector,
  applyMemoryCommands,
  buildSystemPrompt,
  callGreeting,
  extractMemoryCommands,
  formatNow,
  isMemoryItem,
  parseList,
  parseProfile,
  requestMessages,
  rmsLevel,
  speakable,
  type AssistantMessage,
  type MemoryItem,
} from './assistant'

describe('parseProfile', () => {
  it('falls back to defaults for missing or broken data', () => {
    expect(parseProfile(null)).toEqual(DEFAULT_PROFILE)
    expect(parseProfile('{oops')).toEqual(DEFAULT_PROFILE)
  })
  it('keeps known string fields and rejects unknown engines', () => {
    const p = parseProfile(JSON.stringify({ userName: '지은', stt: 'server', tts: 'robot', extra: 1 }))
    expect(p.userName).toBe('지은')
    expect(p.stt).toBe('server')
    expect(p.tts).toBe(DEFAULT_PROFILE.tts)
    expect('extra' in p).toBe(false)
  })
})

describe('parseList', () => {
  it('drops invalid entries', () => {
    const raw = JSON.stringify([{ id: 'a', text: 'x', createdAt: 1 }, { id: 2 }, null])
    expect(parseList(raw, isMemoryItem)).toHaveLength(1)
    expect(parseList('nope', isMemoryItem)).toEqual([])
  })
})

describe('buildSystemPrompt', () => {
  const now = new Date(2026, 11, 16, 9, 5)
  it('includes the date, memories and persona', () => {
    const memory: MemoryItem[] = [{ id: '1', text: 'Dentist 2026-12-18 15:00', createdAt: 0 }]
    const prompt = buildSystemPrompt({ ...DEFAULT_PROFILE, userName: 'Jieun', persona: 'Be formal.' }, memory, now, false)
    expect(prompt).toContain('for Jieun')
    expect(prompt).toContain('2026-12-16 (Wednesday) 09:05')
    expect(prompt).toContain('- Dentist 2026-12-18 15:00')
    expect(prompt).toContain('Be formal.')
    expect(prompt).not.toContain('live voice call')
  })
  it('asks for short spoken replies on a call', () => {
    expect(buildSystemPrompt(DEFAULT_PROFILE, [], now, true)).toContain('live voice call')
  })
  it('formats the clock with zero padding', () => {
    expect(formatNow(new Date(2026, 0, 3, 7, 4))).toBe('2026-01-03 (Saturday) 07:04')
  })
})

describe('memory markers', () => {
  it('extracts and strips remember/forget markers', () => {
    const r = extractMemoryCommands('알겠습니다.\n[[remember: 금요일 10:00 팀 회의]]\n[[ Forget : 우유 사기 ]]\n메모했어요.')
    expect(r.remember).toEqual(['금요일 10:00 팀 회의'])
    expect(r.forget).toEqual(['우유 사기'])
    expect(r.text).toBe('알겠습니다.\n\n메모했어요.')
  })

  it('applies commands without duplicates and with fuzzy forget', () => {
    let n = 0
    const id = () => `id${++n}`
    const start: MemoryItem[] = [{ id: 'a', text: 'Buy milk', createdAt: 0 }, { id: 'b', text: 'Call mom on Sunday', createdAt: 0 }]
    const next = applyMemoryCommands(start, { remember: ['buy milk', 'Gym at 7'], forget: ['call mom'] }, 5, id)
    expect(next.map(m => m.text)).toEqual(['Buy milk', 'Gym at 7'])
    expect(next[1]).toEqual({ id: 'id1', text: 'Gym at 7', createdAt: 5 })
  })

  it('does not forget when a partial match is ambiguous', () => {
    const start: MemoryItem[] = [{ id: 'a', text: 'Call mom', createdAt: 0 }, { id: 'b', text: 'Call dad', createdAt: 0 }]
    expect(applyMemoryCommands(start, { remember: [], forget: ['call'] }, 0, () => 'x')).toHaveLength(2)
  })
})

describe('speakable', () => {
  it('removes markdown, links and markers', () => {
    expect(speakable('**Hi** [docs](http://x.y)\n- see https://a.b [[remember: x]] ok')).toBe('Hi docs see ok')
  })
})

describe('SentenceChunker', () => {
  it('emits sentences as they complete', () => {
    const c = new SentenceChunker()
    expect(c.push('Hello the')).toEqual([])
    expect(c.push('re. How are')).toEqual(['Hello there.'])
    expect(c.push(' you? Fine')).toEqual(['How are you?'])
    expect(c.flush()).toEqual(['Fine'])
  })
  it('handles CJK punctuation and never speaks a marker', () => {
    const c = new SentenceChunker()
    expect(c.push('네。 [[remember: 3시. 회의')).toEqual(['네。'])
    expect(c.push(']] 메모했어요! 또')).toEqual(['메모했어요!'])
    expect(c.flush()).toEqual(['또'])
  })
  it('cuts long unpunctuated runs at a space', () => {
    const c = new SentenceChunker(10)
    const out = c.push('one two three four five')
    expect(out[0]).toBe('one two')
  })
})

describe('VoiceActivityDetector', () => {
  const opts = { threshold: 0.1, minSpeechMs: 100, silenceMs: 500, maxUtteranceMs: 5000 }
  it('starts after sustained speech and ends after silence', () => {
    const v = new VoiceActivityDetector(opts)
    expect(v.frame(0.2, 0)).toBeNull()
    expect(v.frame(0.2, 50)).toBeNull()
    expect(v.frame(0.2, 120)).toBe('start')
    expect(v.frame(0.01, 300)).toBeNull()
    expect(v.frame(0.01, 619)).toBeNull()
    expect(v.frame(0.01, 620)).toBe('end')
    expect(v.active).toBe(false)
  })
  it('ignores short clicks', () => {
    const v = new VoiceActivityDetector(opts)
    v.frame(0.5, 0)
    expect(v.frame(0.0, 50)).toBeNull()
    expect(v.frame(0.5, 60)).toBeNull()
    expect(v.frame(0.5, 120)).toBeNull()
  })
  it('caps an utterance at the maximum length', () => {
    const v = new VoiceActivityDetector({ ...opts, maxUtteranceMs: 1000 })
    v.frame(0.5, 0)
    v.frame(0.5, 100)
    expect(v.frame(0.5, 1000)).toBe('end')
  })
})

describe('helpers', () => {
  it('computes RMS', () => {
    expect(rmsLevel([])).toBe(0)
    expect(rmsLevel([0.5, -0.5])).toBeCloseTo(0.5)
  })
  it('limits history sent to the model', () => {
    const history: AssistantMessage[] = Array.from({ length: 30 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: String(i), at: i }))
    const msgs = requestMessages('sys', history)
    expect(msgs[0]).toEqual({ role: 'system', content: 'sys' })
    expect(msgs).toHaveLength(21)
    expect(msgs[1].content).toBe('10')
  })
})

describe('callGreeting', () => {
  it('greets in the assistant language, by name when known', () => {
    expect(callGreeting('ko-KR', '지은')).toBe('지은님 안녕하세요, 무엇을 도와드릴까요?')
    expect(callGreeting('en-US', '')).toBe('Hello, how can I help you?')
    expect(callGreeting('xx', 'Sam')).toBe('Hello Sam, how can I help you?')
  })
})

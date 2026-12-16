// The personal assistant ("secretary") page's pure logic: its saved profile,
// the long-term memory it keeps, the system prompt built from both, and the
// pieces of the voice call loop that do not need a browser — splitting a
// streamed answer into speakable sentences and deciding, from microphone
// levels, when the caller has started and stopped talking.

export const ASSISTANT_PROFILE_KEY = 'assistant.profile'
export const ASSISTANT_MEMORY_KEY = 'assistant.memory'
export const ASSISTANT_HISTORY_KEY = 'assistant.history'

/** How many past turns go back to the model with every request. */
export const HISTORY_TURNS = 20

export type SpeechEngine = 'server' | 'browser'

export interface AssistantProfile {
  assistantName: string
  userName: string
  /** Free-form instructions: tone, role, what the assistant should know. */
  persona: string
  /** BCP-47 language for browser speech and the reply language hint. */
  language: string
  /** `auto` or a chat model id. */
  model: string
  /** Speech-to-text: the gateway's /v1/audio/transcriptions or the browser's own. */
  stt: SpeechEngine
  /** Text-to-speech: the gateway's /v1/audio/speech or the browser's own. */
  tts: SpeechEngine
  /** Voice name passed to /v1/audio/speech (empty = provider default). */
  voice: string
}

export const DEFAULT_PROFILE: AssistantProfile = {
  assistantName: '비서',
  userName: '',
  persona: '',
  language: 'ko-KR',
  model: 'auto',
  stt: 'browser',
  tts: 'browser',
  voice: '',
}

export interface MemoryItem {
  id: string
  text: string
  createdAt: number
}

export interface AssistantMessage {
  role: 'user' | 'assistant'
  content: string
  at: number
  /** Set when the turn arrived by voice. */
  voice?: boolean
}

export function parseProfile(raw: string | null | undefined): AssistantProfile {
  if (!raw) return { ...DEFAULT_PROFILE }
  try {
    const value = JSON.parse(raw) as Partial<AssistantProfile>
    const out = { ...DEFAULT_PROFILE }
    for (const key of Object.keys(DEFAULT_PROFILE) as (keyof AssistantProfile)[]) {
      const v = value?.[key]
      if (typeof v === 'string') (out as Record<string, string>)[key] = v
    }
    if (out.stt !== 'server' && out.stt !== 'browser') out.stt = DEFAULT_PROFILE.stt
    if (out.tts !== 'server' && out.tts !== 'browser') out.tts = DEFAULT_PROFILE.tts
    return out
  } catch {
    return { ...DEFAULT_PROFILE }
  }
}

export function parseList<T>(raw: string | null | undefined, valid: (v: unknown) => v is T): T[] {
  if (!raw) return []
  try {
    const value = JSON.parse(raw)
    return Array.isArray(value) ? value.filter(valid) : []
  } catch {
    return []
  }
}

export function isMemoryItem(v: unknown): v is MemoryItem {
  const m = v as MemoryItem
  return !!m && typeof m.id === 'string' && typeof m.text === 'string' && typeof m.createdAt === 'number'
}

export function isAssistantMessage(v: unknown): v is AssistantMessage {
  const m = v as AssistantMessage
  return !!m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && typeof m.at === 'number'
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/** Local date and time, written so a model can reason about "tomorrow at 3". */
export function formatNow(now: Date): string {
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} (${days[now.getDay()]}) ${pad(now.getHours())}:${pad(now.getMinutes())}`
}

/**
 * The system prompt for every turn. The memory protocol is plain text rather
 * than tool calling so it works on every free model the router may pick:
 * the assistant writes `[[remember: ...]]` / `[[forget: ...]]` and the page
 * strips those markers before showing or speaking the answer.
 */
export function buildSystemPrompt(profile: AssistantProfile, memory: readonly MemoryItem[], now: Date, voiceCall: boolean): string {
  const name = profile.assistantName.trim() || DEFAULT_PROFILE.assistantName
  const lines: string[] = [
    `You are ${name}, a warm, capable and discreet personal secretary${profile.userName.trim() ? ` for ${profile.userName.trim()}` : ''}.`,
    'You help with schedules, reminders, to-do lists, drafting messages and emails, summarising, planning and everyday questions.',
    `Current local date and time: ${formatNow(now)}.`,
    `Reply in the user's language (default: ${profile.language || DEFAULT_PROFILE.language}).`,
    '',
    'Long-term memory: when the user tells you something worth keeping (an appointment, a preference, a task, a person, a deadline), save it by writing on its own line:',
    '[[remember: <one short self-contained fact, include dates as YYYY-MM-DD HH:MM when known>]]',
    'When a saved fact is done or no longer true, remove it with [[forget: <the exact saved text>]].',
    'These markers are hidden from the user; still confirm briefly in words what you noted.',
  ]
  if (memory.length > 0) {
    lines.push('', 'What you remember about the user (oldest first):')
    for (const m of memory) lines.push(`- ${m.text}`)
  } else {
    lines.push('', 'You have no saved memories yet.')
  }
  if (voiceCall) {
    lines.push(
      '',
      'You are on a live voice call. Speak naturally and briefly: one to three short sentences, no markdown, no lists, no emoji, no URLs. Ask one question at a time.',
    )
  }
  if (profile.persona.trim()) {
    lines.push('', 'Additional instructions from the user:', profile.persona.trim())
  }
  return lines.join('\n')
}

export interface MemoryCommands {
  /** The answer with every marker removed, ready to show or speak. */
  text: string
  remember: string[]
  forget: string[]
}

const MEMORY_MARKER = /\[\[\s*(remember|forget)\s*:\s*([\s\S]*?)\]\]/gi

export function extractMemoryCommands(answer: string): MemoryCommands {
  const remember: string[] = []
  const forget: string[] = []
  const text = answer.replace(MEMORY_MARKER, (_m, kind: string, body: string) => {
    const fact = body.trim()
    if (fact) (kind.toLowerCase() === 'remember' ? remember : forget).push(fact)
    return ''
  })
  return { text: text.replace(/\n{3,}/g, '\n\n').trim(), remember, forget }
}

function normalise(s: string): string {
  return s.toLowerCase().replace(/\s+/g, ' ').trim()
}

/** Apply remember/forget to the memory list. Duplicates are not added twice;
 *  a forget matches exactly, or failing that, the one item that contains it. */
export function applyMemoryCommands(
  memory: readonly MemoryItem[],
  cmds: Pick<MemoryCommands, 'remember' | 'forget'>,
  now: number,
  newId: () => string,
): MemoryItem[] {
  let next = [...memory]
  for (const f of cmds.forget) {
    const target = normalise(f)
    const exact = next.findIndex(m => normalise(m.text) === target)
    if (exact >= 0) { next.splice(exact, 1); continue }
    const partial = next.filter(m => normalise(m.text).includes(target) || target.includes(normalise(m.text)))
    if (partial.length === 1) next = next.filter(m => m !== partial[0])
  }
  for (const r of cmds.remember) {
    if (next.some(m => normalise(m.text) === normalise(r))) continue
    next.push({ id: newId(), text: r, createdAt: now })
  }
  return next
}

/** Clean text for speech: drop markdown symbols, links and stray markers. */
export function speakable(text: string): string {
  return text
    .replace(MEMORY_MARKER, '')
    .replace(/\[\[[^\]]*$/, '') // a marker still arriving mid-stream
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[*_#>`~|]+/g, '')
    .replace(/^\s*[-•]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Incremental sentence splitter for streamed answers: feed it deltas, get back
 * the sentences that are complete so speech can start before the model is
 * done. A memory marker is never split, and very long runs without
 * punctuation are cut at a space so a call never goes silent for long.
 */
export class SentenceChunker {
  private buffer = ''
  private readonly maxChars: number
  constructor(maxChars = 220) { this.maxChars = maxChars }

  push(delta: string): string[] {
    // Speech only: complete memory markers are dropped as soon as they close,
    // and nothing after an unclosed `[[` is spoken until it does.
    this.buffer = (this.buffer + delta).replace(MEMORY_MARKER, '')
    const out: string[] = []
    for (;;) {
      const open = this.buffer.indexOf('[[')
      const searchable = open >= 0 ? this.buffer.slice(0, open) : this.buffer
      const match = /[.!?…](?=\s)|[。！？\n]/.exec(searchable)
      let cut = match ? match.index + 1 : -1
      if (cut < 0 && searchable.length > this.maxChars) {
        const space = searchable.lastIndexOf(' ', this.maxChars)
        cut = space > 0 ? space : this.maxChars
      }
      if (cut < 0) break
      const sentence = speakable(this.buffer.slice(0, cut))
      this.buffer = this.buffer.slice(cut)
      if (sentence) out.push(sentence)
    }
    return out
  }

  /** Whatever is left once the stream ends. */
  flush(): string[] {
    const rest = speakable(this.buffer)
    this.buffer = ''
    return rest ? [rest] : []
  }
}

export interface VadOptions {
  /** RMS level (0..1) above which a frame counts as speech. */
  threshold: number
  /** Speech this long (ms) starts an utterance. */
  minSpeechMs: number
  /** Silence this long (ms) after speech ends the utterance. */
  silenceMs: number
  /** An utterance is cut off at this length (ms) regardless. */
  maxUtteranceMs: number
}

export const DEFAULT_VAD: VadOptions = {
  threshold: 0.025,
  minSpeechMs: 180,
  silenceMs: 1100,
  maxUtteranceMs: 30_000,
}

export type VadEvent = 'start' | 'end' | null

/**
 * Voice-activity detector over microphone levels. `frame` is called with an
 * RMS level and a timestamp; it reports `start` when the caller begins
 * talking and `end` once they have been quiet long enough.
 */
export class VoiceActivityDetector {
  private speaking = false
  private aboveSince: number | null = null
  private lastVoice = 0
  private startedAt = 0
  private readonly opts: VadOptions
  constructor(opts: VadOptions = DEFAULT_VAD) { this.opts = opts }

  get active(): boolean {
    return this.speaking
  }

  reset(): void {
    this.speaking = false
    this.aboveSince = null
  }

  frame(level: number, now: number): VadEvent {
    const loud = level >= this.opts.threshold
    if (!this.speaking) {
      if (!loud) { this.aboveSince = null; return null }
      if (this.aboveSince === null) this.aboveSince = now
      if (now - this.aboveSince >= this.opts.minSpeechMs) {
        this.speaking = true
        this.startedAt = this.aboveSince
        this.lastVoice = now
        return 'start'
      }
      return null
    }
    if (loud) this.lastVoice = now
    if (now - this.lastVoice >= this.opts.silenceMs || now - this.startedAt >= this.opts.maxUtteranceMs) {
      this.reset()
      return 'end'
    }
    return null
  }
}

/** Root-mean-square level of one block of time-domain samples (-1..1). */
export function rmsLevel(samples: ArrayLike<number>): number {
  if (samples.length === 0) return 0
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
  return Math.sqrt(sum / samples.length)
}

/** The chat messages for one request: system prompt plus recent history. */
export function requestMessages(system: string, history: readonly AssistantMessage[]): { role: string; content: string }[] {
  return [
    { role: 'system', content: system },
    ...history.slice(-HISTORY_TURNS).map(m => ({ role: m.role, content: m.content })),
  ]
}

const GREETINGS: Record<string, [string, (name: string) => string]> = {
  ko: ['안녕하세요, 무엇을 도와드릴까요?', n => `${n}님 안녕하세요, 무엇을 도와드릴까요?`],
  en: ['Hello, how can I help you?', n => `Hello ${n}, how can I help you?`],
  ja: ['こんにちは、ご用件は何でしょうか？', n => `${n}さん、こんにちは。ご用件は何でしょうか？`],
  zh: ['你好，有什么可以帮你的吗？', n => `${n}，你好，有什么可以帮你的吗？`],
  es: ['Hola, ¿en qué puedo ayudarte?', n => `Hola ${n}, ¿en qué puedo ayudarte?`],
  fr: ['Bonjour, comment puis-je vous aider ?', n => `Bonjour ${n}, comment puis-je vous aider ?`],
  de: ['Hallo, wie kann ich helfen?', n => `Hallo ${n}, wie kann ich helfen?`],
}

/** The line the assistant opens a call with, in the language it speaks. */
export function callGreeting(language: string, userName: string): string {
  const [plain, named] = GREETINGS[language.split('-')[0].toLowerCase()] ?? GREETINGS.en
  return userName.trim() ? named(userName.trim()) : plain
}

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Mic, Phone, PhoneOff, Send, Trash2, Plus, Hand, Volume2 } from 'lucide-react'
import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { useI18n } from '@/i18n'
import { apiFetch } from '@/lib/api'
import { toast } from '@/lib/toast'
import { readChatStream } from '@/lib/playground-stream'
import { pickRecordingMimeType, recordingFilename } from '@/lib/transcription'
import {
  ASSISTANT_HISTORY_KEY,
  ASSISTANT_MEMORY_KEY,
  ASSISTANT_PROFILE_KEY,
  SentenceChunker,
  VoiceActivityDetector,
  applyMemoryCommands,
  buildSystemPrompt,
  callGreeting,
  extractMemoryCommands,
  isAssistantMessage,
  isMemoryItem,
  parseList,
  parseProfile,
  requestMessages,
  rmsLevel,
  type AssistantMessage,
  type AssistantProfile,
  type MemoryItem,
} from '@/lib/assistant'

// A personal secretary on top of the gateway: it chats through
// /v1/chat/completions with a system prompt built from the user's profile and
// a long-term memory it maintains itself, and it can take a hands-free voice
// call — the microphone is watched for speech, each utterance is transcribed
// (the gateway's /v1/audio/transcriptions or the browser's recogniser), and
// the streamed answer is spoken sentence by sentence (/v1/audio/speech or the
// browser's voice) so it starts talking before the model has finished.

type CallPhase = 'idle' | 'connecting' | 'listening' | 'hearing' | 'thinking' | 'speaking'

const MAX_SAVED_MESSAGES = 200

function load<T>(key: string, fallback: T, parse: (raw: string | null) => T): T {
  try { return parse(localStorage.getItem(key)) } catch { return fallback }
}

function save(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* storage full or blocked */ }
}

function newId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`
}

function apiBase(): string {
  return import.meta.env.BASE_URL.replace(/\/$/, '')
}

async function errorMessage(res: Response): Promise<string> {
  const body = await res.json().catch(() => null) as { error?: { message?: string } } | null
  return body?.error?.message || `HTTP ${res.status}`
}

// The browser's speech recogniser, where there is one (Chrome, Edge, Safari).
type Recognition = {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}
function recognitionCtor(): (new () => Recognition) | null {
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

/** Plays spoken sentences strictly in order, fetching server audio ahead. */
class SpeechQueue {
  private items: { ready: Promise<string | null>; text: string }[] = []
  private playing = false
  private audio: HTMLAudioElement | null = null
  // Held so Chrome does not garbage-collect a playing utterance, which drops its onend.
  private utterance: SpeechSynthesisUtterance | null = null
  private stopped = false
  private idleResolvers: (() => void)[] = []

  private readonly profile: AssistantProfile
  private readonly apiKey: string | undefined
  private readonly onError: (m: string) => void

  constructor(profile: AssistantProfile, apiKey: string | undefined, onError: (m: string) => void) {
    this.profile = profile
    this.apiKey = apiKey
    this.onError = onError
  }

  enqueue(text: string) {
    if (this.stopped) return
    const ready = this.profile.tts === 'server' ? this.fetchAudio(text) : Promise.resolve(null)
    // Fetched ahead of playback: it is awaited (and its error reported) in run().
    ready.catch(() => {})
    this.items.push({ ready, text })
    if (!this.playing) void this.run()
  }

  /** Resolves once everything queued so far has been spoken. */
  idle(): Promise<void> {
    if (!this.playing && this.items.length === 0) return Promise.resolve()
    return new Promise(resolve => this.idleResolvers.push(resolve))
  }

  stop() {
    this.stopped = true
    this.items = []
    if (this.audio) { this.audio.pause(); this.audio = null }
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel()
    this.finish()
  }

  private finish() {
    this.playing = false
    const resolvers = this.idleResolvers
    this.idleResolvers = []
    resolvers.forEach(r => r())
  }

  private async fetchAudio(text: string): Promise<string | null> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (this.apiKey) headers['Authorization'] = `Bearer ${this.apiKey}`
    const body: Record<string, string> = { input: text, response_format: 'mp3' }
    if (this.profile.voice.trim()) body.voice = this.profile.voice.trim()
    const res = await fetch(`${apiBase()}/v1/audio/speech`, { method: 'POST', headers, body: JSON.stringify(body) })
    if (!res.ok) throw new Error(await errorMessage(res))
    return URL.createObjectURL(await res.blob())
  }

  private async run() {
    this.playing = true
    while (this.items.length > 0 && !this.stopped) {
      const item = this.items.shift()!
      try {
        const url = await item.ready
        if (this.stopped) { if (url) URL.revokeObjectURL(url); break }
        if (url) await this.playUrl(url)
        else await this.speakBrowser(item.text)
      } catch (err) {
        this.onError(err instanceof Error ? err.message : String(err))
        // The server voice failed: say it with the browser's voice instead.
        if (!this.stopped) await this.speakBrowser(item.text).catch(() => {})
      }
    }
    this.finish()
  }

  private playUrl(url: string): Promise<void> {
    return new Promise(resolve => {
      const audio = new Audio(url)
      this.audio = audio
      const done = () => { URL.revokeObjectURL(url); this.audio = null; resolve() }
      audio.onended = done
      audio.onerror = done
      audio.play().catch(done)
    })
  }

  private speakBrowser(text: string): Promise<void> {
    return new Promise(resolve => {
      if (typeof speechSynthesis === 'undefined') { resolve(); return }
      const u = new SpeechSynthesisUtterance(text)
      u.lang = this.profile.language || 'ko-KR'
      const voice = speechSynthesis.getVoices().find(v => v.name === this.profile.voice)
        ?? speechSynthesis.getVoices().find(v => v.lang === u.lang)
      if (voice) u.voice = voice
      this.utterance = u
      // onend is not always delivered (Chrome drops it now and then): never let
      // a lost event leave the call stuck on "speaking".
      const watchdog = window.setTimeout(() => done(), 4000 + text.length * 250)
      const done = () => { window.clearTimeout(watchdog); if (this.utterance === u) this.utterance = null; resolve() }
      u.onend = done
      u.onerror = done
      speechSynthesis.speak(u)
    })
  }
}

export default function AssistantPage() {
  const { t } = useI18n()
  const { data: keyData } = useQuery<{ apiKey: string }>({
    queryKey: ['unified-key'],
    queryFn: () => apiFetch('/api/settings/api-key'),
  })
  const apiKey = keyData?.apiKey

  const [profile, setProfile] = useState<AssistantProfile>(() => load(ASSISTANT_PROFILE_KEY, parseProfile(null), parseProfile))
  const [memory, setMemory] = useState<MemoryItem[]>(() => load(ASSISTANT_MEMORY_KEY, [], r => parseList(r, isMemoryItem)))
  const [messages, setMessages] = useState<AssistantMessage[]>(() => load(ASSISTANT_HISTORY_KEY, [], r => parseList(r, isAssistantMessage)))
  const [draft, setDraft] = useState('')
  const [streaming, setStreaming] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [newMemory, setNewMemory] = useState('')
  const [phase, setPhase] = useState<CallPhase>('idle')
  const [level, setLevel] = useState(0)
  const [callStart, setCallStart] = useState<number | null>(null)
  const [, tick] = useState(0)

  useEffect(() => save(ASSISTANT_PROFILE_KEY, profile), [profile])
  useEffect(() => save(ASSISTANT_MEMORY_KEY, memory), [memory])
  useEffect(() => save(ASSISTANT_HISTORY_KEY, messages.slice(-MAX_SAVED_MESSAGES)), [messages])

  // Latest values for the call loop, which lives in callbacks, not renders.
  const live = useRef({ profile, memory, messages, apiKey })
  live.current = { profile, memory, messages, apiKey }

  const phaseRef = useRef<CallPhase>('idle')
  const setCallPhase = (p: CallPhase) => { phaseRef.current = p; setPhase(p) }

  const call = useRef<{
    stream: MediaStream
    ctx: AudioContext
    timer: number
    recorder: MediaRecorder | null
    chunks: BlobPart[]
    recognition: Recognition | null
    queue: SpeechQueue | null
    abort: AbortController | null
    vad: VoiceActivityDetector
    listenSince: number
    /** False once the browser recogniser failed for good: record and use the gateway. */
    browserStt: boolean
  } | null>(null)

  const transcriptEnd = useRef<HTMLDivElement>(null)
  useEffect(() => { transcriptEnd.current?.scrollIntoView({ block: 'end' }) }, [messages, streaming])

  useEffect(() => {
    if (callStart === null) return
    const id = window.setInterval(() => tick(n => n + 1), 1000)
    return () => window.clearInterval(id)
  }, [callStart])

  // Never leave the microphone open behind the page.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; hangUp() }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const recognitionAvailable = useMemo(() => typeof window !== 'undefined' && recognitionCtor() !== null, [])
  const effectiveStt = profile.stt === 'browser' && !recognitionAvailable ? 'server' : profile.stt

  function updateProfile<K extends keyof AssistantProfile>(key: K, value: AssistantProfile[K]) {
    setProfile(p => ({ ...p, [key]: value }))
  }

  /** One exchange: send the user's words, stream the answer, keep the memory. */
  async function converse(text: string, voice: boolean, queue: SpeechQueue | null, signal?: AbortSignal): Promise<void> {
    const { profile: p, memory: mem, messages: history, apiKey: key } = live.current
    const userMsg: AssistantMessage = { role: 'user', content: text, at: Date.now(), voice }
    const nextHistory = [...history, userMsg]
    live.current.messages = nextHistory
    setMessages(nextHistory)
    setStreaming('')

    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (key) headers['Authorization'] = `Bearer ${key}`
    const body: Record<string, unknown> = {
      messages: requestMessages(buildSystemPrompt(p, mem, new Date(), voice), nextHistory),
      stream: true,
    }
    if (p.model.trim() && p.model.trim() !== 'auto') body.model = p.model.trim()

    let answer = ''
    try {
      const res = await fetch(`${apiBase()}/v1/chat/completions`, { method: 'POST', headers, body: JSON.stringify(body), signal })
      if (!res.ok) throw new Error(await errorMessage(res))
      const chunker = new SentenceChunker()
      if (res.body && (res.headers.get('Content-Type') ?? '').includes('text/event-stream')) {
        const result = await readChatStream(res.body, {
          onDelta: d => {
            answer += d
            setStreaming(extractMemoryCommands(answer).text)
            if (queue) for (const s of chunker.push(d)) queue.enqueue(s)
          },
        })
        if (result.error && !answer) throw new Error(result.error)
      } else {
        const data = await res.json()
        answer = data.choices?.[0]?.message?.content ?? ''
        if (queue) for (const s of chunker.push(answer)) queue.enqueue(s)
      }
      if (queue) for (const s of chunker.flush()) queue.enqueue(s)
    } catch (err) {
      if (signal?.aborted) {
        if (!answer) { setStreaming(null); return }
      } else {
        const msg = err instanceof Error ? err.message : String(err)
        toast.error(t('assistant.replyFailed', { reason: msg }))
        if (queue) queue.enqueue(t('assistant.spokenError'))
        setStreaming(null)
        return
      }
    }

    const cmds = extractMemoryCommands(answer)
    if (cmds.remember.length || cmds.forget.length) {
      const nextMemory = applyMemoryCommands(live.current.memory, cmds, Date.now(), newId)
      live.current.memory = nextMemory
      setMemory(nextMemory)
      if (cmds.remember.length) toast.success(t('assistant.memorySaved', { count: cmds.remember.length }))
    }
    const reply: AssistantMessage = { role: 'assistant', content: cmds.text || '…', at: Date.now(), voice }
    const done = [...live.current.messages, reply]
    live.current.messages = done
    setMessages(done)
    setStreaming(null)
  }

  async function sendText() {
    const text = draft.trim()
    if (!text || busy) return
    setDraft('')
    setBusy(true)
    try {
      // During a call a typed message is answered aloud too.
      const c = call.current
      if (c) {
        c.abort?.abort()
        c.queue?.stop()
        await handleUtterance(text)
      } else {
        await converse(text, false, null)
      }
    } finally {
      setBusy(false)
    }
  }

  // ---- the voice call -------------------------------------------------------

  async function startCall() {
    if (call.current) return
    if (!navigator.mediaDevices?.getUserMedia) {
      toast.error(t('assistant.noMic'))
      return
    }
    setCallPhase('connecting')
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
    } catch (err) {
      setCallPhase('idle')
      toast.error(t('assistant.micDenied', { reason: err instanceof Error ? err.message : String(err) }))
      return
    }
    // The page was left while the permission prompt was open.
    if (!mounted.current || call.current) {
      stream.getTracks().forEach(track => track.stop())
      return
    }
    const ctx = new AudioContext()
    const source = ctx.createMediaStreamSource(stream)
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 1024
    source.connect(analyser)
    const samples = new Float32Array(analyser.fftSize)
    // Unlock speech playback on this user gesture (Safari, Chrome autoplay).
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel()

    const timer = window.setInterval(() => {
      analyser.getFloatTimeDomainData(samples)
      const lvl = rmsLevel(samples)
      setLevel(lvl)
      const c = call.current
      // The browser recogniser does its own endpointing; the VAD drives the recorder.
      if (!c || c.browserStt) return
      const p = phaseRef.current
      if (p !== 'listening' && p !== 'hearing') return
      const ev = c.vad.frame(lvl, performance.now())
      if (ev === 'start') setCallPhase('hearing')
      if (ev === 'end') finishRecording()
      // A long silence: restart the recorder so the clip stays small.
      if (p === 'listening' && performance.now() - c.listenSince > 20_000) startRecorder()
    }, 50)

    call.current = {
      stream, ctx, timer, recorder: null, chunks: [], recognition: null, queue: null, abort: null,
      vad: new VoiceActivityDetector(), listenSince: performance.now(),
      browserStt: live.current.profile.stt === 'browser' && recognitionCtor() !== null,
    }
    setCallStart(Date.now())

    // The assistant picks up with a greeting, as a call would.
    await speakOnly(callGreeting(live.current.profile.language, live.current.profile.userName))
    // Unless the greeting was cut short by an interrupt (already listening) or
    // a typed message (already answering), start listening.
    if (call.current && phaseRef.current === 'speaking') listen()
  }

  async function speakOnly(text: string) {
    const c = call.current
    if (!c) return
    setCallPhase('speaking')
    const q = new SpeechQueue(live.current.profile, live.current.apiKey, m => toast.error(t('assistant.speechFailed', { reason: m })))
    c.queue = q
    q.enqueue(text)
    await q.idle()
  }

  function listen() {
    const c = call.current
    if (!c) return
    c.vad.reset()
    setCallPhase('listening')
    // listen() can run twice in a row (an interrupt during the greeting):
    // never leave a second recogniser running behind the new one.
    const previous = c.recognition
    c.recognition = null
    previous?.abort()
    const p = live.current.profile
    const Ctor = recognitionCtor()
    if (c.browserStt && Ctor) {
      const rec = new Ctor()
      rec.lang = p.language || 'ko-KR'
      rec.continuous = false
      rec.interimResults = false
      let heard = ''
      let fatal = false
      rec.onresult = e => {
        // results holds every result so far, not just the new one.
        heard = Array.from(e.results).filter(r => r.isFinal).map(r => r[0].transcript).join('')
      }
      rec.onerror = e => {
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
          fatal = true
          toast.error(t('assistant.micDenied', { reason: e.error }))
        } else if (e.error === 'network' || e.error === 'audio-capture' || e.error === 'language-not-supported') {
          // The recogniser cannot work here (Electron, Brave, offline, no
          // speech service for the language). Retrying would loop silently.
          fatal = true
        }
      }
      rec.onend = () => {
        const cur = call.current
        if (!cur || cur.recognition !== rec) return
        cur.recognition = null
        if (phaseRef.current !== 'listening') return
        if (fatal) {
          cur.browserStt = false
          toast.info(t('assistant.browserSttMissing'))
          listen()
          return
        }
        if (heard.trim()) void handleUtterance(heard.trim())
        else listen() // nothing said yet: keep listening
      }
      c.recognition = rec
      try { rec.start() } catch { /* already started */ }
      return
    }
    startRecorder()
  }

  function startRecorder() {
    const c = call.current
    if (!c) return
    if (c.recorder && c.recorder.state !== 'inactive') {
      c.recorder.onstop = null
      c.recorder.stop()
    }
    const mimeType = pickRecordingMimeType(type => MediaRecorder.isTypeSupported(type))
    const recorder = new MediaRecorder(c.stream, mimeType ? { mimeType } : undefined)
    c.chunks = []
    recorder.ondataavailable = e => { if (e.data.size > 0 && call.current) call.current.chunks.push(e.data) }
    recorder.start(250)
    c.recorder = recorder
    c.listenSince = performance.now()
  }

  function finishRecording() {
    const c = call.current
    const recorder = c?.recorder
    if (!c || !recorder || recorder.state === 'inactive') return
    setCallPhase('thinking')
    recorder.onstop = () => {
      const blob = new Blob(c.chunks, { type: recorder.mimeType || 'audio/webm' })
      c.recorder = null
      void transcribeAndAnswer(blob)
    }
    recorder.stop()
  }

  async function transcribeAndAnswer(blob: Blob) {
    try {
      const form = new FormData()
      form.append('file', blob, recordingFilename(blob.type))
      form.append('model', 'auto')
      form.append('response_format', 'json')
      const lang = live.current.profile.language.split('-')[0]
      if (lang) form.append('language', lang)
      const headers: Record<string, string> = {}
      if (live.current.apiKey) headers['Authorization'] = `Bearer ${live.current.apiKey}`
      const res = await fetch(`${apiBase()}/v1/audio/transcriptions`, { method: 'POST', headers, body: form })
      if (!res.ok) throw new Error(await errorMessage(res))
      const data = await res.json() as { text?: string }
      const text = (data.text ?? '').trim()
      if (!call.current) return
      if (!text) { listen(); return }
      await handleUtterance(text)
    } catch (err) {
      toast.error(t('assistant.transcribeFailed', { reason: err instanceof Error ? err.message : String(err) }))
      if (call.current) listen()
    }
  }

  async function handleUtterance(text: string) {
    const c = call.current
    if (!c) return
    c.recognition?.abort()
    c.recognition = null
    if (c.recorder && c.recorder.state !== 'inactive') { c.recorder.onstop = null; c.recorder.stop(); c.recorder = null }
    setCallPhase('thinking')
    const queue = new SpeechQueue(live.current.profile, live.current.apiKey, m => toast.error(t('assistant.speechFailed', { reason: m })))
    const abort = new AbortController()
    c.queue = queue
    c.abort = abort
    // Switch the indicator to "speaking" once the first sentence starts.
    const origEnqueue = queue.enqueue.bind(queue)
    queue.enqueue = (s: string) => { if (phaseRef.current === 'thinking') setCallPhase('speaking'); origEnqueue(s) }
    await converse(text, true, queue, abort.signal)
    await queue.idle()
    if (call.current === c && !abort.signal.aborted) listen()
  }

  /** Cut the assistant off mid-sentence and go back to listening. */
  function interrupt() {
    const c = call.current
    if (!c) return
    c.abort?.abort()
    c.queue?.stop()
    listen()
  }

  function hangUp() {
    const c = call.current
    call.current = null
    if (!c) { setCallPhase('idle'); return }
    window.clearInterval(c.timer)
    c.abort?.abort()
    c.queue?.stop()
    c.recognition?.abort()
    if (c.recorder && c.recorder.state !== 'inactive') { c.recorder.onstop = null; c.recorder.stop() }
    c.stream.getTracks().forEach(track => track.stop())
    void c.ctx.close().catch(() => {})
    setCallStart(null)
    setLevel(0)
    setStreaming(null)
    setCallPhase('idle')
  }

  // ---- memory ---------------------------------------------------------------

  function addMemory() {
    const text = newMemory.trim()
    if (!text) return
    setMemory(m => applyMemoryCommands(m, { remember: [text], forget: [] }, Date.now(), newId))
    setNewMemory('')
  }

  const inCall = phase !== 'idle'
  const elapsed = callStart ? Math.floor((Date.now() - callStart) / 1000) : 0
  const clock = `${String(Math.floor(elapsed / 60)).padStart(2, '0')}:${String(elapsed % 60).padStart(2, '0')}`
  const ring = Math.min(1, level * 12)

  return (
    <div className="space-y-6">
      <PageHeader title={t('assistant.title')} description={t('assistant.description')} />

      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <div className="space-y-4 min-w-0">
          {/* Call panel */}
          <div className="rounded-xl border p-6 flex flex-col items-center gap-4 text-center">
            <div className="relative flex items-center justify-center size-32">
              <div
                className={`absolute inset-0 rounded-full transition-transform duration-100 ${inCall ? 'bg-primary/15' : 'bg-muted'}`}
                style={{ transform: `scale(${inCall ? 0.8 + ring * 0.35 : 0.8})` }}
              />
              <div className={`relative flex items-center justify-center size-20 rounded-full ${inCall ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'}`}>
                {phase === 'speaking' ? <Volume2 className="size-8" /> : <Mic className="size-8" />}
              </div>
            </div>
            <div>
              <div className="text-lg font-medium">{profile.assistantName || t('assistant.defaultName')}</div>
              <div className="text-sm text-muted-foreground" aria-live="polite">
                {inCall ? `${t(`assistant.phase.${phase}`)} · ${clock}` : t('assistant.phase.idle')}
              </div>
            </div>
            <div className="flex gap-3">
              {!inCall ? (
                <Button size="lg" className="rounded-full gap-2 bg-green-600 hover:bg-green-700 text-white" onClick={() => void startCall()}>
                  <Phone className="size-4" /> {t('assistant.call')}
                </Button>
              ) : (
                <>
                  {(phase === 'speaking' || phase === 'thinking') && (
                    <Button size="lg" variant="outline" className="rounded-full gap-2" onClick={interrupt}>
                      <Hand className="size-4" /> {t('assistant.interrupt')}
                    </Button>
                  )}
                  {phase === 'hearing' && effectiveStt === 'server' && (
                    <Button size="lg" variant="outline" className="rounded-full gap-2" onClick={finishRecording}>
                      <Send className="size-4" /> {t('assistant.doneTalking')}
                    </Button>
                  )}
                  <Button size="lg" variant="destructive" className="rounded-full gap-2" onClick={hangUp} disabled={phase === 'connecting'}>
                    <PhoneOff className="size-4" /> {t('assistant.hangUp')}
                  </Button>
                </>
              )}
            </div>
            {profile.stt === 'browser' && !recognitionAvailable && (
              <p className="text-xs text-muted-foreground">{t('assistant.browserSttMissing')}</p>
            )}
          </div>

          {/* Transcript + text chat */}
          <div className="rounded-xl border flex flex-col h-[28rem]">
            <div className="flex items-center justify-between px-4 py-2 border-b">
              <span className="text-sm font-medium">{t('assistant.conversation')}</span>
              <Button variant="ghost" size="sm" onClick={() => setMessages([])} disabled={messages.length === 0 || busy}>
                <Trash2 className="size-3.5 mr-1" /> {t('assistant.clear')}
              </Button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {messages.length === 0 && streaming === null && (
                <p className="text-sm text-muted-foreground text-center mt-8">{t('assistant.empty')}</p>
              )}
              {messages.map((m, i) => (
                <div key={i} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                  <div className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm whitespace-pre-wrap ${m.role === 'user' ? 'bg-primary text-primary-foreground' : 'bg-muted'}`}>
                    {m.voice && <Mic className="inline size-3 mr-1 opacity-60" />}
                    {m.content}
                  </div>
                </div>
              ))}
              {streaming !== null && (
                <div className="flex justify-start">
                  <div className="max-w-[80%] rounded-2xl px-3 py-2 text-sm whitespace-pre-wrap bg-muted">{streaming || '…'}</div>
                </div>
              )}
              <div ref={transcriptEnd} />
            </div>
            <form className="flex gap-2 p-3 border-t" onSubmit={e => { e.preventDefault(); void sendText() }}>
              <Input value={draft} onChange={e => setDraft(e.target.value)} placeholder={t('assistant.placeholder')} disabled={busy} />
              <Button type="submit" disabled={busy || !draft.trim()} aria-label={t('assistant.send')}>
                <Send className="size-4" />
              </Button>
            </form>
          </div>
        </div>

        <div className="space-y-4">
          {/* Memory */}
          <div className="rounded-xl border p-4 space-y-3">
            <div>
              <div className="text-sm font-medium">{t('assistant.memory')}</div>
              <p className="text-xs text-muted-foreground">{t('assistant.memoryHint')}</p>
            </div>
            <ul className="space-y-1 max-h-64 overflow-y-auto">
              {memory.length === 0 && <li className="text-xs text-muted-foreground">{t('assistant.memoryEmpty')}</li>}
              {memory.map(m => (
                <li key={m.id} className="flex items-start gap-2 text-sm group">
                  <span className="flex-1 break-words">{m.text}</span>
                  <button
                    type="button"
                    className="text-muted-foreground hover:text-destructive"
                    onClick={() => setMemory(list => list.filter(x => x.id !== m.id))}
                    aria-label={t('assistant.forget')}
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </li>
              ))}
            </ul>
            <form className="flex gap-2" onSubmit={e => { e.preventDefault(); addMemory() }}>
              <Input value={newMemory} onChange={e => setNewMemory(e.target.value)} placeholder={t('assistant.addMemory')} />
              <Button type="submit" variant="outline" size="icon" disabled={!newMemory.trim()} aria-label={t('assistant.addMemory')}>
                <Plus className="size-4" />
              </Button>
            </form>
          </div>

          {/* Profile */}
          <div className="rounded-xl border p-4 space-y-3">
            <div className="text-sm font-medium">{t('assistant.settings')}</div>
            <Field label={t('assistant.assistantName')}>
              <Input value={profile.assistantName} onChange={e => updateProfile('assistantName', e.target.value)} />
            </Field>
            <Field label={t('assistant.userName')}>
              <Input value={profile.userName} onChange={e => updateProfile('userName', e.target.value)} />
            </Field>
            <Field label={t('assistant.persona')}>
              <Textarea rows={3} value={profile.persona} onChange={e => updateProfile('persona', e.target.value)} placeholder={t('assistant.personaPlaceholder')} />
            </Field>
            <Field label={t('assistant.language')}>
              <select className="w-full h-8 rounded-md border bg-transparent px-2 text-sm" value={profile.language} onChange={e => updateProfile('language', e.target.value)}>
                {['ko-KR', 'en-US', 'ja-JP', 'zh-CN', 'es-ES', 'fr-FR', 'de-DE'].map(l => <option key={l} value={l}>{l}</option>)}
              </select>
            </Field>
            <Field label={t('assistant.model')}>
              <Input value={profile.model} onChange={e => updateProfile('model', e.target.value)} placeholder="auto" />
            </Field>
            <Field label={t('assistant.stt')}>
              <select className="w-full h-8 rounded-md border bg-transparent px-2 text-sm" value={profile.stt} onChange={e => updateProfile('stt', e.target.value as AssistantProfile['stt'])} disabled={inCall}>
                <option value="browser">{t('assistant.engineBrowser')}</option>
                <option value="server">{t('assistant.engineServer')}</option>
              </select>
            </Field>
            <Field label={t('assistant.tts')}>
              <select className="w-full h-8 rounded-md border bg-transparent px-2 text-sm" value={profile.tts} onChange={e => updateProfile('tts', e.target.value as AssistantProfile['tts'])} disabled={inCall}>
                <option value="browser">{t('assistant.engineBrowser')}</option>
                <option value="server">{t('assistant.engineServer')}</option>
              </select>
            </Field>
            <Field label={t('assistant.voice')}>
              <Input value={profile.voice} onChange={e => updateProfile('voice', e.target.value)} placeholder={t('assistant.voicePlaceholder')} />
            </Field>
          </div>
        </div>
      </div>
    </div>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      {children}
    </label>
  )
}

// Speech output shared by the Assistant and Briefing pages: sentences are
// played strictly in order, with the gateway's /v1/audio/speech audio fetched
// ahead while the previous sentence plays, or with the browser's own voice.
// When a server voice fails, that sentence falls back to the browser voice.

import type { AssistantProfile } from '@/lib/assistant'

export function apiBase(): string {
  return import.meta.env.BASE_URL.replace(/\/$/, '')
}

/** The gateway's `{ error: { message } }` body, or the HTTP status. */
export async function errorMessage(res: Response): Promise<string> {
  const body = await res.json().catch(() => null) as { error?: { message?: string } } | null
  return body?.error?.message || `HTTP ${res.status}`
}

type SpeechProfile = Pick<AssistantProfile, 'tts' | 'voice' | 'language'>

/** Plays spoken sentences strictly in order, fetching server audio ahead. */
export class SpeechQueue {
  private items: { ready: Promise<string | null>; text: string }[] = []
  private playing = false
  private audio: HTMLAudioElement | null = null
  private stopped = false
  private idleResolvers: (() => void)[] = []

  private readonly profile: SpeechProfile
  private readonly apiKey: string | undefined
  private readonly onError: (m: string) => void

  constructor(profile: SpeechProfile, apiKey: string | undefined, onError: (m: string) => void) {
    this.profile = profile
    this.apiKey = apiKey
    this.onError = onError
  }

  enqueue(text: string) {
    if (this.stopped) return
    const ready = this.profile.tts === 'server' ? this.fetchAudio(text) : Promise.resolve(null)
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
      u.onend = () => resolve()
      u.onerror = () => resolve()
      speechSynthesis.speak(u)
    })
  }
}

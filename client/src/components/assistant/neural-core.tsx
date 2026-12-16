import { useEffect, useRef } from 'react'

// The assistant's "command centre" core: a slowly turning cloud of coloured
// particles with module nodes wired to it. It is drawn on a 2D canvas and
// reacts to the call: it breathes with the microphone level while listening,
// swirls while the model is thinking and pulses while the assistant speaks.
// Packets of light travel along the wires of the modules that are busy.

export type CorePhase = 'idle' | 'connecting' | 'listening' | 'hearing' | 'thinking' | 'speaking'

export type CoreNode = {
  id: string
  label: string
  detail: string
  /** Hex colour, e.g. #22d3ee. */
  color: string
  /** Position as a fraction of the panel's width and height. */
  x: number
  y: number
  active: boolean
  /** Packets travel toward the core ('in') or away from it ('out'). */
  flow: 'in' | 'out'
  /** Time (Date.now()) of a one-off flash, such as a saved memory. */
  flashAt?: number
}

const CENTER = { x: 0.5, y: 0.47 }
const HUES = [190, 300, 265, 140, 35, 345]

type Particle = { x: number; y: number; z: number; size: number; twinkle: number; group: number; strand: boolean }
type Packet = { node: number; t: number; speed: number }

function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', ''), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function makeParticles(count: number): Particle[] {
  const list: Particle[] = []
  for (let i = 0; i < count; i++) {
    const u = Math.random() * 2 - 1
    const th = Math.random() * Math.PI * 2
    const s = Math.sqrt(1 - u * u)
    // Dense towards the middle, thinning out to the edge.
    let r = Math.pow(Math.random(), 1.6) * 0.95 + 0.05
    // A few strands reach far out, like nerves leaving the core.
    const strand = Math.random() < 0.12
    if (strand) r = 0.7 + Math.random() * 0.85
    const group = Math.floor(((th + u * 0.9 + Math.PI * 2) / (Math.PI * 2)) * HUES.length) % HUES.length
    list.push({
      x: s * Math.cos(th) * r,
      y: u * r * 0.82,
      z: s * Math.sin(th) * r,
      size: 0.7 + Math.random() * 1.6,
      twinkle: Math.random() * Math.PI * 2,
      group,
      strand,
    })
  }
  // Draw grouped by colour so the fill style changes only a few times a frame.
  return list.sort((a, b) => a.group - b.group)
}

function makeLinks(particles: Particle[], count: number): [number, number][] {
  const links: [number, number][] = []
  for (let tries = 0; links.length < count && tries < count * 40; tries++) {
    const a = Math.floor(Math.random() * particles.length)
    const b = Math.floor(Math.random() * particles.length)
    const pa = particles[a], pb = particles[b]
    if (a === b || pa.group !== pb.group) continue
    const d = Math.hypot(pa.x - pb.x, pa.y - pb.y, pa.z - pb.z)
    if (d > 0.08 && d < 0.32) links.push([a, b])
  }
  return links
}

/** The phase's target energy (0–1) and turning speed (radians a second). */
function phaseMotion(phase: CorePhase, level: number, time: number): { energy: number; spin: number } {
  const mic = Math.min(1, level * 10)
  switch (phase) {
    case 'connecting': return { energy: 0.35 + 0.15 * Math.sin(time * 6), spin: 0.25 }
    case 'listening': return { energy: 0.32 + mic * 0.5, spin: 0.12 }
    case 'hearing': return { energy: 0.5 + mic * 0.5, spin: 0.18 }
    case 'thinking': return { energy: 0.62 + 0.08 * Math.sin(time * 9), spin: 0.9 }
    case 'speaking': return { energy: 0.55 + 0.3 * Math.abs(Math.sin(time * 7.3) * Math.sin(time * 3.1)), spin: 0.22 }
    default: return { energy: 0.3, spin: 0.07 }
  }
}

export function NeuralCore({ phase, level, nodes, className }: {
  phase: CorePhase
  level: number
  nodes: CoreNode[]
  className?: string
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const latest = useRef({ phase, level, nodes })
  useEffect(() => { latest.current = { phase, level, nodes } })

  useEffect(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false

    let width = 0, height = 0, dpr = 1
    let particles: Particle[] = []
    let links: [number, number][] = []
    let stars: { x: number; y: number; r: number; tw: number }[] = []

    const resize = () => {
      const rect = canvas.getBoundingClientRect()
      dpr = Math.min(2, window.devicePixelRatio || 1)
      width = Math.max(1, Math.round(rect.width * dpr))
      height = Math.max(1, Math.round(rect.height * dpr))
      canvas.width = width
      canvas.height = height
      const count = rect.width < 600 ? 900 : 1600
      if (particles.length !== count) {
        particles = makeParticles(count)
        links = makeLinks(particles, Math.round(count / 4))
      }
      stars = Array.from({ length: Math.round(rect.width / 6) }, () => ({
        x: Math.random(), y: Math.random(), r: Math.random() * 1.1 + 0.2, tw: Math.random() * Math.PI * 2,
      }))
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(canvas)

    const packets: Packet[] = []
    const nextSpawn: number[] = []
    const projected = new Float32Array(4096 * 3)
    let angle = 0
    let energy = 0.3
    let last = performance.now()
    let frame = 0

    const curve = (node: CoreNode, cx: number, cy: number) => {
      const nx = node.x * width, ny = node.y * height
      const mx = (cx + nx) / 2, my = (cy + ny) / 2
      const dx = nx - cx, dy = ny - cy
      // Bend each wire a little to one side so they do not look ruled.
      return { nx, ny, qx: mx - dy * 0.18, qy: my + dx * 0.18 }
    }
    const point = (t: number, cx: number, cy: number, c: { nx: number; ny: number; qx: number; qy: number }) => {
      const a = (1 - t) * (1 - t), b = 2 * (1 - t) * t, d = t * t
      return [a * cx + b * c.qx + d * c.nx, a * cy + b * c.qy + d * c.ny]
    }

    const draw = (now: number) => {
      frame = requestAnimationFrame(draw)
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      const time = now / 1000
      const { phase: ph, level: lvl, nodes: ns } = latest.current
      const motion = phaseMotion(ph, lvl, time)
      energy += (motion.energy - energy) * Math.min(1, dt * 6)
      angle += dt * (reduceMotion ? 0.02 : motion.spin)

      const cx = CENTER.x * width, cy = CENTER.y * height
      const R = Math.min(width, height) * 0.27
      const scale = R * (1 + energy * 0.16 + (reduceMotion ? 0 : Math.sin(time * 1.3) * 0.015))

      // Background and stars.
      ctx.globalCompositeOperation = 'source-over'
      ctx.globalAlpha = 1
      ctx.fillStyle = '#04050c'
      ctx.fillRect(0, 0, width, height)
      const haze = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(width, height) * 0.7)
      haze.addColorStop(0, 'rgba(76, 29, 149, 0.28)')
      haze.addColorStop(0.5, 'rgba(15, 23, 42, 0.18)')
      haze.addColorStop(1, 'rgba(0, 0, 0, 0)')
      ctx.fillStyle = haze
      ctx.fillRect(0, 0, width, height)
      ctx.fillStyle = '#c7d2fe'
      for (const s of stars) {
        ctx.globalAlpha = 0.15 + 0.25 * (0.5 + 0.5 * Math.sin(time * 0.8 + s.tw))
        ctx.fillRect(s.x * width, s.y * height, s.r * dpr, s.r * dpr)
      }

      ctx.globalCompositeOperation = 'lighter'

      // Wires to the module nodes.
      ns.forEach((node, i) => {
        const [r, g, b] = rgb(node.color)
        const c = curve(node, cx, cy)
        const flash = node.flashAt ? Math.max(0, 1 - (Date.now() - node.flashAt) / 2500) : 0
        const lit = Math.max(node.active ? 1 : 0, flash)
        ctx.globalAlpha = 1
        ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${0.16 + lit * 0.4})`
        ctx.lineWidth = (lit ? 1.4 : 1) * dpr
        ctx.setLineDash(lit ? [] : [2 * dpr, 5 * dpr])
        ctx.beginPath()
        ctx.moveTo(cx, cy)
        ctx.quadraticCurveTo(c.qx, c.qy, c.nx, c.ny)
        ctx.stroke()
        ctx.setLineDash([])

        if (reduceMotion) return
        nextSpawn[i] ??= now + Math.random() * 3000
        if (now >= nextSpawn[i]) {
          packets.push({ node: i, t: 0, speed: 0.45 + Math.random() * 0.4 + lit * 0.4 })
          nextSpawn[i] = now + (lit ? 90 + Math.random() * 160 : 1800 + Math.random() * 3500)
        }
      })

      // Packets travelling along the wires.
      for (let k = packets.length - 1; k >= 0; k--) {
        const p = packets[k]
        const node = ns[p.node]
        p.t += dt * p.speed
        if (!node || p.t >= 1) { packets.splice(k, 1); continue }
        const t = node.flow === 'in' ? 1 - p.t : p.t
        const [x, y] = point(t, cx, cy, curve(node, cx, cy))
        const [r, g, b] = rgb(node.color)
        ctx.globalAlpha = 0.25
        ctx.fillStyle = `rgb(${r}, ${g}, ${b})`
        ctx.beginPath(); ctx.arc(x, y, 5 * dpr, 0, Math.PI * 2); ctx.fill()
        ctx.globalAlpha = 0.95
        ctx.beginPath(); ctx.arc(x, y, 1.8 * dpr, 0, Math.PI * 2); ctx.fill()
      }

      // Orbit of dots around the core.
      const orbitCount = 96
      for (let i = 0; i < orbitCount; i++) {
        const a = (i / orbitCount) * Math.PI * 2 + angle * 0.6
        const ox = Math.cos(a) * R * 1.75
        const oy = Math.sin(a) * R * 0.42
        const front = Math.sin(a) > 0
        ctx.globalAlpha = front ? 0.55 : 0.18
        ctx.fillStyle = '#4ade80'
        ctx.fillRect(cx + ox, cy + oy + R * 0.25, 1.6 * dpr, 1.6 * dpr)
      }

      // Project the particle cloud.
      const cosA = Math.cos(angle), sinA = Math.sin(angle)
      const tilt = 0.38, cosT = Math.cos(tilt), sinT = Math.sin(tilt)
      const jitter = reduceMotion ? 0 : energy * 0.05
      const n = Math.min(particles.length, projected.length / 3)
      for (let i = 0; i < n; i++) {
        const p = particles[i]
        const wobble = 1 + jitter * Math.sin(time * 4 + p.twinkle)
        const x1 = (p.x * cosA + p.z * sinA) * wobble
        const z1 = (-p.x * sinA + p.z * cosA) * wobble
        const y1 = p.y * wobble
        const y2 = y1 * cosT - z1 * sinT
        const z2 = y1 * sinT + z1 * cosT
        const f = 2.4 / (2.4 + z2)
        projected[i * 3] = cx + x1 * scale * f
        projected[i * 3 + 1] = cy + y2 * scale * f
        projected[i * 3 + 2] = f
      }

      // Faint synapses between neighbours.
      ctx.lineWidth = 0.6 * dpr
      let currentGroup = -1
      for (const [a, b] of links) {
        const g = particles[a].group
        if (g !== currentGroup) {
          currentGroup = g
          ctx.strokeStyle = `hsl(${HUES[g]}, 90%, 62%)`
        }
        ctx.globalAlpha = 0.1 + energy * 0.16
        ctx.beginPath()
        ctx.moveTo(projected[a * 3], projected[a * 3 + 1])
        ctx.lineTo(projected[b * 3], projected[b * 3 + 1])
        ctx.stroke()
      }

      // Nerve strands radiating out of the core.
      currentGroup = -1
      ctx.lineWidth = 0.7 * dpr
      for (let i = 0; i < n; i++) {
        const p = particles[i]
        if (!p.strand) continue
        if (p.group !== currentGroup) {
          currentGroup = p.group
          ctx.strokeStyle = `hsl(${HUES[p.group]}, 95%, 65%)`
        }
        const px = projected[i * 3], py = projected[i * 3 + 1]
        ctx.globalAlpha = (0.12 + energy * 0.3) * projected[i * 3 + 2]
        ctx.beginPath()
        ctx.moveTo(cx + (px - cx) * 0.18, cy + (py - cy) * 0.18)
        ctx.lineTo(px, py)
        ctx.stroke()
      }

      currentGroup = -1
      for (let i = 0; i < n; i++) {
        const p = particles[i]
        if (p.group !== currentGroup) {
          currentGroup = p.group
          ctx.fillStyle = `hsl(${HUES[p.group]}, 95%, 66%)`
        }
        const f = projected[i * 3 + 2]
        const depth = Math.max(0, Math.min(1, (f - 0.6) / 0.9))
        ctx.globalAlpha = Math.min(1, (0.3 + 0.7 * depth) * (0.6 + 0.6 * energy) * (0.75 + 0.25 * Math.sin(time * 2 + p.twinkle)))
        const sz = p.size * f * dpr
        ctx.fillRect(projected[i * 3] - sz / 2, projected[i * 3 + 1] - sz / 2, sz, sz)
      }

      // The bright heart of the core.
      const glowR = R * (0.3 + energy * 0.45)
      const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, glowR)
      glow.addColorStop(0, 'rgba(255, 255, 255, 0.95)')
      glow.addColorStop(0.18, 'rgba(224, 242, 254, 0.7)')
      glow.addColorStop(0.45, 'rgba(56, 189, 248, 0.25)')
      glow.addColorStop(1, 'rgba(56, 189, 248, 0)')
      ctx.globalAlpha = 0.5 + energy * 0.5
      ctx.fillStyle = glow
      ctx.beginPath(); ctx.arc(cx, cy, glowR, 0, Math.PI * 2); ctx.fill()

      // While listening, a ring follows the voice.
      if (ph === 'listening' || ph === 'hearing') {
        const ring = R * (0.55 + Math.min(1, lvl * 10) * 0.35)
        ctx.globalAlpha = 0.3
        ctx.strokeStyle = '#67e8f9'
        ctx.lineWidth = 1.2 * dpr
        ctx.beginPath(); ctx.arc(cx, cy, ring, 0, Math.PI * 2); ctx.stroke()
      }
    }
    frame = requestAnimationFrame(draw)
    return () => { cancelAnimationFrame(frame); observer.disconnect() }
  }, [])

  return (
    <div className={`absolute inset-0 ${className ?? ''}`}>
      <canvas ref={canvasRef} className="absolute inset-0 size-full" aria-hidden="true" />
      {nodes.map(node => (
        <div
          key={node.id}
          className="absolute -translate-x-1/2 -translate-y-1/2 pointer-events-none"
          style={{ left: `${node.x * 100}%`, top: `${node.y * 100}%` }}
        >
          <div
            key={node.flashAt ?? 0}
            className={`hud-chip rounded-[3px] border bg-black/70 px-2 py-1 font-mono leading-tight backdrop-blur-sm transition-shadow duration-300 ${node.flashAt ? 'hud-flash' : ''}`}
            style={{
              borderColor: node.color,
              color: node.color,
              boxShadow: node.active ? `0 0 14px ${node.color}88, inset 0 0 6px ${node.color}44` : `0 0 4px ${node.color}33`,
            }}
          >
            <div className="text-[10px] font-semibold uppercase tracking-[0.14em] whitespace-nowrap">{node.label}</div>
            <div className="text-[10px] text-white/70 whitespace-nowrap max-w-[11rem] truncate">{node.detail}</div>
          </div>
        </div>
      ))}
    </div>
  )
}

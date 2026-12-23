"use client"

import { memo, useEffect, useRef } from "react"

/** A small procedural brand mark. Its fixed canvas never affects composer
 * measurements. Pause when offscreen, in the background or motion is reduced. */
export const SiraWave = memo(function SiraWave({ coding = false }: { coding?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const ctx = canvas.getContext("2d")
    if (!ctx) return
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)")
    const ratio = 2
    canvas.width = 480 * ratio
    canvas.height = 116 * ratio
    ctx.scale(ratio, ratio)
    const colors = ctx.createLinearGradient(0, 0, 480, 0)
    colors.addColorStop(0, "rgba(88,164,255,0)")
    colors.addColorStop(0.18, "rgba(53,148,255,.72)")
    colors.addColorStop(0.36, "#155aff")
    colors.addColorStop(0.56, coding ? "#5941ff" : "#1a75ff")
    colors.addColorStop(0.76, "#14adff")
    colors.addColorStop(1, "rgba(52,129,255,0)")
    ctx.fillStyle = colors
    let frame = 0
    let visible = true
    let last = -100
    function paint(time: number) {
      if (!ctx) return
      ctx.clearRect(0, 0, 480, 116)
      const phase = Math.sin(time / 3800) * 0.65
      for (let lane = 0; lane < 21; lane++) {
        const z = lane / 20
        const depth = Math.cos(z * Math.PI)
        ctx.globalAlpha = 0.93 - z * 0.25
        ctx.beginPath()
        for (let i = 0; i <= 118; i++) {
          const x = i / 118
          const envelope = Math.sin(Math.PI * x) ** .7
          const twist = (x - .407) * 8.78 + phase * .56
          const lift = Math.cos(twist) * (53 - 7 * x) * envelope * Math.min(1, x * 5.5)
          const y = 58 - depth * lift + 8 * Math.sin(x * 14 + phase + z * 3.7)
          const r = .75 + .28 * envelope + .12 * depth
          const px = x * 480 + Math.sin(z * Math.PI) * 17 + (z - .5) * 13
          ctx.moveTo(px + r, y)
          ctx.arc(px, y, r, 0, Math.PI * 2)
        }
        ctx.fill()
      }
    }
    function animate(time: number) {
      if (time - last > 50) {
        last = time
        paint(time)
      }
      frame = requestAnimationFrame(animate)
    }
    function sync() {
      cancelAnimationFrame(frame)
      if (!visible || document.hidden) return
      paint(0)
      if (!motion.matches) frame = requestAnimationFrame(animate)
    }
    const observer = typeof IntersectionObserver === "function"
      ? new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; sync() })
      : null
    observer?.observe(canvas)
    motion.addEventListener("change", sync)
    document.addEventListener("visibilitychange", sync)
    sync()
    return () => {
      cancelAnimationFrame(frame)
      observer?.disconnect()
      motion.removeEventListener("change", sync)
      document.removeEventListener("visibilitychange", sync)
    }
  }, [coding])

  return <canvas ref={ref} className="sira-wave" width={480} height={116} aria-hidden="true" />
})

"use client"

import * as React from "react"

type Bounds = { left: number; top: number; width: number; height: number; hostHeight: number }

/** Find markers and reviewed click targets share the actual pixel surface.
 * A stale or rescaled framebuffer must never be treated as the viewport. */
export function useBrowserCanvas(
  viewport: React.RefObject<HTMLDivElement | null>,
  surface?: { width: number; height: number },
) {
  const [boundsOnHost, setBounds] = React.useState<Bounds | null>(null)
  React.useLayoutEffect(() => {
    const host = viewport.current
    if (!host || !surface) { setBounds(null); return }
    let canvas: HTMLCanvasElement | null = null
    const measure = () => {
      const next = host.querySelector<HTMLCanvasElement>("[data-novnc-chrome=hidden] canvas")
      if (canvas !== next) {
        if (canvas) size.unobserve(canvas)
        if (next) size.observe(next)
        canvas = next
      }
      if (!canvas || canvas.width !== surface.width || canvas.height !== surface.height) { setBounds(null); return }
      const bounds = host.getBoundingClientRect()
      const rect = canvas.getBoundingClientRect()
      if (!rect.width || !rect.height) { setBounds(null); return }
      setBounds({ left: rect.left - bounds.left, top: rect.top - bounds.top, width: rect.width, height: rect.height, hostHeight: bounds.height })
    }
    const size = new ResizeObserver(measure)
    size.observe(host)
    // RFB can install or replace its canvas after the request arrives.
    const frames = new MutationObserver(measure)
    frames.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ["width", "height"] })
    measure()
    return () => { size.disconnect(); frames.disconnect() }
  }, [surface, viewport])
  return boundsOnHost
}

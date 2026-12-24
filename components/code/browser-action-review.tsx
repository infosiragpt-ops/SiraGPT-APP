"use client"

import * as React from "react"
import { useBrowserCanvas } from "./use-browser-canvas"
import type { BrowserPoint } from "@/lib/chat-work-status"
import type { ComputerBrowserState } from "@/lib/computer-navigate-client"

export type BrowserReview = {
  point?: BrowserPoint
  site?: string
  panel: React.ReactNode
}

function hasMatchingSurface(review: BrowserReview, state: ComputerBrowserState | null) {
  const { point, site } = review
  if (!point || !site || !state || state.presentation !== "embedded" || state.activeTabId !== point.tabId ||
      point.width !== state.viewport?.width || point.height !== state.viewport?.height) return false
  const current = state.tabs.find(tab => tab.id === state.activeTabId)
  try { return !!current && new URL(current.url).origin === site } catch { return false }
}

/** A review must not resize the viewport under the target. Position the pin
 * against the actual noVNC canvas, including letterboxing and display zoom.
 * Never infer permission or send input from this decoration. */
export function BrowserActionReview({ review, state, viewport }: {
  review: BrowserReview
  state: ComputerBrowserState | null
  viewport: React.RefObject<HTMLDivElement | null>
}) {
  const point = hasMatchingSurface(review, state) ? review.point : undefined
  const canvas = useBrowserCanvas(viewport, point)
  const pin = point && canvas ? {
    left: canvas.left + canvas.width * (point.x + 0.5) / point.width,
    top: canvas.top + canvas.height * (point.y + 0.5) / point.height,
  } : null
  return <>
    {point && pin ? (
      <span data-testid="browser-click-target" aria-hidden="true" style={{ left: pin.left, top: pin.top }}
        className="sira-browser-click-target" />
    ) : null}
    <div data-testid="browser-action-review"
      className="sira-browser-review" data-position={pin && canvas && pin.top > canvas.hostHeight / 2 ? "above" : "below"}>
      {review.panel}
    </div>
  </>
}

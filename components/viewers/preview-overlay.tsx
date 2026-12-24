"use client"

import * as Dialog from "@radix-ui/react-dialog"
import { useEffect, useRef, type ReactElement } from "react"

// The document header is also the accessible title of the compact dialog.
// A single layer owns scroll, focus and Escape. Nested menus get Escape first.
export const PreviewTitle = Dialog.Title
export const previewMenuLayer = { zIndex: 10070 }

export function PreviewOverlay({ children, onClose }: { children: ReactElement; onClose: () => void }) {
  const opener = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const previous = document.body.style.overflow
    document.body.style.overflow = "hidden"
    return () => { document.body.style.overflow = previous }
  }, [])
  if (typeof document === "undefined") return null
  return (
    <Dialog.Root open onOpenChange={next => { if (!next) onClose() }}>
      <Dialog.Portal container={document.body}>
        <Dialog.Overlay className="fixed inset-0 bg-black/80" style={{ zIndex: 10040 }} />
        <Dialog.Content asChild aria-describedby={undefined} style={{ zIndex: 10050 }}
          onOpenAutoFocus={() => {
            const current = document.activeElement
            if (current instanceof HTMLElement) opener.current = current
          }}
          onCloseAutoFocus={event => {
            event.preventDefault()
            // A second dialog (Edit a copy) may have already taken focus.
            if (opener.current?.isConnected && document.activeElement === document.body) {
              opener.current.focus({ preventScroll: true })
            }
          }}>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

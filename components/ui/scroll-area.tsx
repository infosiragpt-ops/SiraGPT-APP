"use client"

import * as React from "react"
import * as ScrollAreaPrimitive from "@radix-ui/react-scroll-area"

import { cn } from "@/lib/utils"

/**
 * Radix's Viewport carries a <style> tag, and React writes that tag again each
 * time the Viewport renders. A written <style> makes the browser restyle the
 * WHOLE page: in Safari, a chat with formulas froze for seconds on every key
 * typed in the composer. So the Viewport renders once, and the children reach
 * the page through a context instead of through the Viewport's props.
 */
const ScrollAreaChildren = React.createContext<React.ReactNode>(null)
const ScrollAreaContent = () => <>{React.useContext(ScrollAreaChildren)}</>
const scrollAreaContent = <ScrollAreaContent />
const StableViewport = React.memo(ScrollAreaPrimitive.Viewport)

const ScrollArea = React.forwardRef<
  React.ElementRef<typeof ScrollAreaPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof ScrollAreaPrimitive.Root> & {
    viewportRef?: React.Ref<React.ElementRef<typeof ScrollAreaPrimitive.Viewport>>
  }
>(({ className, children, viewportRef, ...props }, ref) => (
  <ScrollAreaPrimitive.Root ref={ref} className={cn("relative w-full overflow-hidden", className)} {...props}>
    <ScrollAreaChildren.Provider value={children}>
      <StableViewport ref={viewportRef} className="h-full w-full rounded-[inherit]">{scrollAreaContent}</StableViewport>
    </ScrollAreaChildren.Provider>
    <ScrollBar />
    <ScrollAreaPrimitive.Corner />
  </ScrollAreaPrimitive.Root>
))
ScrollArea.displayName = ScrollAreaPrimitive.Root.displayName

const ScrollBar = React.forwardRef<
  React.ElementRef<typeof ScrollAreaPrimitive.ScrollAreaScrollbar>,
  React.ComponentPropsWithoutRef<typeof ScrollAreaPrimitive.ScrollAreaScrollbar>
>(({ className, orientation = "vertical", ...props }, ref) => (
  <ScrollAreaPrimitive.ScrollAreaScrollbar
    ref={ref}
    orientation={orientation}
    className={cn(
      "absolute z-[1] flex touch-none select-none transition-colors",
      orientation === "vertical" && "right-0 top-0 h-full w-2.5 border-l border-l-transparent p-[1px]",
      orientation === "horizontal" && "bottom-0 left-0 h-2.5 w-full flex-col border-t border-t-transparent p-[1px]",
      className,
    )}
    {...props}
  >
    <ScrollAreaPrimitive.ScrollAreaThumb className="relative flex-1 rounded-full bg-border" />
  </ScrollAreaPrimitive.ScrollAreaScrollbar>
))
ScrollBar.displayName = ScrollAreaPrimitive.ScrollAreaScrollbar.displayName

export { ScrollArea, ScrollBar }

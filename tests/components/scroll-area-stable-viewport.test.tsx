import * as React from "react"
import { act, render, screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

// The real Viewport, with a counter of its renders: React 19 (the one inside
// Next) writes its <style> tag again on each of them, and the browser then
// restyles the whole page. In Safari a chat with formulas froze for seconds
// on every key typed in the composer.
const viewport = vi.hoisted(() => ({ renders: 0 }))
vi.mock("@radix-ui/react-scroll-area", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@radix-ui/react-scroll-area")>()
  const Viewport = React.forwardRef<HTMLDivElement, React.ComponentProps<typeof actual.Viewport>>((props, ref) => {
    viewport.renders += 1
    return <actual.Viewport {...props} ref={ref} />
  })
  Viewport.displayName = "ScrollAreaViewport"
  return { ...actual, Viewport }
})

import { ScrollArea } from "@/components/ui/scroll-area"

beforeEach(() => { viewport.renders = 0 })

describe("ScrollArea", () => {
  it("does not render its viewport again when its parent renders with other children", () => {
    const { rerender } = render(<ScrollArea><p>uno</p></ScrollArea>)
    const mounted = viewport.renders
    expect(mounted).toBeGreaterThan(0)

    for (const text of ["dos", "tres", "cuatro"]) {
      rerender(<ScrollArea><p>{text}</p></ScrollArea>)
      expect(screen.getByText(text)).toBeInTheDocument()
    }

    expect(screen.queryByText("uno")).toBeNull()
    expect(viewport.renders).toBe(mounted)
  })

  it("keeps the state, the context and the refs of what it holds", () => {
    const Theme = React.createContext("claro")
    const viewportRef = React.createRef<HTMLDivElement>()
    let addOne: () => void = () => {}
    function Counter() {
      const [count, setCount] = React.useState(0)
      addOne = () => setCount((value) => value + 1)
      return <span>{`${React.useContext(Theme)} ${count}`}</span>
    }
    const tree = (theme: string) => (
      <Theme.Provider value={theme}>
        <ScrollArea viewportRef={viewportRef}><Counter /></ScrollArea>
      </Theme.Provider>
    )

    const { rerender } = render(tree("claro"))
    act(() => addOne())
    expect(screen.getByText("claro 1")).toBeInTheDocument()

    rerender(tree("oscuro"))
    const counter = screen.getByText("oscuro 1")
    expect(viewportRef.current).toHaveAttribute("data-radix-scroll-area-viewport")
    expect(viewportRef.current).toContainElement(counter)
  })
})

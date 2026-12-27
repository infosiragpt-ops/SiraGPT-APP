import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import * as React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const stage = vi.hoisted(() => ({ opened: [] as any[], fails: false }))
vi.mock("@/lib/chat/model-3d-stage", () => ({
  openStage: vi.fn(async (host: HTMLElement, file: ArrayBuffer, options: any) => {
    if (stage.fails) throw new Error("no WebGL here")
    const one = {
      host, file, options, size: [20, 10, 2.34], turn: vi.fn(), rest: vi.fn(), picture: () => "data:image/png;base64,AAAA", forIphone: async () => new ArrayBuffer(4), close: vi.fn(),
    }
    stage.opened.push(one)
    return one
  }),
}))
const api = vi.hoisted(() => ({ downloadModel3d: vi.fn(async () => new Blob(["v 0 0 0"])) }))
vi.mock("@/lib/api", async (original) => {
  const real = await original<typeof import("@/lib/api")>()
  return { ...real, apiClient: Object.assign(Object.create(Object.getPrototypeOf(real.apiClient)), real.apiClient, api) }
})
const saved = vi.hoisted(() => ({ files: [] as any[] }))
vi.mock("@/lib/download-utils", async (original) => ({ ...await original<object>(), downloadFile: (blob: Blob, name: string) => { saved.files.push(name) } }))

import { Model3dDisplay } from "@/components/chat/model-3d-view"
import { androidRoom, modelsOf, sizeInWords } from "@/lib/chat/models-3d"

const FILE = { type: "model3d", fileId: "m1", url: "/uploads/images/zorro.glb", name: "zorro.glb", title: "Zorro", posterUrl: "/uploads/images/zorro.png", made: { make: "solid" } }

/** What the page sees of each stage. */
let watching: { callback: IntersectionObserverCallback }[]
const show = (inView: boolean) => act(async () => { for (const { callback } of watching) callback([{ isIntersecting: inView } as IntersectionObserverEntry], {} as IntersectionObserver) })

beforeEach(() => {
  Object.assign(stage, { opened: [], fails: false })
  saved.files.length = 0
  watching = []
  localStorage.clear()
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: IntersectionObserverCallback) { watching.push({ callback }) }
    observe() {} disconnect() {} unobserve() {}
  })
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal("fetch", vi.fn(async () => new Response(new ArrayBuffer(8))))
})
afterEach(() => vi.unstubAllGlobals())

describe("a 3D model in an answer", () => {
  it("is read from the files of the answer, and nothing else is", () => {
    expect(modelsOf([FILE, { type: "document", name: "zorro.stl", url: "/x.stl" }, { type: "model3d", title: "sin archivo" }])).toEqual([
      expect.objectContaining({ fileId: "m1", name: "zorro.glb", title: "Zorro", url: expect.stringMatching(/\/uploads\/images\/zorro\.glb$/), posterUrl: expect.stringMatching(/zorro\.png$/) }),
    ])
    for (const none of [null, "[]", {}, [null]]) expect(modelsOf(none)).toEqual([])
  })

  it("says how large it is as people measure", () => {
    expect(sizeInWords([20, 10, 2.34])).toBe("20 × 10 × 2,3 cm")
    expect(sizeInWords([150, 40, 40])).toBe("1,50 × 0,40 × 0,40 m")
    expect(sizeInWords([5, 5, 0.4])).toBe("5 × 5 × 0,4 cm")
  })

  it("Android gets the address of the model and a way back", () => {
    const link = androidRoom("https://sitio.example/uploads/a b.glb", "Mi zorro & yo", "https://sitio.example/agentes")
    expect(link).toMatch(/^intent:\/\/arvr\.google\.com\/scene-viewer\/1\.0\?file=https%3A%2F%2Fsitio\.example%2Fuploads%2Fa%20b\.glb&/)
    expect(link).toContain("title=Mi%20zorro%20%26%20yo#Intent;")
    expect(link).toContain("S.browser_fallback_url=https%3A%2F%2Fsitio.example%2Fagentes;end;")
  })

  it("loads when it is near, and gives back the screen when it is far", async () => {
    render(<Model3dDisplay models={modelsOf([FILE])} />)
    expect(screen.getByRole("status")).toHaveTextContent("Cargando el modelo 3D…")
    expect(fetch).not.toHaveBeenCalled()
    await show(true)
    await screen.findByText(/20 × 10 × 2,3 cm/)
    expect(stage.opened).toHaveLength(1)
    expect(screen.queryByRole("status")).toBeNull()
    expect(screen.getByText("Arrástralo para girarlo")).toBeInTheDocument()

    await show(false)
    expect(stage.opened[0].close).toHaveBeenCalledOnce()
    // As it was left, until it comes back.
    expect(document.querySelector("img")).toHaveAttribute("src", "data:image/png;base64,AAAA")
    await show(true)
    await waitFor(() => expect(stage.opened).toHaveLength(2))
  })

  it("turns with the arrows, and the hint is not said twice", async () => {
    const { unmount } = render(<Model3dDisplay models={modelsOf([FILE])} />)
    await show(true)
    await screen.findByText("Arrástralo para girarlo")
    const viewer = screen.getByRole("group", { name: /^Zorro\. Gíralo/ })
    expect(viewer).toHaveAttribute("tabindex", "0")
    fireEvent.keyDown(viewer, { key: "ArrowRight" })
    fireEvent.keyDown(viewer, { key: "ArrowUp" })
    expect(stage.opened[0].turn.mock.calls).toEqual([[0.26, 0], [0, 0.26]])
    act(() => stage.opened[0].options.onTaken())
    expect(screen.queryByText("Arrástralo para girarlo")).toBeNull()
    unmount()
    render(<Model3dDisplay models={modelsOf([FILE])} />)
    await show(true)
    await waitFor(() => expect(stage.opened).toHaveLength(2))
    expect(screen.queryByText("Arrástralo para girarlo")).toBeNull()
  })

  it("is seen large while the one in the chat rests", async () => {
    render(<Model3dDisplay models={modelsOf([FILE])} />)
    await show(true)
    await screen.findByText(/20 × 10/)
    await userEvent.click(screen.getByRole("button", { name: "Ampliar: Zorro" }))
    const dialog = await screen.findByRole("dialog", { name: "Zorro" })
    expect(dialog).toHaveTextContent("20 × 10 × 2,3 cm")
    await show(true)
    await waitFor(() => expect(stage.opened).toHaveLength(2))
    expect(stage.opened[1].options.large).toBe(true)
    expect(stage.opened[0].rest).toHaveBeenLastCalledWith(true)
    // Neither draws while its window closes, and the one in the chat goes on once it is gone.
    const order: string[] = []
    stage.opened[0].rest.mockImplementation((resting: boolean) => order.push(`chat ${resting}`))
    stage.opened[1].rest.mockImplementation((resting: boolean) => order.push(`large ${resting}`))
    stage.opened[1].close.mockImplementation(() => order.push("large gone"))
    await userEvent.click(screen.getByRole("button", { name: "Cerrar" }))
    await waitFor(() => expect(stage.opened[0].rest).toHaveBeenLastCalledWith(false))
    expect(order.indexOf("large gone")).toBeGreaterThanOrEqual(0)
    expect(order.indexOf("chat false")).toBeGreaterThan(order.indexOf("large gone"))
    expect(order).not.toContain("large false")
  })

  it("is downloaded for a printer or an editor, with its name", async () => {
    render(<Model3dDisplay models={modelsOf([FILE])} />)
    await userEvent.click(screen.getByRole("button", { name: "Descargar: Zorro" }))
    await userEvent.click(await screen.findByRole("menuitem", { name: /STL/ }))
    await waitFor(() => expect(saved.files).toEqual(["zorro.stl"]))
    expect(api.downloadModel3d).toHaveBeenCalledWith("m1", "stl")
  })

  it("where it cannot be shown it is still downloaded, and it can be tried again", async () => {
    const quiet = vi.spyOn(console, "warn").mockImplementation(() => {})
    stage.fails = true
    render(<Model3dDisplay models={modelsOf([FILE])} />)
    await show(true)
    expect(await screen.findByRole("alert")).toHaveTextContent("No se pudo mostrar el modelo aquí. Puedes descargarlo.")
    expect(screen.getByRole("button", { name: "Descargar: Zorro" })).toBeEnabled()
    stage.fails = false
    await userEvent.click(screen.getByRole("button", { name: "Reintentar" }))
    await screen.findByText(/20 × 10/)
    expect(screen.queryByRole("alert")).toBeNull()
    quiet.mockRestore()
  })
})

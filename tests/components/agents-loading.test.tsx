import type { PropsWithChildren } from "react"
import { act, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { AppWrapper } from "@/components/app-wrapper"
import { AgentsHomeSurface } from "@/components/agents-home-surface"

const state = vi.hoisted(() => ({
  pathname: "/agentes",
  auth: { isLoading: true, user: null as { id: string } | null },
  router: { push: vi.fn(), replace: vi.fn() },
  loaded: vi.fn(),
  mounted: vi.fn(),
  pass: ({ children }: PropsWithChildren) => children,
}))

vi.mock("next/navigation", () => ({ usePathname: () => state.pathname, useRouter: () => state.router }))
vi.mock("@/lib/auth-context-integrated", () => ({ useAuth: () => state.auth }))
vi.mock("@/components/chat-interface-enhanced", () => {
  state.loaded()
  return { default: () => { state.mounted(state.auth.user?.id); return <main>Mensajes de prueba</main> } }
})

// Keep the route rules, AppShell, AuthGuard and dynamic import. Avoid
// mounting unrelated lists and controls that do their own data loading.
vi.mock("@/components/app-sidebar", () => ({ AppSidebar: () => null }))
vi.mock("@/components/error-boundary", () => ({ ErrorBoundary: state.pass }))
vi.mock("@/components/ui/sidebar", () => ({
  SidebarProvider: state.pass, SidebarInset: state.pass, useSidebar: () => ({ open: true }),
}))
vi.mock("@/components/navigation-transition-context", () => ({ NavigationTransitionProvider: state.pass }))
vi.mock("@/components/route-transition-shell", () => ({ RouteTransitionShell: state.pass }))
vi.mock("@/lib/artifact-panel-context", () => ({ ArtifactPanelProvider: state.pass }))
vi.mock("@/hooks/use-visual-viewport-css-vars", () => ({ useVisualViewportCssVars: vi.fn() }))

afterEach(() => {
  localStorage.clear()
  vi.unstubAllGlobals()
})

it("warms only the agents code during session verification and mounts content only for the confirmed user", async () => {
  const network = vi.fn()
  vi.stubGlobal("fetch", network)
  localStorage.clear()
  const tree = () => <AppWrapper><AgentsHomeSurface /></AppWrapper>
  const page = render(tree())
  await act(async () => { await vi.dynamicImportSettled() })
  expect(state.loaded).not.toHaveBeenCalled()
  localStorage.setItem("auth-token", "test-session")
  state.pathname = "/projects"
  page.rerender(tree())
  await act(async () => { await vi.dynamicImportSettled() })
  expect(state.loaded).not.toHaveBeenCalled()
  state.pathname = "/agentes/ejemplo"
  page.rerender(tree())
  await act(async () => { await vi.dynamicImportSettled() })
  expect(state.loaded).toHaveBeenCalledTimes(1)
  expect(state.mounted).not.toHaveBeenCalled()
  expect(screen.queryByTestId("agents-home")).toBeNull()
  expect(network).not.toHaveBeenCalled()

  state.auth = { isLoading: false, user: null }
  page.rerender(tree())
  expect(state.router.push).toHaveBeenCalledWith("/auth/login")
  expect(state.mounted).not.toHaveBeenCalled()
  state.pathname = "/agentes"
  state.auth = { isLoading: false, user: { id: "owner" } }
  page.rerender(tree())
  expect(await screen.findByText("Mensajes de prueba")).toBeVisible()
  expect(state.loaded).toHaveBeenCalledTimes(1)
  expect(state.mounted.mock.calls.every(([id]) => id === "owner")).toBe(true)
  state.auth = { isLoading: true, user: null }
  page.rerender(tree())
  expect(screen.queryByText("Mensajes de prueba")).toBeNull()
  expect(network).not.toHaveBeenCalled()
})

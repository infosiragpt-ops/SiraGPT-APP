import { render, screen } from "@testing-library/react"
import { expect, it } from "vitest"
import SpotifyResults from "@/components/spotify-results"

it("shows every kind of thing that was found, and nothing about the others", () => {
  render(<SpotifyResults data={{ tracks: [{ name: "Monotonía" }], artists: [], playlists: [{ name: "Para llorar" }] }} />)
  expect(screen.getByText("Monotonía")).toBeTruthy()
  expect(screen.getByText("Para llorar")).toBeTruthy()
  expect(screen.queryByText("No artists found")).toBeNull()
})

import { expect, it } from "vitest"
import { matchingPaths } from "@/lib/agentes-coding/quick-open"

it("returns original file identities, named matches first, in numeric order", () => {
  const files = ["index.ts", "src/index.tsx", "a/index.ts", "src/10/index.ts", "src/2/index.ts",
    "a/myIndex.ts", "src/2/index.ts", "docs/Análisis.TS"].map(path => ({ path }))
  expect(matchingPaths(files, "index.ts").paths).toEqual([
    "index.ts", "a/index.ts", "src/2/index.ts", "src/10/index.ts", "src/index.tsx", "a/myIndex.ts",
  ])
  expect(matchingPaths(files, "  INDEX   src ", 2)).toEqual({
    count: 3, paths: ["src/2/index.ts", "src/10/index.ts"],
  })
  expect(matchingPaths(files, "ana\u0301lisis").paths).toEqual(["docs/Análisis.TS"])
})

it("uses a literal filter over known names and never invents a path", () => {
  const files = [".env", "src/.env.production", "/fuera", "src/../fuera", ".git/config", ".ssh/key",
    "src//dos", "lib/a\n.ts", "docs/guide.md", "src/a.ts"].map(path => ({ path }))
  expect(matchingPaths(files, "")).toEqual({ count: 2, paths: ["docs/guide.md", "src/a.ts"] })
  for (const query of ["*", ".*", "src/../fuera", "otro.ts", "\\", "env"]) {
    expect(matchingPaths(files, query).paths).toEqual([])
  }
})

it("doesn't map unsupported paths to other files in either view", async () => {
  const { buildFileTree } = await import("@/lib/agentes-coding/file-tree")
  const files = ["dato.ts", "dato.ts", "dato.ts ", " invisible", "x\\.ts", "./otro", "puente//otro",
    "C:/datos", "ruta/\u202earchivo.ts", "a/.sira-editor-2", "cert.key", "id_rsa.pub", "test/.SSH/a",
    ".env.example", "guía.md", "gui\u0301a.md"].map(path => ({ path }))
  const expected = [".env.example", "dato.ts", "guía.md", "gui\u0301a.md"].sort()
  expect(matchingPaths(files, "").paths.sort()).toEqual(expected)
  expect(buildFileTree(files).map(file => file.path).sort()).toEqual(expected)
})

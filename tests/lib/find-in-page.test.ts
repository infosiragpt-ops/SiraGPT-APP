import { expect, it } from "vitest"
import { indexExcerpts, indexPage, MAX_MATCHES } from "@/lib/chat/find-in-page"

function article(html: string) {
  const body = document.createElement("article")
  body.innerHTML = html
  return body
}

it("maps accented, composed and split matches to the original text without changing inline elements", () => {
  const body = article('<p>📍 Energía <strong>so</strong><button>lar</button> y energía solar.</p><p>Energi\u0301a   Solar, año.</p>')
  const before = body.innerHTML
  const button = body.querySelector("button")
  const find = indexPage(body)
  expect(find("  ENERGIA solar ").matches.map(m => m.toString())).toEqual(["Energía solar", "energía solar", "Energi\u0301a   Solar"])
  expect(find("📍 energía").matches[0].toString()).toBe("📍 Energía")
  expect(find("ano").matches).toHaveLength(0)
  expect(body.innerHTML).toBe(before)
  expect(body.querySelector("button")).toBe(button)
})

it("does not match across blocks or line breaks and uses literal non-overlapping text", () => {
  const find = indexPage(article("<h2>Uno</h2><p>dos<br>tres (2 + 3) *****</p><ul><li>A</li><li>B</li></ul>"))
  for (const word of ["", "   ", "unodos", "dostres", "ab", "(.*)"]) expect(find(word).matches).toEqual([])
  expect(find("**").matches).toHaveLength(2)
  expect(find("(2 + 3)").matches).toHaveLength(1)
})

it("limits live ranges and reports whether there are additional results", () => {
  const find = indexPage(article("<p>" + "Yo ".repeat(MAX_MATCHES + 1) + "</p>"))
  expect(find("yo").more).toBe(true)
  expect(find("yo").matches).toHaveLength(MAX_MATCHES)
  expect(find("yo yo").more).toBe(false)
})

it("preserves the last occurrence and original whitespace across inline nodes in a long article", () => {
  const start = "Estudio de fuentes. ".repeat(1750)
  const gap = " \u00a0\t\n  "
  const body = article("<p>" + start + "Datos  solares. Datos <strong>\u00a0\t</strong><em>\n  </em>solaRES.</p>" +
    "<p>DATOS <br> solares</p><p>Datos</p><p>solares</p>")
  const find = indexPage(body)
  const preview = indexExcerpts(body)
  const query = "DATOS \t solares"
  const hits = find(query).matches
  expect(hits.map(hit => hit.toString())).toEqual(["Datos  solares", "Datos" + gap + "solaRES"])
  expect(hits[1].startOffset).toBe(start.length + "Datos  solares. ".length)
  expect(hits[1].endContainer).toBe(body.querySelector("p")!.lastChild)
  expect(hits[1].endOffset).toBe(7)
  body.replaceChildren()
  expect(preview(query).matches.map(row => row.match)).toEqual(["Datos  solares", "Datos" + gap + "solaRES"])
})

it("finds the same ordinal as the live reader without keeping the Markdown nodes for the preview", () => {
  const body = article('<p>📍 Enero: Energía <strong>so</strong><button title="privado">lar</button> y energía solar.</p><p>Energi\u0301a   Solar, año.</p>')
  const preview = indexExcerpts(body)
  const live = indexPage(body)
  for (const word of ["energia  SOLAR", "energía", "ano", "año", "privado", "☁", "📍", ""]) {
    expect(preview(word).matches.map(result => result.match)).toEqual(live(word).matches.map(hit => hit.toString()))
  }
  body.replaceChildren()
  expect(preview("energia solar").matches).toEqual([
    { before: "📍 Enero: ", match: "Energía solar", after: " y energía solar." },
    { before: "📍 Enero: Energía solar y ", match: "energía solar", after: "." },
    { before: "", match: "Energi\u0301a   Solar", after: ", año." },
  ])
})

it("clips context without cutting half an emoji, skipping a paragraph boundary or hiding overflow", () => {
  const body = article("<p>Sur</p><p>" + "📈".repeat(300) + "Luz" + "🌀".repeat(300) + "</p><p>Lago</p><p>" + "Yo ".repeat(MAX_MATCHES + 1) + "</p>")
  const preview = indexExcerpts(body)
  expect(preview("Luz").matches[0]).toMatchObject({ before: expect.stringMatching(/^…(📈)+$/), match: "Luz", after: expect.stringMatching(/^(🌀)+…$/) })
  expect(preview("Sur📈").matches).toEqual([])
  expect(preview("yo").matches).toHaveLength(MAX_MATCHES)
  expect(preview("yo").more).toBe(true)
})

import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  isAcademicResearchPrompt,
  namesItsTopic,
  readArticlesTurn,
  shouldUseDedicatedAcademicSearch,
} from "../lib/academic-search-intent"

describe("academic search intent", () => {
  it("keeps a refusal local even with a named index, and treats a quote as data", () => {
    assert.equal(shouldUseDedicatedAcademicSearch("Resume este artículo de PubMed sin buscar en la web"), false)
    assert.equal(shouldUseDedicatedAcademicSearch("Busca en SciELO la frase «sin buscar en la web»"), true)
    assert.equal(shouldUseDedicatedAcademicSearch("Busca en Web of Science un artículo sobre riego"), true)
  })

  it("routes scientific discovery prompts to the federated academic search", () => {
    assert.equal(isAcademicResearchPrompt("Busca 20 artículos científicos sobre liderazgo educativo"), true)
    assert.equal(isAcademicResearchPrompt("Necesito una revisión sistemática sobre diabetes tipo 2"), true)
    assert.equal(isAcademicResearchPrompt("Encuentra el DOI de este paper en PubMed"), true)
    assert.equal(isAcademicResearchPrompt("Rastrea publicaciones en SciELO, Redalyc y OpenAlex"), true)
  })

  it("does not hijack normal chat or current-news searches", () => {
    assert.equal(isAcademicResearchPrompt("hola, ¿cómo estás?"), false)
    assert.equal(isAcademicResearchPrompt("busca las noticias de hoy en Lima"), false)
    assert.equal(isAcademicResearchPrompt("resume este texto"), false)
    assert.equal(isAcademicResearchPrompt("estudio por las noches"), false)
    assert.equal(isAcademicResearchPrompt("redacta un informe académico profesional"), false)
    assert.equal(isAcademicResearchPrompt("resume este artículo científico"), false)
  })

  it("never captures live-data or news questions, nor everyday 'fuentes/documentos/estudios' (2026-09-18 live misroute)", () => {
    assert.equal(isAcademicResearchPrompt("¿Cuál es el precio del bitcoin hoy y qué ha pasado esta semana? Dame cifras actuales con fuentes."), false)
    assert.equal(isAcademicResearchPrompt("dame las últimas noticias sobre la inflación con fuentes"), false)
    assert.equal(isAcademicResearchPrompt("muestra los documentos de la reunión de ayer"), false)
    assert.equal(isAcademicResearchPrompt("quiero fuentes sobre la inflación en Perú"), false)
    assert.equal(isAcademicResearchPrompt("necesito un estudio de mercado para mi tienda"), false)
    // academic qualifiers or academic nouns still route to the indexes
    assert.equal(isAcademicResearchPrompt("muestra estudios científicos sobre automedicación"), true)
    assert.equal(isAcademicResearchPrompt("necesito referencias bibliográficas sobre liderazgo"), true)
    assert.equal(isAcademicResearchPrompt("busca papers sobre transformers"), true)
    assert.equal(isAcademicResearchPrompt("busca artículos en arxiv sobre el precio del bitcoin hoy"), true, "an explicit index wins over the live-data veto")
  })

  it("searches at once what says its topic, and nothing else", async () => {
    const never = async () => { throw new Error("nobody has to be asked") }
    for (const text of ["busca 10 artículos científicos sobre gestión administrativa", "dame papers sobre transformers",
      "necesito 15 artículos indexados en Scopus sobre liderazgo en docentes, publicados entre 2020 y 2025", "Necesito una revisión sistemática sobre diabetes tipo 2",
      "find 10 recent papers about nursing burnout", "necesito artículos científicos para mi tesis sobre clima laboral"]) {
      assert.deepEqual([isAcademicResearchPrompt(text), await readArticlesTurn(text, { ask: never })], [true, {}], text)
    }
    // Of the chat, of others than those it gave, with something else to make, or with no topic.
    for (const text of ["busca 10 artículos científicos sobre eso", "busca artículos sobre este tema", "necesito 5 artículos más sobre clima laboral", "busca artículos en scielo",
      "dame los artículos en formato APA 7", "dame el DOI del segundo", "redacta el estado del arte con esos artículos", "busca artículos para mi tesis",
      "busca 10 artículos sobre liderazgo y haz una tabla comparativa", "Busca artículos científicos, verifica DOI y crea Word y PDF"]) assert.equal(namesItsTopic(text), false, text)
    // Their own work is not in an index.
    for (const text of ["quiero hacer mi tesis", "necesito ayuda con mi tesis sobre gestión administrativa", "dame ideas de títulos para mi tesis", "quiero que corrijas mi artículo"]) {
      assert.equal(isAcademicResearchPrompt(text), false, text)
    }
  })

  it("the picked model says what is searched, or that the chat answers", async () => {
    const read = (text: string, said: { search: string | null; others?: boolean } | null, command = false) => readArticlesTurn(text, { command, ask: async () => said })
    assert.deepEqual(await read("busca 10 artículos sobre eso", { search: "10 artículos sobre fotosíntesis" }), { topic: "10 artículos sobre fotosíntesis" })
    assert.deepEqual(await read("necesito 5 artículos más", { search: "5 artículos sobre fotosíntesis", others: true }), { topic: "5 artículos sobre fotosíntesis", others: true })
    assert.equal(await read("dame los artículos en formato APA", { search: "" }), null)
    // It did not say: only an order that needs nothing from the chat is searched.
    for (const said of [null, { search: null }]) {
      assert.deepEqual(await read("busca artículos científicos de gestión administrativa", said), {})
      for (const text of ["busca 10 artículos sobre eso", "dame los artículos en formato APA", "necesito un artículo de opinión sobre el aborto"]) assert.equal(await read(text, said), null, text)
    }
    // /research is a search whatever its words say.
    assert.deepEqual(await read("eso", { search: "fotosíntesis" }, true), { topic: "fotosíntesis" })
    assert.deepEqual(await read("eso", { search: "" }, true), {})
    assert.deepEqual(await readArticlesTurn("energía solar", { command: true, ask: async () => { throw new Error("not asked") } }), {})
  })

  it("reads a long message at once", () => {
    const from = Date.now()
    for (const text of ["busca " + "uno ".repeat(20_000), "hola ".repeat(20_000), "busca artículos " + "sobre ".repeat(20_000), "necesito " + "los mejores ".repeat(10_000)]) namesItsTopic(text)
    assert.ok(Date.now() - from < 1000)
  })

  it("lets a custom GPT own academic research and artifact delivery", () => {
    const prompt = "Busca artículos científicos, verifica DOI y crea Word y PDF"
    assert.equal(shouldUseDedicatedAcademicSearch(prompt), true)
    assert.equal(shouldUseDedicatedAcademicSearch(prompt, { attachmentCount: 1 }), false)
    assert.equal(shouldUseDedicatedAcademicSearch(prompt, {
      customGptId: "gpt-1",
    }), false)
    assert.equal(shouldUseDedicatedAcademicSearch(prompt, {
      customGpt: { id: "gpt-1", capabilities: { agentMode: "auto" } },
    }), false)
    assert.equal(shouldUseDedicatedAcademicSearch(prompt, {
      customGpt: { id: "gpt-1", capabilities: { agentMode: "always" } },
    }), false)
    assert.equal(shouldUseDedicatedAcademicSearch(prompt, {
      customGpt: { id: "gpt-1", capabilities: { agentMode: "off" } },
    }), false)
  })
})

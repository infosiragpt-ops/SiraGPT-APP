import assert from "node:assert/strict"
import { test } from "node:test"
import { collectDocumentEditReferences, documentEditReference, snapshotDocumentEditTargets, createDocumentSandboxClient, documentJobState, isExplicitDocumentEdit, looksLikeExplicitDocumentEdit,
  parseDocumentJobPointer, parseDocumentSnapshot, serializeDocumentJobState, DocumentSandboxClientError } from "../lib/document-sandbox-client"
import { historyDocumentAttachments, mentionsDocumentTarget, resolveDocumentSandboxAdmission, routeDocumentSandboxTurn } from "../lib/document-sandbox-routing"
import { createPersistedComposerQueueItem } from "../lib/chat/composer-queue"
import { aiService, classifyIntentFastPath, shouldRouteTextPromptThroughAgenticRuntime, shouldUseExistingDocumentFileContext } from "../lib/ai-service"
import { isGeneratedArtifactReadRequest, isGeneratedSavXlsxEditRequest } from "../lib/generated-artifact-read-intent"
import readbackCases from "./fixtures/generated-sav-xlsx-readback.json"

test("read-only follow-ups on a generated SAV/XLSX pair never enter either document editor or generator", async () => {
  for (const prompt of readbackCases.readOnlySavXlsx) {
    assert.equal(looksLikeExplicitDocumentEdit(prompt), false, prompt)
    assert.equal(resolveDocumentSandboxAdmission(prompt, {
      historyAttachments: [{ id: "existing-xlsx", name: "participantes.xlsx" }],
    }).route, null, prompt)
    assert.equal(await aiService.classifyIntent(prompt), "agent_task", prompt)
    assert.equal(shouldRouteTextPromptThroughAgenticRuntime(prompt, []), false, prompt)
    assert.equal(shouldUseExistingDocumentFileContext(prompt, [{
      role: "ASSISTANT", files: [{ id: "older-upload", name: "participantes.xlsx" }],
    }]), false, prompt)
  }
  assert.equal(looksLikeExplicitDocumentEdit("Abre el Excel que acabas de entregar y luego edita participantes.xlsx"), true)
})
test("SAV/XLSX readback corpus rejects new outputs, edits and unrelated formats", async () => {
  for (const prompt of readbackCases.readOnlySavXlsx) {
    assert.equal(isGeneratedArtifactReadRequest(prompt), true, prompt)
    assert.equal(await aiService.classifyIntent(prompt), "agent_task", prompt)
    assert.equal(shouldRouteTextPromptThroughAgenticRuntime(prompt, []), false, prompt)
  }
  for (const prompt of [...readbackCases.newOutputOrEdit, ...readbackCases.unrelated]) {
    assert.equal(isGeneratedArtifactReadRequest(prompt), false, prompt)
  }
})

test("an explicit edit of the last delivered SAV/XLSX pair reaches the agent instead of the legacy document guard", async () => {
  const prompt = "En los dos archivos que acabas de entregar, cambia únicamente la respuesta P01 del participante con ID=1 de 4 a 5. Devuelve nuevos archivos .sav y .xlsx conservando los 20 participantes, las 20 preguntas, las etiquetas y las otras 399 respuestas. Reabre ambos archivos y comprueba que las 400 respuestas coincidan y que el único cambio frente a los originales sea esa celda."
  assert.equal(isGeneratedSavXlsxEditRequest(prompt), true)
  assert.equal(isGeneratedArtifactReadRequest(prompt), false)
  assert.equal(resolveDocumentSandboxAdmission(prompt, {
    historyAttachments: [{ id: "older-upload", name: "encuesta_20x20.xlsx" }],
  }).route, null, "the verified single-file editor must not take a paired SAV/XLSX edit")
  assert.equal(classifyIntentFastPath(prompt), "agent_task")
  assert.equal(await aiService.classifyIntent(prompt), "agent_task")
  assert.equal(shouldRouteTextPromptThroughAgenticRuntime(prompt, []), true)
  assert.equal(isGeneratedSavXlsxEditRequest("Cambia P01 en el SAV y Excel que acabas de entregar; conserva las demás respuestas"), true)
})

test("generated-pair edit routing requires an explicit previous delivery and both formats", () => {
  for (const prompt of [
    ...readbackCases.readOnlySavXlsx,
    "Cambia P01 en encuesta_20x20.sav y encuesta_20x20.xlsx que voy a subir después",
    "Cambia P01 en el Excel que acabas de entregar",
    "Cambia P01 en el SAV que acabas de entregar",
    "En el Word y Excel que acabas de entregar cambia el título",
    "Crea un SAV y un Excel nuevos con 20 participantes",
  ]) {
    assert.equal(isGeneratedSavXlsxEditRequest(prompt), false, prompt)
  }
})

test("editing an attached SAV/XLSX pair does not silently drop the SAV into the single-file editor", () => {
  const prompt = "En los dos archivos adjuntos, cambia P01 del participante ID=1 de 4 a 5 y devuélveme ambos .sav y .xlsx editados"
  const attachments = [
    { id: "uploaded-sav", name: "encuesta_20x20.sav" },
    { id: "uploaded-xlsx", name: "encuesta_20x20.xlsx" },
  ]
  assert.equal(resolveDocumentSandboxAdmission(prompt, { attachments }).route, null)
  assert.equal(classifyIntentFastPath(prompt), "agent_task")
  assert.equal(shouldRouteTextPromptThroughAgenticRuntime(prompt, attachments), true)
})

// HTTP protocol fixtures test the client only. These are not editor, independent
// validation or paid-provider E2E evidence; those gates run in the backend suite.
// Simulated HTTP disqualifies these auxiliary probes as SPEC §10.2 acceptance.
const base = "https://test.example/api"
const hash = "a".repeat(64)
const pointer = { version: 1 as const, idempotencyKey: "doc-test-admission" }
const file = () => new File([new Uint8Array([80, 75, 3, 4, 1])], "Modelo Informe.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" })
const source = () => ({ id: "uploaded-1", name: "Modelo Informe.docx", file: file() })

test("explicit English Word section changes use the shared command parser with the complete attachment set", () => {
  const other = { id: "uploaded-2", name: "Methods.docx" }
  const attachments = [source(), other]
  for (const prompt of [
    'In the “Results” section, change “Pending” to “Done” and “Low” to “High”.',
    'In section “Results”, replace “Pending” with “Done”.',
    'Replace “Pending” with “Done” only in section Results.',
    'En el archivo «Modelo Informe.docx», en la sección Resultados, cambia «A» por «B».',
  ]) {
    assert.equal(looksLikeExplicitDocumentEdit(prompt), true, prompt)
    assert.equal(resolveDocumentSandboxAdmission(prompt, { attachments: [source()] }).route, "edit", prompt)
    const admission = resolveDocumentSandboxAdmission(prompt, { attachments })
    // The server resolves exact names and refuses ambiguity. The client
    // must never select one of two candidates on the user's behalf.
    assert.equal(admission.route, "edit", prompt)
    assert.deepEqual(collectDocumentEditReferences(admission.attachments), ["uploaded-1", "uploaded-2"])
    assert.equal(resolveDocumentSandboxAdmission(prompt).route, null)
  }
})

test("reported Word instructions, questions, negation and conditions do not authorize a section edit", () => {
  for (const prompt of [
    'In the “Results” section, change “Pending” to “Done”?',
    'How do I replace “Pending” with “Done” in section “Results”?',
    'The author requests: In section “Results”, replace “Pending” with “Done”.',
    'Someone wrote: ‘In section “Results”, replace “Pending” with “Done”.’ What does that mean?',
    'In the “Results” section, do not replace “Pending” with “Done”.',
    '¿En la sección «Resultados», cambia «Pendiente» por «Listo»?',
    'El autor escribió: en la sección Resultados, cambia «Pendiente» por «Listo».',
    'No cambies «Pendiente» por «Listo» en la sección «Resultados».',
    'En la sección «Resultados», cambia «Pendiente» por «Listo» si está aprobado.',
  ]) {
    assert.equal(looksLikeExplicitDocumentEdit(prompt), false, prompt)
    for (const options of [{ attachments: [source()] }, { previewAttachments: [source()] }, { historyAttachments: [source()] }])
      assert.notEqual(resolveDocumentSandboxAdmission(prompt, options).route, "edit", prompt)
  }
})

const snapshot = (status = "queued", extra = {}) => ({ id: "job-1", status, eventSeq: 1, admissionReady: true, ...(status === "done" ? { outcome: "edited" } : {}),
  artifacts: [], errorCode: null, ...extra })
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } })
const capabilities = { enabled: true, ready: true, supported: true, modelTier: "mechanical", modes: ["preserve"],
  formats: ["docx", "xlsx", "pptx", "pdf", "txt", "md", "csv", "json", "html"], limits: { maxFiles: 10, maxFileBytes: 50 * 1024 * 1024 } }
const artifacts = [
  { id: "output-1", kind: "output", name: "Modelo Informe.docx", mime: file().type, size: 5, sha256: hash },
  { id: "validation-1", kind: "validation_report", name: "validation_report.json", mime: "application/json", size: 12, sha256: hash },
]
const code = (expected: string) => (error: unknown) => error instanceof DocumentSandboxClientError && error.code === expected

for (const instruction of ["cambia en el título de 2026 al 2027 en mi mismo Word", "por favor corrige la fecha", "quiero que reemplaces el título", "edita mi documento", "No cambies nada; devuelve el documento original intacto.", "No modifiques nada", "une los PDF", "replace the title",
  "¿Puedes cambiar el título a 2027?", "en el título cambia 2026 a 2027", "mejorar la redacción de mi Word", "corregir las faltas", "por favor cambia el título", "necesito corregir la tabla", "en mi mismo Word cambia el título a 2027"]) {
  test(`explicit edit routing: ${instruction}`, () => assert.equal(isExplicitDocumentEdit(instruction, [source()]), true))
}
for (const instruction of ["No cambies nada; solo confirma que lo lees", "hola", "explica el cambio del documento", "¿Puedes editar este Word?", "describe cómo reemplazar un título", "resume este documento", "analiza el informe", "no edites nada de mi documento", 'El documento dice "reemplaza el título"', "qué cambios harías", "dime si se puede editar"]) {
  test(`does not hijack document discussion: ${instruction}`, () => assert.equal(isExplicitDocumentEdit(instruction, [source()]), false))
}
test("edits without a document or image-only attachments stay outside this adapter", () => {
  assert.equal(isExplicitDocumentEdit("cambia el título", []), false)
  assert.equal(isExplicitDocumentEdit("edita la imagen", [{ name: "imagen.png" }]), false)
})
test("creating a document with included content never edits a previous or attached source", () => {
  for (const prompt of [
    "crea un word con esta información e incorpora esta gráfica en un word en una pagina",
    "Crea un Word con esta información e incluye la gráfica anterior en una página",
    "Genera un informe y agrega una tabla con estos datos",
    "Por favor prepara un documento con el resumen e incorpora las referencias",
    "Haz una presentación y añade conclusiones",
  ]) {
    assert.equal(looksLikeExplicitDocumentEdit(prompt), false, prompt)
    for (const options of [{}, { attachments: [source()] }, { historyAttachments: [source()] }, { previewAttachments: [source()] }]) {
      assert.equal(resolveDocumentSandboxAdmission(prompt, options).route, null, prompt)
    }
  }
})
test("a review followed by an explicit correction authorizes that scoped edit", () => {
  for (const prompt of [
    "Revisa y corrige solo el capítulo 2, sin cambiar el formato",
    "Analiza mi informe y luego actualiza la conclusión con los datos adjuntos",
    "Por favor revisa la tabla; después corrige únicamente los errores ortográficos",
  ]) {
    assert.equal(looksLikeExplicitDocumentEdit(prompt), true, prompt)
    assert.equal(resolveDocumentSandboxAdmission(prompt, { attachments: [source()] }).route, "edit", prompt)
  }
  for (const prompt of [
    'Revisa el texto "y corrige solo el capítulo 2" y dime qué significa',
    'El documento dice "crea un Word y modifica la tabla"; explica esa instrucción',
    'El documento dice "primero revisa; edita la tabla"; explícame qué solicita',
    'Revisa la instrucción "resalta el título en amarillo" y explica qué significa',
    "Revisa y explica cómo corregir el capítulo 2, sin modificarlo",
    "Revisa el documento y no cambies el título",
  ]) assert.equal(looksLikeExplicitDocumentEdit(prompt), false, prompt)
  for (const prompt of [
    "Corrige el capítulo 2 y crea un Word con los cambios",
    "Agrega la gráfica en mi mismo Word y entrega un nuevo archivo",
  ]) assert.equal(looksLikeExplicitDocumentEdit(prompt), true, prompt)
})
test("routing refuses ambiguous legacy edits instead of falling back, while plain questions retain retrieval", () => {
  for (const prompt of ["¿Puedes editar este Word?", "resume este documento", "describe el documento y cambia el título"]) {
    assert.equal(routeDocumentSandboxTurn(prompt, [source()]), "clarify", prompt)
  }
  for (const prompt of ["hola", "explica el cambio del documento", "cuál es el título", "analiza el informe",
    "describe cómo reemplazar un título", "no edites nada de mi documento", "dime si se puede editar",
    "resume este documento sin modificar el original"]) {
    assert.equal(routeDocumentSandboxTurn(prompt, [source()]), null, prompt)
  }
  assert.equal(routeDocumentSandboxTurn("cambia el título del documento", []), null)
  assert.equal(routeDocumentSandboxTurn("cambia el título", [{ name: "imagen.png" }]), null)
})
test("explicit edit with an uploaded Word admits by file id, no local bytes required", () => {
  const admitted = resolveDocumentSandboxAdmission("puedes agregar comillas al título", {
    attachments: [{ id: "uploaded-1", name: "Modelo Informe.docx" }],
  })
  assert.equal(admitted.route, "edit")
  assert.equal((admitted.attachments[0] as { id: string }).id, "uploaded-1")
})
test("explicit follow-up naming a document target edits the chat's latest document on the server", () => {
  const admitted = resolveDocumentSandboxAdmission("puedes agregar comillas al título", {
    attachments: [],
    historyAttachments: [{ id: "uploaded-1", name: "tesis.docx" }],
  })
  assert.deepEqual(admitted, { route: "edit", attachments: [] })
  assert.equal(resolveDocumentSandboxAdmission("ahora agrega una fila Este con 70", {
    historyAttachments: [{ type: "doc", filename: "informe_editado.docx", url: "/api/agent/artifact/abc123" }],
  }).route, "edit")
})
test("opening an older document pins the follow-up to that document instead of the last chat file", () => {
  const opened = { id: "uploaded-older", name: "presupuesto.xlsx" }
  assert.deepEqual(resolveDocumentSandboxAdmission("cambia el título", {
    previewAttachments: [opened],
    historyAttachments: [{ id: "uploaded-newer", name: "informe.docx" }],
  }), { route: "edit", attachments: [opened] })
})
test("an opened artifact pins its exact generated version without reattaching it", () => {
  const opened = { artifactId: "abcdef123456", filename: "presentacion.pptx", url: "data:text/html,preview" }
  assert.deepEqual(resolveDocumentSandboxAdmission("reemplaza la diapositiva 2", {
    previewAttachments: [opened],
  }), { route: "edit", attachments: [opened] })
})
test("new document attachments retain priority over an open document and chat history", () => {
  const attachments = [{ id: "uploaded-new-1", name: "nuevo.docx" }, { id: "uploaded-new-2", name: "nuevo.xlsx" }]
  assert.deepEqual(resolveDocumentSandboxAdmission("cambia el título en ambos documentos", {
    attachments,
    previewAttachments: [{ artifactId: "abcdef123456", filename: "anterior.pptx" }],
    historyAttachments: [{ id: "uploaded-old", name: "anterior.docx" }],
  }), { route: "edit", attachments })
})
test("a preview URL alone cannot identify a document for editing", () => {
  for (const url of ["https://example.com/informe.docx", "/api/agent/artifact/abcdef123456"]) {
    assert.deepEqual(resolveDocumentSandboxAdmission("cambia el título", {
      previewAttachments: [{ filename: "informe.docx", url }],
    }), { route: null, attachments: [] })
  }
})
test("document edit references preserve selected artifacts and upload identities, never URLs or lineage", () => {
  assert.equal(documentEditReference({ artifactId: "ABCDEF123456", sourceFileId: "original", id: "other" }), "artifact:abcdef123456")
  assert.equal(documentEditReference({ fileId: "uploaded-1", id: "temporary" }), "uploaded-1")
  assert.deepEqual(collectDocumentEditReferences([{ artifactId: "abcdef123456" }, "uploaded-1", "artifact:ABCDEF123456"]), ["artifact:abcdef123456", "uploaded-1"])
  assert.deepEqual(collectDocumentEditReferences([]), [])
  for (const source of [{ sourceFileId: "original" }, { url: "/api/agent/artifact/abcdef123456" },
    { artifactId: "../abcdef123456", fileId: "uploaded-1" }, "https://example.com/file.docx", "artifact:invalid", "../uploaded-1"]) {
    assert.equal(documentEditReference(source), null)
    assert.throws(() => collectDocumentEditReferences([source]), code("E_PARAMS"))
  }
  assert.throws(() => collectDocumentEditReferences([{ id: "uploaded-1" }, { name: "missing-id.docx" }]), code("E_PARAMS"))
})
test("preview selection changes the edited source while questions and conversational tweaks remain ordinary chat", () => {
  const first = { id: "uploaded-1", name: "primero.docx" }
  const second = { id: "uploaded-2", name: "segundo.xlsx" }
  for (const opened of [first, second]) {
    assert.deepEqual(resolveDocumentSandboxAdmission('cambia "2025" por "2026"', {
      previewAttachments: [opened], historyAttachments: [first, second],
    }), { route: "edit", attachments: [opened] })
    for (const prompt of ["cambia el tono de tu respuesta", "hola", "analiza el informe", "resume el documento"]) {
      assert.equal(resolveDocumentSandboxAdmission(prompt, { previewAttachments: [opened] }).route, null, prompt)
    }
  }
})
test("a queued preview edit retains its exact artifact after serialization and navigation to another document", () => {
  const decision = resolveDocumentSandboxAdmission("cambia el título", {
    previewAttachments: [{ artifactId: "abcdef123456", filename: "Primera.pptx", url: `data:text/html,${"x".repeat(30_000)}` }],
  })
  const queued = createPersistedComposerQueueItem({ id: "queued-1", ownerId: "user-1", chatId: "chat-1",
    msg: "cambia el título", files: snapshotDocumentEditTargets(decision.attachments), idempotencyKey: "turn-1" })
  const restored = JSON.parse(JSON.stringify(queued))
  const send = resolveDocumentSandboxAdmission(restored.msg, {
    attachments: restored.files,
    previewAttachments: [{ artifactId: "abcdef654321", filename: "Segunda.pptx" }],
  })
  assert.deepEqual(collectDocumentEditReferences(send.attachments), ["artifact:abcdef123456"])
  assert.equal((send.attachments[0] as { name: string }).name, "Primera.pptx")
  assert.equal((send.attachments[0] as { url: string }).url, "/api/agent/artifact/abcdef123456")
})
test("conversational tweaks never edit the chat document", () => {
  for (const prompt of ["cambia el tono de tu respuesta", "hola", "resume el documento"]) {
    assert.equal(resolveDocumentSandboxAdmission(prompt, { historyAttachments: [{ id: "uploaded-1", name: "tesis.docx" }] }).route, null, prompt)
  }
  assert.equal(mentionsDocumentTarget("cambia el título"), true)
  assert.equal(mentionsDocumentTarget("cambia el tono de tu respuesta"), false)
})
test("literal replacement follow-ups keep the latest Word without requiring a repeated document noun", () => {
  const historyAttachments = [{ filename: "informe.docx", artifactId: "abc123" }]
  for (const prompt of ['ahora cambia "a" por "á"', 'reemplaza “codigo” por “código”', 'sustituye «dato» por «dato nuevo»', 'replace "a" with "b"']) {
    assert.deepEqual(resolveDocumentSandboxAdmission(prompt, { historyAttachments }), { route: "edit", attachments: [] }, prompt)
    assert.equal(resolveDocumentSandboxAdmission(prompt).route, null, 'a literal replacement alone cannot invent a source')
  }
  for (const prompt of ['cambia "a" por "b" en mi código', 'reemplaza "a" por "b" en tu respuesta', 'explica cómo cambiar "a" por "b"']) {
    assert.equal(resolveDocumentSandboxAdmission(prompt, { historyAttachments }).route, null, prompt)
  }
})
test("history admission only looks at recent messages and parses persisted file JSON", () => {
  const old = { files: [{ id: "uploaded-1", name: "viejo.docx" }] }
  const chatter = Array.from({ length: 8 }, () => ({ files: [] }))
  assert.deepEqual(historyDocumentAttachments([old, ...chatter]), [])
  assert.deepEqual(historyDocumentAttachments([{ files: JSON.stringify([{ id: "uploaded-2", name: "nuevo.docx" }]) }]), [{ id: "uploaded-2", name: "nuevo.docx" }])
})
test("plain chat without a document is not forced into the document editor", () => {
  assert.equal(looksLikeExplicitDocumentEdit("puedes agregar comillas al título"), true)
  assert.equal(resolveDocumentSandboxAdmission("puedes agregar comillas al título", { attachments: [] }).route, null)
  assert.equal(resolveDocumentSandboxAdmission("cambia el título", { attachments: [{ id: "img-1", name: "foto.png" }] }).route, null)
})
test("durable pointer is narrow and does not reinterpret legacy tasks", () => {
  assert.deepEqual(parseDocumentJobPointer(JSON.stringify({ source: "doc-sandbox", docSandbox: pointer })), pointer)
  for (const value of [{ taskId: "legacy" }, "not-json", { docSandbox: { version: 1, idempotencyKey: "../escape" } }]) {
    assert.equal(parseDocumentJobPointer(value), null)
  }
})
test("progress and failed jobs never expose candidate outputs or validation badges", () => {
  for (const status of ["queued", "inspecting", "planning", "editing", "validating", "failed", "cancelled"]) {
    const state = documentJobState(parseDocumentSnapshot(snapshot(status, { artifacts })))
    assert.deepEqual(state.artifacts, [])
    assert.equal(state.done, ["failed", "cancelled"].includes(status))
  }
})
test("done without an independent report fails closed", () => {
  const state = documentJobState(parseDocumentSnapshot(snapshot("done", { artifacts: [artifacts[0]] })))
  assert.equal(state.artifacts.length, 0)
  assert.match(state.error || "", /validar/)
})
test("incomplete or contradictory completion cannot claim a validated edit", () => {
  for (const extra of [{ outcome: undefined }, { outcome: "unknown" }, { admissionReady: false }, { admissionReady: undefined }, { errorCode: "E_VALIDATION" }]) {
    const state = documentJobState(parseDocumentSnapshot(snapshot("done", { artifacts, ...extra })))
    assert.equal(state.artifacts.length, 0)
    assert.match(state.error || "", /validar/)
    assert.doesNotMatch(state.finalText || "", /pasó la validación independiente/)
  }
})
test("validated delivery preserves filename and uses a stable owner-mediated route, not a persisted ticket", () => {
  const state = documentJobState(parseDocumentSnapshot(snapshot("done", { artifacts, outcome: "edited" })))
  assert.equal(state.artifacts[0].filename, "Modelo Informe.docx")
  assert.equal(state.artifacts[0].validation?.passed, true)
  assert.equal(state.artifacts[0].downloadUrl, "/api/docs/jobs/job-1/artifacts/output-1?download=1")
  assert.doesNotMatch(serializeDocumentJobState(state), /signature=|s3:|r2\.|storageKey|provider|runtimeModel/)
})
test("not_possible and no-op never claim the requested edit was made", () => {
  const rejected = documentJobState(parseDocumentSnapshot(snapshot("done", { artifacts, outcome: "not_possible" })))
  assert.match(rejected.finalText, /original intacto/)
  assert.match(rejected.finalText, /sin presentar esto como una edición/)
  const unchanged = documentJobState(parseDocumentSnapshot(snapshot("done", { artifacts, outcome: "unchanged" })))
  assert.match(unchanged.finalText, /sin modificar/)
})
test("reports are downloadable but only the validated document carries a validation badge", () => {
  const state = documentJobState(parseDocumentSnapshot(snapshot("done", { artifacts })))
  assert.equal(state.artifacts.length, 2)
  assert.equal(state.artifacts[1].filename, "validation_report.json")
  assert.equal(state.artifacts[1].validation, undefined)
})
test("cost is displayed only when supplied; uncertain cost is never zero", () => {
  const hidden = documentJobState(parseDocumentSnapshot(snapshot("done", { artifacts })))
  assert.doesNotMatch(hidden.finalText, /Costo|US\$/)
  const pending = documentJobState(parseDocumentSnapshot(snapshot("done", { artifacts, costUsd: null, costStatus: "pending" })))
  assert.match(pending.finalText, /Costo pendiente/)
  assert.doesNotMatch(pending.finalText, /US\$0/)
  const estimated = documentJobState(parseDocumentSnapshot(snapshot("done", { artifacts, costUsd: "0.01400000", costStatus: "estimated" })))
  assert.match(estimated.finalText, /Costo estimado: US\$0.01400000/)
})
test("malformed snapshots, traversal filenames and missing hashes cannot produce a validated artifact", () => {
  for (const value of [{}, snapshot("unknown"), snapshot("done", { artifacts: [{ ...artifacts[0], sha256: "" }] }),
    snapshot("done", { artifacts: [{ ...artifacts[0], name: "../secret.docx" }] })]) {
    assert.throws(() => parseDocumentSnapshot(value), DocumentSandboxClientError)
  }
})
test("preflight preserves exact model, permission, name and original bytes in multipart", async () => {
  const urls: string[] = []
  const client = createDocumentSandboxClient({ apiBase: base, readPermission: () => "workspace", request: async (url) => {
    urls.push(String(url)); return response(capabilities)
  } })
  const original = source()
  const form = await client.prepare("cambia el año", [original], "chosen-exact")
  assert.equal(urls[0], `${base}/docs/jobs/capabilities?model=chosen-exact`)
  assert.equal(form.get("requestedModel"), "chosen-exact")
  assert.equal(form.get("modelTier"), "mechanical")
  assert.equal(form.get("permission"), "workspace")
  assert.equal(form.get("mode"), "preserve")
  const sent = form.get("files[]") as File
  assert.equal(sent.name, original.name)
  assert.deepEqual(await sent.arrayBuffer(), await original.file.arrayBuffer())
  assert.equal(urls.length, 1)
})
test("read/protected permissions block before network or paid admission", async () => {
  for (const permission of ["read", "protected"] as const) {
    let calls = 0
    const client = createDocumentSandboxClient({ apiBase: base, readPermission: () => permission,
      request: async () => { calls++; return response(capabilities) } })
    await assert.rejects(client.prepare("edita", [source()], "chosen"), code("E_PLAN_GATE"))
    assert.equal(calls, 0)
  }
})
test("incompatible selection and unavailable runtime never create a job or fallback request", async () => {
  const unavailable = createDocumentSandboxClient({ apiBase: base, request: async () => response({ ...capabilities, ready: false }) })
  await assert.rejects(unavailable.prepare("edita", [source()], "chosen"), code("E_NOT_READY"))
})
test("any picker model admits when the sandbox is ready; identity is forwarded, not refused", async () => {
  for (const caps of [{ ...capabilities, supported: false, modelTier: null }, { ...capabilities, modelTier: null }]) {
    const urls: string[] = []
    const client = createDocumentSandboxClient({ apiBase: base, request: async (url) => { urls.push(String(url)); return response(caps) } })
    const form = await client.prepare("puedes agregar comillas al título", [source()], "muse-spark-1.3-contributor")
    assert.equal(form.get("requestedModel"), "muse-spark-1.3-contributor")
    assert.equal(form.get("modelTier"), "mechanical")
    assert.ok(urls[0]?.includes("model=muse-spark-1.3-contributor"))
  }
})
test("empty model selection still fails closed before admission", async () => {
  const client = createDocumentSandboxClient({ apiBase: base, request: async () => response(capabilities) })
  await assert.rejects(client.prepare("edita", [source()], ""), code("E_MODEL"))
})
test("restored attachment without original File is rejected; extracted text and arbitrary URLs are never used", async () => {
  const calls: string[] = []
  const client = createDocumentSandboxClient({ apiBase: base, request: async (url) => { calls.push(String(url)); return response(capabilities) } })
  await assert.rejects(client.prepare("edita", [{ id: "uploaded-1", name: "informe.docx", extractedText: "not original", url: "https://evil.example/file" }], "chosen"), code("E_PARAMS"))
  assert.equal(calls.length, 1)
})
test("mixed batches and unsupported formats fail before admission", async () => {
  const client = createDocumentSandboxClient({ apiBase: base, request: async () => response(capabilities) })
  await assert.rejects(client.prepare("edita", [source(), source()], "chosen"), code("E_FORMAT"))
  await assert.rejects(client.prepare("edita", [{ name: "macros.xlsm", file: new File(["data"], "macros.xlsm") }], "chosen"), code("E_FORMAT"))
})
test("lost POST response recovers by the same durable idempotency key without another POST", async () => {
  const calls: Array<{ url: string; method: string; key: string | null }> = []
  const client = createDocumentSandboxClient({ apiBase: base, request: async (url, init) => {
    calls.push({ url: String(url), method: init?.method || "GET", key: new Headers(init?.headers).get("Idempotency-Key") })
    if (init?.method === "POST") throw new TypeError("network disconnected")
    return response(snapshot())
  } })
  const result = await client.submit(new FormData(), pointer)
  assert.equal(result.id, "job-1")
  assert.equal(calls.filter((item) => item.method === "POST").length, 1)
  assert.equal(calls[0].key, pointer.idempotencyKey)
  assert.equal(calls[1].url, `${base}/docs/jobs/by-key/${pointer.idempotencyKey}`)
})
test("HTTP 500 after a possible commit is recovered by key, never treated as a definitive rejection", async () => {
  const methods: string[] = []
  const client = createDocumentSandboxClient({ apiBase: base, request: async (_url, init) => {
    methods.push(init?.method || "GET")
    return init?.method === "POST" ? response({ code: "E_INTERNAL" }, 500) : response(snapshot())
  } })
  assert.equal((await client.submit(new FormData(), pointer)).id, "job-1")
  assert.deepEqual(methods, ["POST", "GET"])
})
test("definitive upload/model/permission HTTP rejections retain status and never resubmit", async () => {
  for (const [status, errorCode] of [[400, "E_MODEL"], [403, "E_PLAN_GATE"], [413, "E_PARAMS"], [415, "E_FORMAT"], [503, "E_NOT_READY"]] as const) {
    let calls = 0
    const client = createDocumentSandboxClient({ apiBase: base, request: async () => { calls++; return response({ code: errorCode }, status) } })
    await assert.rejects(client.submit(new FormData(), pointer), (error: unknown) => {
      assert.ok(error instanceof DocumentSandboxClientError)
      assert.equal(error.code, errorCode); assert.equal(error.httpStatus, status); assert.equal(error.admissionRejected, true)
      return true
    })
    assert.equal(calls, 1)
  }
})
test("only confirmed 404 recovery can report missing admission; outages remain uncertain", async () => {
  for (const status of [404, 503]) {
    let now = 0; let calls = 0
    const client = createDocumentSandboxClient({ apiBase: base, recoveryMs: 2000, now: () => now, sleep: async (ms) => { now += ms },
      request: async () => { calls++; return response({ code: status === 404 ? "E_NOT_FOUND" : "E_NOT_READY" }, status) } })
    await assert.rejects(client.recover(pointer), code(status === 404 ? "E_ADMISSION_NOT_FOUND" : "E_ADMISSION_UNKNOWN"))
    assert.equal(calls, 3)
  }
})
test("404/incomplete admission is bounded and never re-posted", async () => {
  let now = 0; let calls = 0
  const client = createDocumentSandboxClient({ apiBase: base, recoveryMs: 2000, now: () => now, sleep: async (ms) => { now += ms },
    request: async (_url, init) => { assert.notEqual(init?.method, "POST"); calls++; return response(snapshot("queued", { admissionReady: false })) } })
  await assert.rejects(client.recover(pointer), code("E_ADMISSION_UNKNOWN"))
  assert.equal(calls, 3)
})
test("closed SSE rehydrates terminal snapshot without needing a terminal event", async () => {
  let reads = 0; const methods: string[] = []; const resume: string[] = []
  const seen: string[] = []
  const client = createDocumentSandboxClient({ apiBase: base, sleep: async () => {}, request: async (url, init) => {
    methods.push(init?.method || "GET")
    if (String(url).endsWith("/events")) {
      resume.push(new Headers(init?.headers).get("Last-Event-ID") || "")
      return new Response(": heartbeat\n\n", { headers: { "Content-Type": "text/event-stream" } })
    }
    reads++
    return response(reads === 1 ? snapshot("editing", { eventSeq: 4 }) : snapshot("done", { eventSeq: 5, artifacts }))
  } })
  const result = await client.observe("job-1", (value) => seen.push(value.status))
  assert.equal(result.status, "done")
  assert.deepEqual(seen, ["editing", "done"])
  assert.deepEqual(resume, ["4"])
  assert.ok(methods.every((method) => method === "GET"))
})
test("Stop calls persistent cancellation and waits for authoritative terminal state", async () => {
  const calls: Array<{ url: string; method: string }> = []
  const client = createDocumentSandboxClient({ apiBase: base, request: async (url, init) => {
    calls.push({ url: String(url), method: init?.method || "GET" })
    return response(String(url).includes("/by-key/") ? snapshot("editing") : snapshot("cancelled"))
  } })
  assert.equal((await client.cancel(pointer)).status, "cancelled")
  assert.equal(calls[1].url, `${base}/docs/jobs/job-1/cancel`)
  assert.equal(calls[1].method, "POST")
  assert.equal(calls[2].method, "GET")
})
test("Stop cancels a durable admission even before input upload becomes ready", async () => {
  const calls: string[] = []
  const client = createDocumentSandboxClient({ apiBase: base, request: async (url, init) => {
    calls.push(`${init?.method || "GET"} ${String(url)}`)
    return response(String(url).includes("/by-key/") ? snapshot("queued", { admissionReady: false }) : snapshot("cancelled"))
  } })
  assert.equal((await client.cancel(pointer)).status, "cancelled")
  assert.equal(calls.length, 3)
  assert.equal(calls[1], `POST ${base}/docs/jobs/job-1/cancel`)
})
test("detaching an SSE observer never calls the cancellation endpoint", async () => {
  const controller = new AbortController(); const urls: string[] = []
  const client = createDocumentSandboxClient({ apiBase: base, request: async (url) => {
    urls.push(String(url))
    controller.abort(new DOMException("Detached", "AbortError"))
    throw controller.signal.reason
  } })
  await assert.rejects(client.observe("job-1", () => {}, controller.signal), { name: "AbortError" })
  assert.ok(urls.every((url) => !url.includes("cancel")))
})
test("forbidden errors do not leak server payload or retry as another owner", async () => {
  let calls = 0
  const client = createDocumentSandboxClient({ apiBase: base, request: async () => { calls++; return response({ message: "private internal detail", code: "anything" }, 403) } })
  await assert.rejects(client.observe("job-1", () => {}), (error: unknown) => {
    assert.ok(error instanceof DocumentSandboxClientError)
    assert.equal(error.code, "E_FORBIDDEN")
    assert.doesNotMatch(error.message, /private internal detail/)
    return true
  })
  assert.equal(calls, 1)
})

test("real follow-up edits that name the file first still route to the editor", () => {
  const luis = "en el mismo docuemento word ## CARTA\\_PARA\\_LA\\_VALIDACION\\_DE\\_NUESTRO\\_INSTRUMENTO\\_DE\\_GUIA\\_DE\\_OBSERVACION\\_rgp\\_-\\_editado\\_.docx\n\nDOCX quiero que agregues algunas observaciones por que si estamos marcando con x bien con éxito a cada aunas de la sprgeuntas"
  assert.equal(looksLikeExplicitDocumentEdit(luis), true)
  const chip = [{ id: "upload-1", name: "CARTA PARA LA VALIDACION rgp.docx" }]
  assert.equal(resolveDocumentSandboxAdmission(luis, { attachments: chip }).route, "edit")
  assert.equal(resolveDocumentSandboxAdmission(luis, { historyAttachments: chip }).route, "edit")
  for (const prompt of [
    "completa el word con mis datos de magisterio soy Luis Carrera Salas",
    "rellena la ficha con mi DNI 72792992",
    "marca con X la columna SÍ en todas las preguntas",
    "necesito que llenes las celdas vacías del excel",
  ]) assert.equal(looksLikeExplicitDocumentEdit(prompt), true, prompt)
  for (const prompt of ["¿qué dice el documento?", "explica el word adjunto", "resume el archivo"]) {
    assert.equal(looksLikeExplicitDocumentEdit(prompt), false, prompt)
  }
})

test("Luis's exact uppercase/typo follow-up and its paraphrases are admitted as document edits", () => {
  const chip = [{ id: "upload-1", name: "CARTA PARA LA VALIDACION rgp.docx" }]
  const luis = "EN EL MISMO WORD QIERO QUE AGREGES COMENTARIOS EN OBSERVACIONES PORFVAOR"
  assert.equal(looksLikeExplicitDocumentEdit(luis), true)
  assert.equal(resolveDocumentSandboxAdmission(luis, { attachments: chip }).route, "edit")
  assert.equal(resolveDocumentSandboxAdmission(luis, { historyAttachments: chip }).route, "edit")
  for (const prompt of [
    "ponle comentarios en observaciones",
    "mete observaciones a cada pregunta",
    "escribe en la columna observaciones",
    "llena observaciones",
    "comenta cada ítem",
    "AGREGA OBSERVACIONES",
    "quiero que agreges observaciones",
    "pon observaciones en cada fila",
    "completa la columna de observaciones sin acentos ni mayusculas",
    "rellena observaciones con comentarios positivos",
    "AGREGAME OBSERVACIONS EN LA TABLA",
    "qiero que modifiqes el titulo del documento",
  ]) {
    assert.equal(looksLikeExplicitDocumentEdit(prompt), true, prompt)
    assert.equal(resolveDocumentSandboxAdmission(prompt, { historyAttachments: chip }).route, "edit", prompt)
  }
  for (const prompt of [
    "¿qué dice el documento?", "explica el word adjunto", "resume el archivo", "dime cuántas preguntas tiene la tabla",
    "hola como estas", "cambia de tema", "puedes editar documentos?", "cambia tu forma de responder",
    "analiza las observaciones del documento",
  ]) assert.equal(looksLikeExplicitDocumentEdit(prompt), false, prompt)
})

test("SPEC eval prompts are explicit edits; bare highlight requests stay answers", () => {
  for (const prompt of [
    "Sube a 15 los ensayos de compresión no confinada y resalta esa celda.",
    "Parafrasea el párrafo que cita a García (2020) sin tocar la cita.",
    "Pon en negrita solo «baja capacidad portante».",
    "Cambia 2024 por 2025 en la portada.",
    "Mueve la nota 2 mm a la derecha y ponla verde.",
    "subraya el título", "resáltalo en amarillo", "resalta «baja capacidad portante»",
  ]) assert.equal(looksLikeExplicitDocumentEdit(prompt), true, prompt)
  for (const prompt of [
    "resalta los puntos clave del documento", "destaca las ideas principales del texto", "sube el archivo a drive",
  ]) assert.equal(looksLikeExplicitDocumentEdit(prompt), false, prompt)
})

test("transform + placement phrasings edit the attached document; a bare summary stays a chat answer", () => {
  const attached = { attachments: [{ id: "tesis-pdf", name: "TRABAJO DE INVESTIGACION.pdf" }] }
  for (const prompt of [
    "resume en 2 párrafos y agrégalo al inicio",
    "Resume el documento en un párrafo y ponlo como introducción",
    "haz un resumen de 150 palabras y añádelo al final del documento",
    "traduce el abstract al inglés y colócalo después de la portada",
    "por favor redacta una conclusión y agrégala al final",
    "agrégalo al inicio del documento",
  ]) {
    assert.equal(looksLikeExplicitDocumentEdit(prompt), true, prompt)
    assert.equal(resolveDocumentSandboxAdmission(prompt, attached).route, "edit", prompt)
  }
  // Follow-up on a document already in the chat: naming the document is enough.
  assert.equal(resolveDocumentSandboxAdmission("resume en 2 párrafos y agrégalo al inicio del documento", {
    historyAttachments: [{ id: "tesis-pdf", name: "TRABAJO DE INVESTIGACION.pdf" }],
  }).route, "edit")
  for (const prompt of [
    "dame un resumen en 2 párrafos",
    "resume el documento en 2 párrafos",
    "resume la introducción y dime qué opinas",
    "¿de qué trata el documento?",
  ]) {
    assert.equal(looksLikeExplicitDocumentEdit(prompt), false, prompt)
  }
})

test("an exact PDF highlight binds to the active attachment, including occurrence and page qualifiers", () => {
  const pdf = { id: "current", name: "Ventas.pdf" }
  const old = { id: "other", name: "Otro.pdf" }
  for (const prompt of [
    'Resalta la segunda aparición de “Meta de ventas” en la página 2',
    'Por favor, en el PDF adjunto resalta todas las apariciones de «Ventas»',
    'Destaca en azul "Ventas" en la página 2',
    'Please highlight the last occurrence of "Ventas" on page 2',
  ]) {
    assert.equal(looksLikeExplicitDocumentEdit(prompt), true, prompt)
    assert.deepEqual(resolveDocumentSandboxAdmission(prompt, { attachments: [pdf], historyAttachments: [old] }),
      { route: "edit", attachments: [pdf] }, prompt)
    assert.deepEqual(resolveDocumentSandboxAdmission(prompt, { previewAttachments: [pdf], historyAttachments: [old] }),
      { route: "edit", attachments: [pdf] }, prompt)
    assert.equal(resolveDocumentSandboxAdmission(prompt).route, null)
  }
  for (const prompt of [
    '¿Cómo resalto "Ventas" en el PDF?',
    'Explica por qué resaltar "Ventas" en amarillo',
    'No resaltes "Ventas" en este PDF',
    'Por favor no resaltes la frase en verde',
    'Qué significa «Resalta la primera aparición de Ventas»',
    'Revisa el documento y resalta las ideas principales',
  ]) assert.notEqual(resolveDocumentSandboxAdmission(prompt, { attachments: [pdf] }).route, "edit", prompt)
})

test("every way of asking for a cover edits the Word the user has, and only those", () => {
  const word = [{ id: "cmfile000000000000000001", name: "tesis.docx" }]
  for (const text of ["agrega la portada en este docuemto word porfavor", "crea una portada para este documento", "hazle una carátula a mi tesis",
    "necesito una portada para este trabajo", "genera la portada de este documento con los datos que tiene", "reemplaza la portada", "rehaz la portada"]) {
    assert.deepEqual(resolveDocumentSandboxAdmission(text, { attachments: word }), { route: "edit", attachments: word }, text)
    assert.equal(resolveDocumentSandboxAdmission(text, { historyAttachments: word }).route, "edit", text)
    assert.equal(resolveDocumentSandboxAdmission(text, {}).route, null, "with no file it is not an edit")
  }
  for (const text of ["¿cómo agrego una portada?", "crea una portada de facebook para mi negocio", "¿qué debe llevar la portada?", "dame un resumen en un solo párrafo"]) {
    assert.equal(resolveDocumentSandboxAdmission(text, { attachments: word }).route, null, text)
  }
  // Only a Word can receive one, and with the Word further up in the chat the
  // sentence must point at that file: «crea una portada para mi tesis» may be a new one.
  for (const name of ["notas.xlsx", "informe.pdf", "avance.pptx"]) {
    for (const text of ["crea una portada para este trabajo", "necesito una carátula"]) {
      assert.notEqual(resolveDocumentSandboxAdmission(text, { attachments: [{ id: "cmfile000000000000000002", name }] }).route, "edit", `${text} · ${name}`)
      assert.equal(resolveDocumentSandboxAdmission(text, { historyAttachments: [{ id: "cmfile000000000000000002", name }] }).route, null, `${text} · ${name}`)
    }
  }
  assert.equal(resolveDocumentSandboxAdmission("crea una portada para una monografía sobre el agua", { historyAttachments: word }).route, null)
  assert.equal(resolveDocumentSandboxAdmission("crea una portada para una monografía sobre el agua", { attachments: word }).route, "edit")
})

test("follow-up author/advisor edits and location-first edit clauses route to document edit", () => {
  const word = [{ id: "cmfile000000000000000002", name: "tesis-investigacion.docx" }]
  for (const prompt of [
    "Agrega un autor más: Luis Carrera",
    "Agrega al word un autor más: Luis Carrera",
    "Agrega al asesor Dr. Pérez",
    "Añade una tesista: Ana Torres",
    "en el word agrega un autor más: Luis Carrera",
    "en la tabla elimina la fila 3",
    "en la portada quita el año 2024",
  ]) {
    assert.equal(looksLikeExplicitDocumentEdit(prompt), true, prompt)
    assert.deepEqual(
      resolveDocumentSandboxAdmission(prompt, { attachments: word }),
      { route: "edit", attachments: word },
      prompt,
    )
    assert.equal(
      resolveDocumentSandboxAdmission(prompt, { historyAttachments: word }).route,
      "edit",
      prompt,
    )
  }
  for (const prompt of [
    "¿quién es el autor del documento?",
    "dime quién es el asesor en esta tesis",
    "¿cuántos tesistas aparecen en la portada?",
  ]) {
    assert.equal(looksLikeExplicitDocumentEdit(prompt), false, prompt)
    assert.equal(resolveDocumentSandboxAdmission(prompt, { historyAttachments: word }).route, null, prompt)
  }
})

test("a change goes to the picture just sent or drawn, unless the message names the document or puts the picture in it", () => {
  const word = { id: "cmfile000000000000000002", name: "tesis.docx" }
  const photo = { id: "cmfile000000000000000003", name: "foto.png", type: "image/png" }
  const beside = { attachments: [photo], historyAttachments: [word] }
  const drawnAfter = { historyAttachments: [word, photo] }
  for (const prompt of ['cambia el título por "Gran venta"', "quita la firma de esta foto", "cambia el color del título a rojo", "agrega un título arriba", "cambia la portada"]) {
    for (const options of [beside, drawnAfter]) assert.deepEqual(resolveDocumentSandboxAdmission(prompt, options), { route: null, attachments: [] }, prompt)
    // The document is the newest file of the chat.
    assert.equal(resolveDocumentSandboxAdmission(prompt, { historyAttachments: [photo, word] }).route, "edit", prompt)
  }
  for (const prompt of ["cambia el título del word", "corrige el párrafo 3", "agrega una fila a la tabla", "agrega esta foto al informe", "pon mi logo en el encabezado", "inserta esta imagen en la página 3", "cambia la foto de la portada por esta", "agrega la portada en este docuemto word porfavor"]) {
    for (const options of [beside, drawnAfter]) assert.equal(resolveDocumentSandboxAdmission(prompt, options).route, "edit", prompt)
  }
  // With the document in the composer nothing changes.
  assert.equal(resolveDocumentSandboxAdmission('cambia el título por "Gran venta"', { attachments: [word] }).route, "edit")
})

test("a pasted word of any length does not freeze the screen", () => {
  const started = performance.now()
  resolveDocumentSandboxAdmission("a".repeat(60_000), { attachments: [{ id: "cmfile000000000000000002", name: "tesis.docx" }] })
  assert.ok(performance.now() - started < 1500, `${Math.round(performance.now() - started)} ms`)
})

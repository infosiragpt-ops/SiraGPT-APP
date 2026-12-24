import { readFileSync } from "node:fs"
import ts from "typescript"
import { expect, it, vi } from "vitest"
import { extractFromClipboardEvent, isMediaUpload, validateBatch } from "@/lib/attachment-ingest"
import { htmlToMarkdown } from "@/lib/attachments/html-to-markdown"
import { routePaste } from "@/lib/attachments/paste-router"
import { analyzePastedContent } from "@/lib/paste-capture"
import {
  buildLongPasteMetadata, createLongPasteDocumentFile,
  getLongPasteMetadata, normalizePastedText,
} from "@/lib/long-paste"

// Run the composer's clipboard and attachment callbacks up to the upload
// boundary. Only the clipboard, UI notifications and destination are doubles.
function compilePaste() {
  const source = readFileSync("components/chat-interface-enhanced.tsx", "utf8")
  const tree = ts.createSourceFile("chat.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let paste = "", capture = ""
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(tree) === "handleClipboardPaste" &&
        node.initializer && ts.isCallExpression(node.initializer)) paste = node.initializer.arguments[0].getText(tree)
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        node.left.getText(tree) === "handlePasteCaptureActionRef.current") capture = node.right.getText(tree)
    ts.forEachChild(node, visit)
  }
  visit(tree)
  if (!capture || !paste) throw new Error("Missing paste callback")
  return ts.transpileModule(
    "const handlePasteCaptureActionRef = { current: " + capture + " }; const paste = " + paste,
    { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.None } },
  ).outputText
}
const callbacks = compilePaste()

function paste(input: Record<string, string>) {
  const host = {
    LONG_PASTE_CHIP_THRESHOLD: 1500,
    extractFromClipboardEvent, routePaste, htmlToMarkdown, analyzePastedContent,
    createLongPasteDocumentFile, isMediaUpload, validateBatch,
    uploadedFilesRef: { current: [] }, isComposingRef: { current: false },
    handleAndUploadFiles: vi.fn<(files: File[], source: string) => void>(),
    filesToFileList: (files: File[]) => files,
    logIngest: vi.fn(), insertTextAtCaret: vi.fn(), setInput: vi.fn(),
    toast: { success: vi.fn(), error: vi.fn() },
  }
  const dispatch = new Function(...Object.keys(host), callbacks + "; return paste")(...Object.values(host))
  const preventDefault = vi.fn()
  dispatch({ clipboardData: { getData: (kind: string) => input[kind] || "" }, preventDefault })
  return { ...host, preventDefault }
}

async function attachment(text: string, html = "") {
  const result = paste({ "text/plain": text, "text/html": html })
  expect(result.preventDefault).toHaveBeenCalledOnce()
  expect(result.insertTextAtCaret).not.toHaveBeenCalled()
  expect(result.setInput).not.toHaveBeenCalled()
  expect(result.handleAndUploadFiles).toHaveBeenCalledOnce()
  const [files, channel] = result.handleAndUploadFiles.mock.calls[0]
  expect(channel).toBe("paste-long-text")
  expect(files).toHaveLength(1)
  const [file] = files
  const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(file)
  })
  expect(result.logIngest).toHaveBeenCalledExactlyOnceWith({
    source: channel, count: 1, total_bytes: bytes.byteLength, had_text: true,
    rejected_count: 0, rejected_codes: [],
  })
  return { file, body: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) }
}

it("keeps all three TSV fields on every row, including the outer empty cells", async () => {
  const text = Array.from({ length: 111 }, (_, i) => "\tRegistro ficticio " + i + "\t").join("\r\n")
  const { file, body } = await attachment(text)
  expect(file.name).toMatch(/\.tsv$/)
  const lines = body.split(/\r?\n/)
  expect(lines).toHaveLength(111)
  expect([...new Set(lines.map(line => line.split("\t").length))]).toEqual([3])
  expect(body).toBe(text)
})

it("retains the nonbreaking space inside a JSON value without extending message metadata", async () => {
  const region = "Costa\u00a0Norte"
  const text = "  " + JSON.stringify({ region, notas: "información ficticia ".repeat(90) }) + "\r\n"
  const { file, body } = await attachment(text)
  expect(file.name).toMatch(/\.json$/)
  expect(JSON.parse(body).region).toBe(region)
  expect(body).toBe(text)
  const previous = buildLongPasteMetadata(normalizePastedText(text), new Date(file.lastModified))
  expect(file.name).toBe(previous.filename)
  expect(getLongPasteMetadata(file)).toEqual(previous)
})

it("keeps a BOM, indentation, accents, mixed newlines and trailing blanks in the file only", async () => {
  const text = "\uFEFF    Norte\r\n" + "  Cañón 🍋\rSur\n".repeat(125) + "  \t"
  const { file, body } = await attachment(text)
  expect(body).toBe(text)
  expect(file.size).toBe(new TextEncoder().encode(text).length)
  expect(getLongPasteMetadata(file)?.preview).toBe(normalizePastedText(text).slice(0, 700))
  const maxBytes = new TextEncoder().encode(normalizePastedText(text)).length
  expect(validateBatch([file], { maxBytes }).rejected[0]?.code).toBe("size_exceeded")
})

it("keeps a rich paste on the existing normalized Markdown route, not its plain mirror", async () => {
  const html = "<p><strong>Nota\u00a0ilustrativa</strong> de prueba</p>".repeat(80)
  const { body } = await attachment("texto alternativo ".repeat(100), html)
  expect(body).toBe(normalizePastedText(htmlToMarkdown(html)))
  expect(body).toContain("**Nota ilustrativa**")
})

it("does not treat a plain mirror synthesized from HTML as a literal text flavor", async () => {
  const value = "Nota\u00a0ilustrativa de prueba ".repeat(80)
  const { body } = await attachment("", "<div>" + value + "</div>")
  expect(body).toBe(normalizePastedText(value))
})

it("leaves short and whitespace-only pastes to the textarea", () => {
  for (const text of ["\tbreve\u00a0dato\t", " ".repeat(1600), "  " + "x".repeat(1500) + "\t"]) {
    const { preventDefault, handleAndUploadFiles } = paste({ "text/plain": text })
    expect(preventDefault).not.toHaveBeenCalled()
    expect(handleAndUploadFiles).not.toHaveBeenCalled()
  }
})

'use strict';

const { PDFArray, PDFDict, PDFDocument, PDFName, PDFPageLeaf, PDFRef, PDFStream } = require('pdf-lib');
const key = PDFName.of;

function ensure(ok) {
  if (!ok) throw new Error('pdf_review_protected');
}

// The annotation path is intentionally for inert PDFs only. A signed,
// interactive or malformed file must not be silently made into an unsigned
// annotated delivery. Check the page graph before pdf-lib descends into it.
async function reviewInput(buffer) {
  ensure(Buffer.isBuffer(buffer) && buffer.length <= 8 * 1024 * 1024 && buffer.subarray(0, 5).equals(Buffer.from('%PDF-')));
  const pdf = await PDFDocument.load(buffer, { updateMetadata: false, ignoreEncryption: false, throwOnInvalidObject: true });
  ensure(!pdf.isEncrypted);
  const seen = new Set();
  function inspect(obj, depth) {
    if (seen.has(obj)) return;
    ensure(seen.size < 100000 && depth <= 48);
    seen.add(obj);
    if (obj instanceof PDFName) {
      ensure(!/^(?:Sig|DocMDP|JavaScript|Launch|GoToR|GoToE|SubmitForm|ImportData|RichMedia|Sound|Movie|EmbeddedFile|Rendition)$/.test(obj.decodeText()));
    } else if (obj instanceof PDFStream) inspect(obj.dict, depth + 1);
    else if (obj instanceof PDFArray) {
      for (const item of obj.asArray()) inspect(item, depth + 1);
    } else if (obj instanceof PDFDict) {
      for (const [name, value] of obj.entries()) {
        ensure(!/^(?:JS|JavaScript|AA|OpenAction|Launch|EmbeddedFiles|RichMediaContent|XFA|EF|ByteRange|Perms|AcroForm)$/.test(name.decodeText()));
        inspect(value, depth + 1);
      }
    }
  }
  for (const [, obj] of pdf.context.enumerateIndirectObjects()) inspect(obj, 0);
  const visited = new Set();
  let pages = 0;
  function enter(node, parent, depth) {
    ensure(node instanceof PDFDict && !visited.has(node) && visited.size < 1200 && depth < 32);
    visited.add(node);
    ensure(node.lookup(key('Parent')) === parent);
    if (node instanceof PDFPageLeaf) {
      ensure(++pages <= 150 && (node.Annots()?.size() ?? 0) <= 1000);
      return;
    }
    const children = node.lookup(key('Kids'));
    ensure(children instanceof PDFArray && children.size() <= 1200);
    for (const child of children.asArray()) {
      ensure(child instanceof PDFRef);
      enter(pdf.context.lookup(child), node, depth + 1);
    }
  }
  enter(pdf.catalog.Pages(), undefined, 0);
  ensure(pages && pdf.getPageCount() === pages);
  for (const page of pdf.getPages()) {
    const angle = page.getRotation().angle;
    const { width, height } = page.getMediaBox();
    ensure(Number.isSafeInteger(angle) && angle % 90 === 0 &&
      width >= 10 && width <= 14400 && height >= 10 && height <= 14400);
  }
  return pdf;
}

module.exports = { reviewInput };

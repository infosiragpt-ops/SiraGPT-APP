"""Fixed conversion task for a fresh, offline document worker.

No paths, commands or filter names come from the uploaded filename. Only the
requested result leaves the worker. Never execute this job on the API host.
"""

import hashlib
import re
import subprocess
import sys
from pathlib import Path
from xml.etree import ElementTree
from zipfile import ZipFile

OFFICE = {
    "doc": ("docx", "Office Open XML Text", "word/document.xml"),
    "xls": ("xlsx", "Calc Office Open XML", "xl/workbook.xml"),
    "ppt": ("pptx", "Impress Office Open XML", "ppt/presentation.xml"),
}
MAX_TEXT = 2_000_000
MAX_BYTES = 20 * 1024 * 1024
POLICY = """<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry">
  <item oor:path="/org.openoffice.Office.Common/Security/Scripting">
    <prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop>
    <prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop>
  </item>
</oor:items>
"""


def validate_package(target, root):
    if not target.is_file() or target.is_symlink() or target.stat().st_size > MAX_BYTES:
        raise ValueError("output")
    with ZipFile(target) as archive:
        items = archive.infolist()
        if len(items) > 4096 or sum(item.file_size for item in items) > 64 * 1024 * 1024:
            raise ValueError("size")
        seen = set()
        for item in items:
            name = item.filename.casefold()
            if (name in seen or name.startswith("/") or "\\" in name or ".." in name.split("/")
                    or item.flag_bits & 1 or item.file_size > 20 * 1024 * 1024):
                raise ValueError("part")
            seen.add(name)
            if re.search(r"(^|/)(activex|embeddings|externallinks|macrosheets|scripts|basic|"
                         r"_xmlsignatures|vbaproject|vbadata|connections.xml|querytables)\b", name):
                raise ValueError("active part")
            if not name.endswith((".xml", ".rels")):
                continue
            data = archive.read(item)
            if re.search(rb"<!\s*(?:ENTITY|DOCTYPE)\b", data, re.I):
                raise ValueError("xml")
            if name == "[content_types].xml" and re.search(rb"macroEnabled|vbaProject|digital-signature", data, re.I):
                raise ValueError("active type")
            if name.endswith(".rels"):
                for rel in ElementTree.fromstring(data):
                    kind = rel.get("Type", "")
                    uri = rel.get("Target", "").strip()
                    if re.search(r"oleObject|vbaProject|attachedTemplate|externalLink|activeX|digital-signature|aFChunk", kind, re.I):
                        raise ValueError("active link")
                    if rel.get("TargetMode", "").lower() == "external" or re.match(r"(?:[a-z]+:|[/\\]{2})", uri, re.I):
                        if not kind.endswith("/hyperlink") or not re.match(r"^(?:https?://|mailto:)", uri, re.I):
                            raise ValueError("resource")
            if name.startswith("xl/") and name.endswith(".xml"):
                for cell in ElementTree.fromstring(data).iter():
                    if cell.tag.rsplit("}", 1)[-1] in ("f", "definedName", "formula", "formula1", "formula2"):
                        if re.search(r"\||\b(?:webservice|dde|call|register\.id|rtd|hyperlink|image)\s*\(", cell.text or "", re.I):
                            raise ValueError("external formula")
        if root not in archive.namelist() or "[content_types].xml" not in seen or archive.testzip():
            raise ValueError("incomplete")


def document_lines(path):
    # Keep paragraph order inside tables and include the headers and footers.
    word = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    with ZipFile(path) as archive:
        for part in ["word/document.xml"] + sorted(
                name for name in archive.namelist() if re.fullmatch(r"word/(?:header|footer)\d+\.xml", name)):
            tree = ElementTree.fromstring(archive.read(part))
            for paragraph in tree.iter(word + "p"):
                text = "".join(node.text or "" if node.tag == word + "t" else
                               "\t" if node.tag == word + "tab" else "\n" if node.tag == word + "br" else ""
                               for node in paragraph.iter())
                if text.strip():
                    yield text


def sheet_lines(path):
    from openpyxl import load_workbook
    book = load_workbook(path, data_only=True, keep_links=False)
    try:
        shown = [s for s in book.worksheets if s.sheet_state == "visible"]
        for sheet in shown[:20]:
            yield "Sheet: " + sheet.title
            hidden = set()
            for col in sheet.column_dimensions.values():
                if col.hidden:
                    hidden.update(range(col.min, min(col.max, 256) + 1))
            count = 0
            # BIFF8 has at most 256 columns. Avoid materializing empty cells
            # in a sparse rectangle just to visit a value near the bottom.
            records = {}
            for (row, column), cell in sheet._cells.items():
                if cell.value is None or column > 256 or column in hidden:
                    continue
                if getattr(sheet.row_dimensions.get(row), "hidden", False):
                    continue
                records.setdefault(row, {})[column] = str(cell.value)
            for row, values in sorted(records.items()):
                if count == 5000:
                    yield "[…]"
                    break
                count += 1
                yield f"{row}\t" + "\t".join(values.get(c, "") for c in range(1, max(values) + 1))
        if len(shown) > 20:
            yield "[…]"
    finally:
        book.close()


def slide_lines(path):
    from pptx import Presentation
    from pptx.enum.shapes import MSO_SHAPE_TYPE

    def lines(shapes):
        for shape in shapes:
            if shape.shape_type == MSO_SHAPE_TYPE.GROUP:
                yield from lines(shape.shapes)
            elif shape.has_text_frame and shape.text.strip():
                yield shape.text
            elif shape.has_table:
                for row in shape.table.rows:
                    yield "\t".join(cell.text for cell in row.cells)

    for index, slide in enumerate(Presentation(path).slides, 1):
        if slide._element.get("show", "1") in ("0", "false"):
            continue
        yield f"[Slide {index}]"
        yield from lines(slide.shapes)
        if slide.has_notes_slide:
            frame = slide.notes_slide.notes_text_frame
            if frame and frame.text.strip():
                yield "[Notes]"
                yield frame.text


def digest(path):
    result = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(65536), b""):
            result.update(chunk)
    return result.hexdigest()


def main(ext, purpose):
    target_ext, office_filter, root = OFFICE[ext]
    if purpose == "preview":
        target_ext = "pdf"
        office_filter = {"doc": "writer", "xls": "calc", "ppt": "impress"}[ext] + "_pdf_Export"
    profile = Path("office-profile").resolve()
    (profile / "user").mkdir(parents=True)
    (profile / "user/registrymodifications.xcu").write_text(POLICY, encoding="utf-8")
    subprocess.run([
        "soffice", "-env:UserInstallation=" + profile.as_uri(), "--headless",
        "--norestore", "--nodefault", "--nofirststartwizard", "--convert-to",
        target_ext + ":" + office_filter, "--outdir", ".", "source." + ext,
    ], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
    target = Path("source." + target_ext)
    if purpose == "preview":
        if not target.is_file() or target.is_symlink() or target.stat().st_size > MAX_BYTES:
            raise ValueError("preview")
        return target
    validate_package(target, root)
    if purpose == "text":
        lines = {"doc": document_lines, "xls": sheet_lines, "ppt": slide_lines}[ext]
        size = 0
        with Path("result.txt").open("xb") as out:
            for line in lines(target):
                data = (line.replace("\x00", "") + "\n").encode("utf-8")
                if size + len(data) > MAX_TEXT - 16:
                    out.write(data[:max(0, MAX_TEXT - size - 16)].decode("utf-8", "ignore").encode("utf-8"))
                    out.write("\n[…]\n".encode("utf-8"))
                    break
                out.write(data)
                size += len(data)
        return Path("result.txt")
    return target


if __name__ == "__main__":
    try:
        source_type, mode = sys.argv[1:]
        before = digest(Path("source." + source_type))
        output = main(source_type, mode)
        print("office-v1", source_type, mode, before, output.stat().st_size, digest(output))
    except (KeyError, ValueError, FileNotFoundError, subprocess.CalledProcessError):
        sys.exit(65)

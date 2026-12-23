"""Reopen locally generated examples with independent readers. No code execution."""
import csv
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
import tomllib
import xml.etree.ElementTree as ET
from zipfile import ZipFile

import docx
import fitz
import openpyxl
import pptx
import yaml


def cli(argv, payload=None):
    result = subprocess.run(argv, input=payload, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, check=True, timeout=20)
    return result.stdout.decode("utf-8")


def clean(text):
    return re.sub(r"\s+", " ", text).strip()


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def pdf_pages(path):
    with fitz.open(path) as document:
        pages = [clean(page.get_text()) for page in document]
    plain = cli(["pdftotext", "-layout", str(path), "-"])
    independent = [clean(page) for page in plain.split("\f") if page.strip()]
    assert len(pages) == len(independent)
    for page, other in zip(pages, independent):
        for marker in ("Norte", "Centro", "42", "Corrección de sede"):
            assert (marker in page) == (marker in other)
    return pages


def xml_text(path):
    with ZipFile(path) as archive:
        assert archive.testzip() is None
        if path.suffix == ".epub":
            assert archive.read("mimetype") == b"application/epub+zip"
            entries = [f for f in archive.namelist() if f.endswith(".xhtml")]
            assert len(entries) >= 2
        else:
            assert archive.read("mimetype").startswith(b"application/vnd.oasis.opendocument.")
            entries = ["content.xml"]
        return [word for name in sorted(entries)
                for word in ET.fromstring(archive.read(name)).itertext() if word.strip()]


def normalized_xml(name, payload):
    # EPUB updates its modification time. Keep the manifest, spine and every
    # other attribute in the comparison, including geometry and ODF values.
    if name.endswith(".opf"):
        root = ET.fromstring(payload)
        for stamp in root.findall(".//{*}meta[@property='dcterms:modified']"):
            assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", stamp.text or "")
            stamp.text = ""
        payload = ET.tostring(root)
    return ET.canonicalize(payload, rewrite_prefixes=True)


def check_package(original, copy):
    # These generated fixtures contain a single, contiguous target. Reading
    # text alone misses an added table, moved shape or changed numeric field.
    with ZipFile(original) as before, ZipFile(copy) as after:
        names = sorted(entry.filename for entry in before.infolist() if not entry.is_dir())
        assert names == sorted(entry.filename for entry in after.infolist() if not entry.is_dir())
        for name in names:
            expected, actual = before.read(name), after.read(name)
            if name.endswith((".xml", ".xhtml", ".opf")):
                expected = expected.replace(b"Norte", b"Centro")
                if expected != actual:
                    assert normalized_xml(name, expected) == normalized_xml(name, actual), name
            else:
                assert expected == actual, name


def notebook(raw):
    python = os.environ.get("SIRA_TEST_NBFORMAT_PYTHON", "/usr/bin/python3")
    reader = Path(__file__).with_name("check-notebook.py")
    reply = cli([python, "-I", "-B", str(reader)], json.dumps([raw]).encode())
    major, _, count = json.loads(reply)[0]
    assert major == 4 and count == 1
    cells = json.loads(raw)["cells"]
    assert not any(cell.get("outputs") for cell in cells)
    return ["".join(cell["source"]) for cell in cells]


def text_values(path):
    ext = path.suffix
    raw = path.read_bytes().decode("utf-8")
    reader = "UTF-8"
    if ext in (".csv", ".tsv"):
        delim = "," if ext == ".csv" else "\t"
        rows = list(csv.reader(io.StringIO(raw), delimiter=delim))
        assert len(rows) == 3 and rows[1][1] == "42" and rows[2][1] == "37"
        reader = ext[1:].upper()
    elif ext == ".ipynb":
        return "nbformat (sin kernel)", notebook(raw)
    elif ext in (".json", ".jsonl", ".ndjson"):
        assert all(json.loads(line)["visitas"] in (42, 37) for line in raw.strip().splitlines())
        reader = "JSON"
    elif ext in (".yaml", ".yml"):
        assert yaml.safe_load(raw)["visitas"] == 42
        reader = "PyYAML"
    elif ext == ".toml":
        assert tomllib.loads(raw)["visitas"] == 42
        reader = "tomllib"
    elif ext in (".xml", ".qdc"):
        root = ET.fromstring(raw)
        if ext == ".qdc":
            assert root.tag == "{urn:QDA-XML:codebook:1.0}CodeBook"
        reader = "ElementTree"
    return reader, [raw]


def contents(path):
    ext = path.suffix
    if ext == ".pdf":
        return "PyMuPDF y Poppler", pdf_pages(path)
    if ext == ".docx":
        return "python-docx", [p.text for p in docx.Document(path).paragraphs]
    if ext == ".xlsx":
        workbook = openpyxl.load_workbook(path, data_only=False)
        assert workbook.sheetnames == ["Data"]
        rows = list(workbook.active.values)
        assert len(rows) == 3 and rows[0] == ("Sede", "Visitas", "Año")
        assert rows[1][1:] == (42, 2026) and rows[2] == ("Sur", 37, 2026)
        return "openpyxl", [rows[1][0]]
    if ext == ".pptx":
        deck = pptx.Presentation(path)
        assert len(deck.slides) == 3
        return "python-pptx", [shape.text for slide in deck.slides
                               for shape in slide.shapes if shape.has_text_frame]
    if ext in (".odt", ".ods", ".odp", ".epub"):
        return "ZIP y XML", xml_text(path)
    if ext == ".rtf":
        return "Pandoc", [clean(cli(["pandoc", "-f", "rtf", "-t", "plain", str(path)]))]
    return text_values(path)


def check(original, copy):
    reader, before = contents(original)
    follow, after = contents(copy)
    assert reader == follow and digest(original) != digest(copy)
    assert "Norte" in "".join(before) and "Centro" not in "".join(before)
    if original.suffix == ".pdf":
        assert len(before) == 1 and len(after) == 2 and before[0] == after[0]
        assert "Donde figura Norte debe leerse Centro." in after[1]
        # Text can still be extracted under an opaque overlay.
        with fitz.open(original) as source, fitz.open(copy) as edited:
            assert source[0].rect == edited[0].rect
            assert source[0].get_pixmap().samples == edited[0].get_pixmap().samples
    else:
        assert [s.replace("Norte", "Centro") for s in before] == after
        if original.suffix in (".docx", ".pptx", ".odt", ".ods", ".odp", ".epub"):
            check_package(original, copy)
        if original.suffix == ".ipynb":
            expected = json.loads(original.read_text(encoding="utf-8").replace("Norte", "Centro"))
            assert json.loads(copy.read_text(encoding="utf-8")) == expected
    return reader


def negative_controls(folder):
    detected = 0

    def reject(original, altered):
        nonlocal detected
        try:
            check(original, altered)
        except AssertionError:
            detected += 1
            return
        raise AssertionError(f"Undetected change to {original.name}")

    def reject_part(ext, part, transform):
        # Re-saving the entire package via another editor can independently
        # change its relationships. Alter one part of the downloaded ZIP.
        altered = tmp / ("mutated." + ext)
        with ZipFile(folder / ("Biblioteca-v2." + ext)) as src, ZipFile(altered, "w") as dst:
            assert part in src.namelist()
            for entry in src.infolist():
                payload = src.read(entry)
                if entry.filename == part:
                    changed = transform(payload)
                    assert payload != changed, part
                    payload = changed
                dst.writestr(entry, payload)
        reject(folder / ("Biblioteca." + ext), altered)

    with TemporaryDirectory(prefix="negative-", dir=folder.parent) as root:
        tmp = Path(root)
        reject(folder / "Biblioteca.docx", folder / "Biblioteca.docx")
        document = docx.Document(folder / "Biblioteca-v2.docx")
        document.add_paragraph("Texto adicional")
        document.save(tmp / "changed.docx")
        reject(folder / "Biblioteca.docx", tmp / "changed.docx")
        workbook = openpyxl.load_workbook(folder / "Biblioteca-v2.xlsx")
        workbook.active["B3"] = 47
        workbook.save(tmp / "changed.xlsx")
        reject(folder / "Biblioteca.xlsx", tmp / "changed.xlsx")
        deck = pptx.Presentation(folder / "Biblioteca-v2.pptx")
        deck.slides[0].shapes[0].text = "Título alterado"
        deck.save(tmp / "changed.pptx")
        reject(folder / "Biblioteca.pptx", tmp / "changed.pptx")

        # The remaining controls keep the visible strings or extraction
        # unchanged. They must be rejected for a structural or visual change.
        source = folder / "Biblioteca.xlsx"
        workbook = openpyxl.load_workbook(folder / "Biblioteca-v2.xlsx")
        workbook.active["B3"] = "37"
        workbook.save(tmp / "type.xlsx")
        reject(source, tmp / "type.xlsx")
        workbook.active["B3"] = 37
        workbook.create_sheet("Unrequested")
        workbook.save(tmp / "sheet.xlsx")
        reject(source, tmp / "sheet.xlsx")

        table = (b'<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1000"/></w:tblGrid>'
                 b'<w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>')
        reject_part("docx", "word/document.xml",
                    lambda xml: xml.replace(b"<w:body>", b"<w:body>" + table, 1))
        reject_part("pptx", "ppt/slides/slide1.xml",
                    lambda xml: re.sub(rb'<a:off x="[1-9]\d*"', b'<a:off x="0"', xml, count=1))
        reject_part("ods", "content.xml",
                    lambda xml: xml.replace(b'office:value="37"', b'office:value="45"', 1))

        book = json.loads((folder / "Biblioteca-v2.ipynb").read_text(encoding="utf-8"))
        cell = book["cells"][0]
        cell["cell_type"] = "markdown"
        del cell["execution_count"], cell["outputs"]
        (tmp / "type.ipynb").write_text(json.dumps(book), encoding="utf-8")
        reject(folder / "Biblioteca.ipynb", tmp / "type.ipynb")

        with fitz.open(folder / "Biblioteca-v2.pdf") as edited:
            edited[0].draw_rect(edited[0].rect, color=None, fill=(1, 1, 1), overlay=True)
            edited.save(tmp / "covered.pdf")
        reject(folder / "Biblioteca.pdf", tmp / "covered.pdf")

    return detected


def main(folder):
    rows = []
    for original in sorted(folder.glob("Biblioteca.*")):
        ext = original.suffix
        copy = folder / ("Biblioteca-v2" + ext)
        reader = check(original, copy)
        change = "Página adicional" if ext == ".pdf" else "Norte → Centro"
        rows.append([ext[1:], change, reader, original.stat().st_size, copy.stat().st_size,
                     digest(original), digest(copy)])
    assert len(rows) == 48 and len(list(folder.iterdir())) == 96
    detected = negative_controls(folder)
    with (folder.parent / "formats.csv").open("x", encoding="utf-8-sig", newline="") as out:
        writer = csv.writer(out)
        writer.writerow(["Extensión", "Operación", "Lectura de control", "Bytes originales",
                         "Bytes copia", "SHA-256 original", "SHA-256 copia"])
        writer.writerows(rows)
    print(f"Verified {len(rows)} file pairs and detected {detected} negative controls.")


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Assertions must be enabled")
    main(Path(sys.argv[1]))

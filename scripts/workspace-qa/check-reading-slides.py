"""Verify the fictional coastal research report with independent Office readers."""
from pathlib import Path
import sys
from zipfile import ZipFile
import xml.etree.ElementTree as ET

import fitz
from pptx import Presentation

folder = Path(sys.argv[1])
source = Presentation(folder / "reading.pptx")
assert len(source.slides) == 5
quote = "La energía aumentó un 12 %."
private = "Registro repetido en la cuarta línea."
target = "https://campo.example.org/informe?mes=6&zona=sur"
for number, slide in enumerate(source.slides):
    body = [s.text for s in slide.shapes if s.has_text_frame]
    notes = slide.notes_slide.notes_text_frame.text
    assert private not in "\n".join(body)
    for shape in slide.shapes:
        assert 0 <= shape.left and shape.left + shape.width <= source.slide_width
        assert 0 <= shape.top and shape.top + shape.height <= source.slide_height
    if number == 2:
        assert body.count(quote) == 1 and "Pasaje 4" in notes and private in notes
    if number == 3:
        assert "=SUM(50,2)" in body and target in notes and "+20%" in notes
    if number == 4:
        assert "Mismo destino que [1]" in notes and "Lectura parcial" in notes

with fitz.open(folder / "reading.pdf") as pdf:
    assert len(pdf) == 5
    for i, expected in enumerate(["Balance de junio", "Contrastar los datos del litoral.", quote, "=SUM(50,2)", "FUENTES"]):
        page = pdf[i]
        assert expected in " ".join(page.get_text().split()), (i, page.get_text())
        assert private not in page.get_text() and target not in page.get_text()
        for x0, y0, x1, y1, *_ in page.get_text("words"):
            assert 0 <= x0 < x1 <= page.rect.width and 0 <= y0 < y1 <= page.rect.height

w = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
with ZipFile(folder / "report.docx") as z:
    doc = ET.fromstring(z.read("word/document.xml"))
    footnotes = ET.fromstring(z.read("word/footnotes.xml"))
    markers = [(ref.get(w + "id"), "".join(t.text or "" for t in p.iter(w + "t")))
               for p in doc.iter(w + "p") for ref in p.iter(w + "footnoteReference")]
    assert markers == [("1", quote), ("2", "=SUM(50,2)")], markers
    second = next(n for n in footnotes if n.get(w + "id") == "2")
    assert target in "".join(second.itertext())

with fitz.open(folder / "report.pdf") as pages:
    # The full destination is printed in plain text, including the query.
    assert any(page.search_for("Pasaje 4") for page in pages)
    assert any(page.search_for("Lectura parcial") for page in pages)
    assert sum(len(page.search_for("campo.example.org/informe")) for page in pages) >= 2

print("OK")

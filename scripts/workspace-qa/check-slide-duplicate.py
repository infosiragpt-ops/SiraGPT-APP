"""Verify both native shapes and drawn pages independently of the Sira reader."""
from pathlib import Path
from io import BytesIO
import sys
from zipfile import ZipFile

import fitz
from openpyxl import load_workbook
from pptx import Presentation


def text_deck(source, after, rendered):
    assert len(source.slides) == 2
    assert len(after.slides) == len(rendered) == 3
    old, first, second, last = source.slides[0], *after.slides
    assert old.slide_id == first.slide_id != second.slide_id
    assert source.slides[1].slide_id == last.slide_id
    assert len({slide.slide_id for slide in after.slides}) == 3
    assert old.notes_slide.notes_text_frame.text == "Notas del balance"
    assert first.notes_slide.notes_text_frame.text == "Para la reunión"
    assert second.notes_slide.notes_text_frame.text == "Solo para la alternativa"
    assert first.notes_slide.part.partname != second.notes_slide.part.partname
    for i, (slide, title, line) in enumerate((
            (first, "Balance", "Previsión"),
            (second, "Alternativa", "Escenario alto"))):
        shapes = [shape for shape in slide.shapes if shape.has_text_frame]
        assert [obj.text for obj in shapes] == [title, "Entrada", line, "Referencia"]
        assert shapes[-1].text_frame.paragraphs[0].runs[0].hyperlink.address == "https://ejemplo.invalid/estudio"
        assert slide.shapes[-1].image.blob == old.shapes[-1].image.blob
        text = rendered[i].get_text()
        assert title in text and line in text and text.count("Entrada") == 1, text
        assert "Solo para" not in text and "Para la reunión" not in text
        assert "Escenario alto" not in text if i == 0 else "Previsión" not in text
    assert "Cierre" in rendered[2].get_text()


def chart_deck(folder, source, after, rendered):
    assert len(source.slides) == 1
    assert len(after.slides) == len(rendered) == 2
    assert source.slides[0].slide_id == after.slides[0].slide_id != after.slides[1].slide_id
    for i, (title, value) in enumerate([("Consumo", 16), ("Propuesta", 45)]):
        chart, = [shape.chart for shape in after.slides[i].shapes if shape.has_chart]
        assert chart.chart_title.text_frame.text == title
        assert list(chart.series[0].values) == [value, 32]
        assert title in rendered[i].get_text()
    with ZipFile(folder / "updated.pptx") as doc:
        books = [name for name in doc.namelist() if name.endswith(".xlsx")]
        assert len(books) == 2
        values = []
        for name in books:
            book = load_workbook(BytesIO(doc.read(name)), read_only=True)
            values.append(book.active["B2"].value)
            book.close()
        assert sorted(values) == [16, 45], values


if __name__ == "__main__":
    folder = Path(sys.argv[1])
    source = Presentation(folder / "source.pptx")
    updated = Presentation(folder / "updated.pptx")
    with fitz.open(folder / "updated.pdf") as result:
        if sys.argv[2] == "text":
            text_deck(source, updated, result)
        else:
            assert sys.argv[2] == "chart"
            chart_deck(folder, source, updated, result)
    print("OK")

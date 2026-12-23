"""Inspect only the local fixture produced by document-tables.spec.ts."""
import sys
from pathlib import Path

import fitz
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn


def grid(table):
    return [[cell.text for cell in row.cells] for row in table.rows]


def inspect(folder):
    original = Document(folder / "source.docx")
    result = Document(folder / "revised.docx")
    assert len(original.tables) == 1 and len(result.tables) == 2
    assert grid(original.tables[0]) == grid(result.tables[1]) == [["Nota", "Versión"], ["Lectura", "Original"]]
    assert [p.text for p in result.paragraphs if p.text] == [p.text for p in original.paragraphs if p.text]
    first, second = result.tables
    assert grid(first) == [
        ["Ciudad", "Visitas", "Mes"],
        ["Lima", "128", "Mayo"],
        ["Arequipa", "95", "Junio"],
        ["Cusco", "73", "Julio"],
    ]
    assert first.rows[0]._tr.trPr.find(qn("w:tblHeader")) is not None
    for row in first.rows:
        assert row.cells[1].paragraphs[0].alignment == WD_ALIGN_PARAGRAPH.RIGHT
    assert first._tbl.getprevious() is result.paragraphs[2]._p
    assert first._tbl.getnext().tag == qn("w:p")
    assert first._tbl.getnext().getnext() is second._tbl
    with fitz.open(folder / "revised.pdf") as pdf:
        assert len(pdf) == 1
        page = pdf[0]
        repeated = page.search_for("Zonas de estudio")
        assert len(repeated) == 2
        cursor = repeated[1].y1
        end = page.search_for("Fin del registro")
        assert len(end) == 1
        # PDF search ignores case, including the word "visitas" in the
        # title. Require exact words in physical order in the table area.
        words = sorted((w for w in page.get_text("words") if cursor < w[1] < end[0].y0),
                       key=lambda w: (round(w[1]), w[0]))
        expected = grid(first) + grid(second)
        assert [w[4] for w in words] == [cell for row in expected for cell in row], words
        offset = 0
        right_edges = []
        for row in expected:
            boxes = [fitz.Rect(w[:4]) for w in words[offset:offset + len(row)]]
            offset += len(row)
            if len(row) == 3:
                right_edges.append(boxes[1].x1)
            assert all(box.y0 > cursor and box.x0 > 0 and box.x1 < page.rect.width for box in boxes), boxes
            assert max(box.y0 for box in boxes) - min(box.y0 for box in boxes) < 2
            assert all(a.x1 < b.x0 for a, b in zip(boxes, boxes[1:]))
            cursor = max(box.y1 for box in boxes)
        assert max(right_edges) - min(right_edges) < 2
        assert end[0].y0 > cursor
        print("Verified two tables in Word and their order, rows and columns in the rendered PDF.")


if __name__ == "__main__":
    inspect(Path(sys.argv[1]))
